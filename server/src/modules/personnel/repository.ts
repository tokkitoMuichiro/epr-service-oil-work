import { persisted, type AuditLog, type Storage } from '../../db.js'
import { PERSONNEL_FOLDER, ensurePath, isFileUnavailable, type Disk, type DiskFolder } from '../../disk/index.js'
import { badRequest, conflict, forbidden, notFound, nowIso, trimmed, uid, type StoredFile } from '../../http.js'
import { log } from '../../log.js'
import { uniqueZipNames, zip } from '../../zip.js'
import {
  assignmentCompliance,
  assignmentConflict,
  brigadeOfWorker,
  canViewPii,
  describeAssignmentIssue,
  describeKnowledgeIssue,
  formatIsoDate,
  hasPastAssignments,
  isEmploymentStatus,
  isFutureAssignment,
  isOutsidePlan,
  membershipConflicts,
  objectConflict,
  permissionLabel,
  rangeContains,
  todayIso,
  DOCUMENT_UPLOAD_ERROR,
  documentUploadMimeType,
  formatRuPhone,
  validateAssignmentDraft,
  validateBrigadeDraft,
  validateDocumentMeta,
  validateQualificationFields,
  validateWorkerDraft,
  withoutWorker,
  workerHasHistory,
  workerStatus,
  type AssignmentDraft,
  type AssignmentOverride,
  type KnowledgeIssue,
  type Brigade,
  type BrigadeAssignment,
  type BrigadeDraft,
  type CrewMember,
  type DocumentMeta,
  type ObjectCrew,
  type RoleId,
  type User,
  type Worker,
  type WorkerDocument,
  type WorkerDraft,
  type WorkerPii,
} from '../../shared.js'
import type { ContractsRepository } from '../contracts/repository.js'
import {
  PERSONNEL_KEY,
  WORKER_DOCUMENTS_BUCKET,
  WORKER_PHOTOS_BUCKET,
  emptyPersonnel,
  type PersonnelState,
  type WorkerDocumentRecord,
  type WorkerRecord,
} from './model.js'

const EMPTY_PII: WorkerPii = { snils: '', birthDate: '', passport: '' }

export const DOCUMENT_MAX_BYTES = 20 * 1024 * 1024
export const PHOTO_MAX_BYTES = 5 * 1024 * 1024
const OVERRIDE_COMMENT_MIN = 10

const PHOTO_EXTENSIONS: Record<string, string> = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }

export const FILE_DELETED_ON_DISK = 'Файл удалён на Диске Битрикс'
/** Empty `worker.documents` → 404 on archive download. */
export const NO_DOCUMENTS_TO_DOWNLOAD = 'Нет документов для скачивания'
/** Every Disk download failed → 404 (archive is not produced). */
export const FAILED_TO_DOWNLOAD_DOCUMENTS = 'Не удалось скачать документы'

export interface PersonnelDeps {
  disk: Disk
  today?: () => string
  /** Equipment registered to the worker's user account, for the dismissal warning. */
  equipmentOf?: (worker: Pick<WorkerRecord, 'id' | 'fullName'>) => string[]
  audit?: AuditLog
  /** Cancels active knowledge checks of a dismissed worker; returns how many were cancelled. */
  onFired?: (workerId: string) => number
  /** Failed / expired knowledge checks for brigade members (training module). */
  includeSupervisors?: (id:string) => boolean
  knowledgeIssues?: (memberIds: string[], objectId:string, to:string) => KnowledgeIssue[]
}

export interface AssignmentActor {
  user: User
  canOverride: boolean
}

export interface WithWarnings<T> {
  item: T
  warnings: string[]
}

function parsePii(value: unknown): WorkerPii | undefined {
  if (!value || typeof value !== 'object') return undefined
  const pii = value as Partial<WorkerPii>
  return { snils: trimmed(pii.snils), birthDate: trimmed(pii.birthDate), passport: trimmed(pii.passport) }
}

function parseWorkerDraft(body: Partial<WorkerDraft>): WorkerDraft {
  const draft: WorkerDraft = {
    fullName: trimmed(body.fullName).replace(/\s+/g, ' '),
    position: trimmed(body.position),
    phone: formatRuPhone(trimmed(body.phone)),
    hiredAt: trimmed(body.hiredAt),
    note: trimmed(body.note),
    pii: parsePii(body.pii),
  }
  const error = validateWorkerDraft(draft)
  if (error) badRequest(error)
  return draft
}

const DOCUMENT_OPTIONAL_KEYS = [
  'expiresAt',
  'qualificationTypeId',
  'number',
  'issuedAt',
  'issuer',
  'group',
  'voltage',
] as const satisfies readonly (keyof DocumentMeta)[]

function parseDocumentMeta(body: Partial<DocumentMeta>): DocumentMeta {
  const optional = (key: (typeof DOCUMENT_OPTIONAL_KEYS)[number]) =>
    trimmed(body[key]) ? { [key]: trimmed(body[key]) } : {}
  const meta: DocumentMeta = {
    title: trimmed(body.title),
    fileName: trimmed(body.fileName).replace(/[\\/:*?"<>|]+/g, '_'),
    ...Object.assign({}, ...DOCUMENT_OPTIONAL_KEYS.map(optional)),
  }
  const error = validateQualificationFields(meta) ?? validateDocumentMeta(meta)
  if (error) badRequest(error)
  return meta
}

function applyDocumentMeta(doc: WorkerDocumentRecord, meta: DocumentMeta) {
  doc.title = meta.title
  for (const key of DOCUMENT_OPTIONAL_KEYS) {
    if (meta[key]) doc[key] = meta[key]
    else delete doc[key]
  }
}

export function createPersonnelRepository(contracts: ContractsRepository, storage: Storage, deps: PersonnelDeps) {
  const { disk } = deps
  const today = deps.today ?? (() => todayIso())
  const snapshot = storage.snapshot<PersonnelState>(PERSONNEL_KEY, { empty: emptyPersonnel })
  const state = snapshot.state
  if ('requirements' in state) {
    delete (state as { requirements?: unknown }).requirements
    snapshot.save(state)
  }
  const legacyFiles = storage.files(WORKER_DOCUMENTS_BUCKET)
  const photos = storage.files(WORKER_PHOTOS_BUCKET)
  const save = () => snapshot.save(state)

  function findWorker(id: string): WorkerRecord {
    return state.workers.find((w) => w.id === id) ?? notFound('Сотрудник не найден')
  }

  function folderOf(record: WorkerRecord): Promise<DiskFolder> {
    return ensurePath(disk, [PERSONNEL_FOLDER, record.fullName])
  }

  /** Uploads while the worker may be deleted concurrently: an orphaned file goes straight to the trash. */
  async function uploadFor(workerId: string, fileName: string, file: StoredFile) {
    const uploaded = await disk.upload(await folderOf(findWorker(workerId)), fileName, file)
    const record = state.workers.find((w) => w.id === workerId)
    if (!record) {
      await disk.trash(uploaded.fileId)
      notFound('Сотрудник не найден')
    }
    return { record, uploaded }
  }

  function dropPhoto(record: WorkerRecord) {
    photos.delete(record.id)
    record.photoFileId = null
    record.photoUpdatedAt = null
  }

  function publicDocument({ diskFileId: _id, ...doc }: WorkerDocumentRecord): WorkerDocument {
    return doc
  }

  function findBrigade(id: string): Brigade {
    return state.brigades.find((b) => b.id === id) ?? notFound('Бригада не найдена')
  }

  function toWorker(record: WorkerRecord, role: RoleId): Worker {
    const brigade = brigadeOfWorker(record.id, state.brigades)
    const { photoFileId: _photo, ...rest } = record
    return structuredClone({
      ...rest,
      documents: record.documents.map(publicDocument),
      pii: canViewPii(role) ? record.pii : null,
      brigadeId: brigade?.id ?? null,
      status: workerStatus(brigade?.id ?? null, state.assignments, today()),
    })
  }

  function crewMember(id: string): CrewMember | null {
    const w = state.workers.find((x) => x.id === id)
    if (!w || w.employment === 'fired') return null
    return { id: w.id, fullName: w.fullName, position: w.position, employment: w.employment }
  }

  function isBusyToday(match: (a: BrigadeAssignment) => boolean): boolean {
    return state.assignments.some((a) => match(a) && rangeContains(a.from, a.to, today()))
  }

  function dropFutureAssignments(match: (a: BrigadeAssignment) => boolean) {
    state.assignments = state.assignments.filter((a) => !(match(a) && isFutureAssignment(a, today())))
  }

  function parseBrigadeDraft(body: Partial<BrigadeDraft>, editingId: string | null): BrigadeDraft {
    const ids = (value: unknown) => (Array.isArray(value) ? value.map((id) => trimmed(id)).filter(Boolean) : [])
    const memberIds = ids(body.memberIds)
    const draft: BrigadeDraft = {
      name: trimmed(body.name),
      masterIds: ids(body.masterIds),
      foremanIds: ids(body.foremanIds),
      memberIds,
    }
    for (const id of memberIds) {
      if (findWorker(id).employment === 'fired') badRequest('Уволенного сотрудника нельзя включить в бригаду')
    }
    const error = validateBrigadeDraft(draft, state.brigades, editingId)
    if (error && membershipConflicts(memberIds, state.brigades, editingId).length) conflict(error)
    if (error) badRequest(error)
    return draft
  }

  function parseAssignmentDraft(body: Partial<AssignmentDraft>, editingId: string | null) {
    const draft: AssignmentDraft = {
      brigadeId: trimmed(body.brigadeId),
      contractId: trimmed(body.contractId),
      objectId: trimmed(body.objectId),
      from: trimmed(body.from),
      to: trimmed(body.to),
      note: trimmed(body.note),
    }
    const error = validateAssignmentDraft(draft)
    if (error) badRequest(error)
    const brigade = findBrigade(draft.brigadeId)
    if (brigade.archived) conflict('Бригада в архиве — назначение невозможно')
    const found = contracts.findObject(draft.objectId)
    if (!found || found.contract.id !== draft.contractId) notFound('Объект договора не найден')
    if (found.contract.archived || found.object.archived) conflict('Объект в архиве — назначение невозможно')
    const { actualEnd } = found.object
    if (actualEnd && draft.to > actualEnd) {
      conflict(`Объект завершён ${formatIsoDate(actualEnd)} — назначить бригаду позже этой даты нельзя`)
    }
    const clash = assignmentConflict(draft, state.assignments, editingId)
    if (clash) {
      const place = contracts.findObject(clash.objectId)?.object.name ?? clash.objectId
      conflict(`Бригада уже назначена на «${place}» с ${formatIsoDate(clash.from)} по ${formatIsoDate(clash.to)}`)
    }
    const taken = objectConflict(draft, state.assignments, editingId)
    if (taken) {
      const holder = state.brigades.find((b) => b.id === taken.brigadeId)?.name ?? taken.brigadeId
      conflict(`На объекте уже работает ${holder} с ${formatIsoDate(taken.from)} по ${formatIsoDate(taken.to)}`)
    }
    return { draft, brigade, object: found.object }
  }

  /** Qualification gate: blocks with 409 unless an authorised planner gives a justification. */
  function checkCompliance(
    actor: AssignmentActor,
    body: Partial<AssignmentDraft>,
    editingId: string | null,
  ): WithWarnings<AssignmentDraft & { override?: AssignmentOverride }> {
    const { draft, brigade, object } = parseAssignmentDraft(body, editingId)
    const warnings = isOutsidePlan(object, draft)
      ? [
          `Период назначения выходит за плановые сроки объекта (${formatIsoDate(object.plannedStart)} — ${formatIsoDate(object.plannedEnd)})`,
        ]
      : []
    const memberIds = deps.includeSupervisors?.(object.id)
      ? [...new Set([...brigade.memberIds, ...brigade.masterIds, ...brigade.foremanIds])] : brigade.memberIds
    const docIssues = assignmentCompliance({memberIds}, state.workers, object.requiredQualificationIds ?? [], draft)
    const knowledgeIssues = deps.knowledgeIssues?.(memberIds,object.id,draft.to) ?? []
    if (!docIssues.length && !knowledgeIssues.length) return { item: draft, warnings }

    const comment = trimmed(body.overrideComment)
    if (!comment) {
      conflict('Не у всех сотрудников бригады есть действующие допуски или проверки знаний на период назначения', {
        issues: docIssues,
        knowledgeIssues,
        canOverride: actor.canOverride,
      })
    }
    if (!actor.canOverride) forbidden(`Недостаточно прав: «${permissionLabel('brigades_override')}»`)
    if (comment.length < OVERRIDE_COMMENT_MIN) {
      badRequest(`Опишите причину назначения без допусков (не короче ${OVERRIDE_COMMENT_MIN} символов)`)
    }
    const override: AssignmentOverride = { comment, by: actor.user.fullName, at: nowIso() }
    deps.audit?.record({
      userId: actor.user.id,
      userName: actor.user.fullName,
      action: 'assignment_override',
      details: [
        `${brigade.name} → ${object.name}, ${formatIsoDate(draft.from)} — ${formatIsoDate(draft.to)}`,
        `Обоснование: ${comment}`,
        ...docIssues.map(describeAssignmentIssue),
        ...knowledgeIssues.map(describeKnowledgeIssue),
      ].join('\n'),
    })
    const remarkCount = docIssues.length + knowledgeIssues.length
    return {
      item: { ...draft, override },
      warnings: [...warnings, `Назначено без допусков или проверок знаний: ${remarkCount} замеч.`],
    }
  }

  function assertMasterOwnsBrigade(actor: AssignmentActor, brigade: Brigade) {
    if (actor.user.role !== 'master') return
    if (!actor.user.workerId || !brigade.masterIds.includes(actor.user.workerId)) {
      forbidden('Мастер может назначать только свои бригады')
    }
  }

  const repository = {
    listWorkers(role: RoleId): Worker[] {
      return state.workers.map((w) => toWorker(w, role))
    },

    /** Minimal worker data for other modules; no PII. */
    directory() {
      return state.workers.map((w) => ({
        id: w.id,
        fullName: w.fullName,
        position: w.position,
        phone: w.phone,
        employment: w.employment,
        brigadeId: brigadeOfWorker(w.id, state.brigades)?.id ?? null,
      }))
    },

    getWorker(role: RoleId, id: string): Worker {
      return toWorker(findWorker(id), role)
    },

    createWorker(role: RoleId, body: Partial<WorkerDraft>): Worker {
      const draft = parseWorkerDraft(body)
      if (draft.pii && !canViewPii(role)) forbidden('ПДн может вносить только роль «Администратор»')
      const record: WorkerRecord = {
        id: uid('p'),
        fullName: draft.fullName,
        position: draft.position,
        phone: draft.phone,
        hiredAt: draft.hiredAt,
        note: draft.note,
        employment: 'active',
        photoUpdatedAt: null,
        documents: [],
        pii: draft.pii ?? { ...EMPTY_PII },
      }
      state.workers.unshift(record)
      return toWorker(record, role)
    },

    updateWorker(role: RoleId, id: string, body: Partial<WorkerDraft>): Worker {
      const record = findWorker(id)
      const draft = parseWorkerDraft(body)
      if (draft.pii && !canViewPii(role)) forbidden('ПДн может изменять только роль «Администратор»')
      Object.assign(record, {
        fullName: draft.fullName,
        position: draft.position,
        phone: draft.phone,
        hiredAt: draft.hiredAt,
        note: draft.note,
      })
      if (draft.pii) record.pii = draft.pii
      return toWorker(record, role)
    },

    /** Physical deletion is allowed only for a worker without history; otherwise dismiss them. */
    async removeWorker(id: string): Promise<void> {
      const record = findWorker(id)
      if (workerHasHistory(record, state.brigades, state.assignments)) {
        conflict('У сотрудника есть документы или назначения — переведите его в статус «Уволен»')
      }
      if (record.photoFileId) await disk.trash(record.photoFileId)
      photos.delete(id)
      state.workers = state.workers.filter((w) => w.id !== id)
      state.brigades = state.brigades.map((b) => withoutWorker(b, id))
    },

    setEmployment(role: RoleId, id: string, value: unknown): WithWarnings<Worker> {
      if (!isEmploymentStatus(value)) badRequest('Неизвестный статус сотрудника')
      const record = findWorker(id)
      record.employment = value
      const warnings: string[] = []
      if (value === 'fired') {
        const left = state.brigades.filter((b) => b.memberIds.includes(id))
        state.brigades = state.brigades.map((b) => withoutWorker(b, id))
        if (left.length) warnings.push(`Выведен из состава: ${left.map((b) => b.name).join(', ')}`)
        const items = deps.equipmentOf?.(record) ?? []
        if (items.length) warnings.push(`За сотрудником числится оборудование: ${items.join('; ')}`)
        const cancelled = deps.onFired?.(id) ?? 0
        if (cancelled) warnings.push(`Отозваны назначенные проверки знаний: ${cancelled}`)
      }
      return { item: toWorker(record, role), warnings }
    },

    async addDocument(role: RoleId, workerId: string, body: Partial<DocumentMeta>, file: StoredFile): Promise<Worker> {
      findWorker(workerId)
      const meta = parseDocumentMeta(body)
      if (!file.data.length) badRequest('Файл пустой')
      if (file.data.length > DOCUMENT_MAX_BYTES) badRequest('Файл больше 20 МБ')
      const mimeType = documentUploadMimeType(meta.fileName)
      if (!mimeType) badRequest(DOCUMENT_UPLOAD_ERROR)
      const { record, uploaded } = await uploadFor(workerId, meta.fileName || meta.title, { data: file.data, mimeType })
      record.documents.unshift({
        id: uid('doc'),
        ...meta,
        mimeType,
        size: file.data.length,
        uploadedAt: nowIso(),
        storagePath: uploaded.path,
        diskFileId: uploaded.fileId,
      })
      return toWorker(record, role)
    },

    updateDocument(role: RoleId, workerId: string, docId: string, body: Partial<DocumentMeta>): Worker {
      const record = findWorker(workerId)
      const doc = record.documents.find((d) => d.id === docId) ?? notFound('Документ не найден')
      const meta = parseDocumentMeta({ ...body, fileName: doc.fileName })
      applyDocumentMeta(doc, meta)
      return toWorker(record, role)
    },

    async removeDocument(role: RoleId, workerId: string, docId: string): Promise<Worker> {
      const doc = findWorker(workerId).documents.find((d) => d.id === docId) ?? notFound('Документ не найден')
      if (doc.diskFileId) await disk.trash(doc.diskFileId)
      const record = findWorker(workerId)
      record.documents = record.documents.filter((d) => d.id !== docId)
      legacyFiles.delete(docId)
      return toWorker(record, role)
    },

    /** A file deleted on Disk disappears from the card right away, without waiting for the sync. */
    async documentFile(workerId: string, docId: string): Promise<{ doc: WorkerDocument; file: StoredFile }> {
      const doc = findWorker(workerId).documents.find((d) => d.id === docId) ?? notFound('Документ не найден')
      if (!doc.diskFileId) return { doc: publicDocument(structuredClone(doc)), file: legacyFiles.get(docId) ?? notFound('Файл документа не найден') }
      try {
        return { doc: publicDocument(structuredClone(doc)), file: await disk.download(doc.diskFileId) }
      } catch (error) {
        if (!isFileUnavailable(error)) throw error
        const record = state.workers.find((w) => w.id === workerId)
        if (record) record.documents = record.documents.filter((d) => d.id !== docId)
        save()
        notFound(FILE_DELETED_ON_DISK)
      }
    },

    /**
     * ZIP of all worker documents. Unavailable Disk files are skipped (warn); the card is not mutated.
     * Empty list → 404 {@link NO_DOCUMENTS_TO_DOWNLOAD}; zero successful downloads → 404 {@link FAILED_TO_DOWNLOAD_DOCUMENTS}.
     */
    async documentsArchive(workerId: string): Promise<{ fileName: string; file: StoredFile }> {
      const record = findWorker(workerId)
      if (!record.documents.length) notFound(NO_DOCUMENTS_TO_DOWNLOAD)

      const downloaded: { preferredName: string; data: Buffer }[] = []
      for (const doc of record.documents) {
        try {
          let file: StoredFile
          if (!doc.diskFileId) {
            const legacy = legacyFiles.get(doc.id)
            if (!legacy) {
              log.warn('Документ без файла пропущен при сборке архива', { workerId, docId: doc.id })
              continue
            }
            file = legacy
          } else {
            file = await disk.download(doc.diskFileId)
          }
          downloaded.push({ preferredName: doc.fileName || doc.title, data: file.data })
        } catch (error) {
          if (!isFileUnavailable(error)) throw error
          log.warn('Документ недоступен на Диске, пропущен при сборке архива', { workerId, docId: doc.id })
        }
      }
      if (!downloaded.length) notFound(FAILED_TO_DOWNLOAD_DOCUMENTS)

      const names = uniqueZipNames(downloaded.map((entry) => entry.preferredName))
      return {
        fileName: `${record.fullName} — документы.zip`,
        file: {
          data: zip(downloaded.map((entry, i) => ({ name: names[i]!, data: entry.data }))),
          mimeType: 'application/zip',
        },
      }
    },

    async setPhoto(role: RoleId, id: string, file: StoredFile): Promise<Worker> {
      findWorker(id)
      if (!file.mimeType.startsWith('image/')) badRequest('Фото должно быть изображением')
      if (!file.data.length) badRequest('Файл пустой')
      if (file.data.length > PHOTO_MAX_BYTES) badRequest('Фото больше 5 МБ')
      const { record, uploaded } = await uploadFor(id, `Фото${PHOTO_EXTENSIONS[file.mimeType] ?? ''}`, file)
      if (record.photoFileId) await disk.trash(record.photoFileId)
      photos.set(id, file)
      record.photoFileId = uploaded.fileId
      record.photoUpdatedAt = nowIso()
      return toWorker(record, role)
    },

    async removePhoto(role: RoleId, id: string): Promise<Worker> {
      const fileId = findWorker(id).photoFileId
      if (fileId) await disk.trash(fileId)
      const record = findWorker(id)
      dropPhoto(record)
      return toWorker(record, role)
    },

    /** Served from the local copy; the sync removes it when the photo is deleted on Disk. */
    async photo(id: string): Promise<StoredFile> {
      const record = findWorker(id)
      const cached = photos.get(id)
      if (cached) return cached
      if (!record.photoFileId) notFound('Фото не загружено')
      const file = await disk.download(record.photoFileId)
      photos.set(id, file)
      return file
    },

    diskFileIds(): string[] {
      return state.workers.flatMap((w) => [...w.documents.map((d) => d.diskFileId ?? ''), w.photoFileId ?? '']).filter(Boolean)
    },

    forgetDiskFiles(gone: ReadonlySet<string>): string[] {
      const lines: string[] = []
      for (const worker of state.workers) {
        for (const doc of worker.documents) {
          if (doc.diskFileId && gone.has(doc.diskFileId)) lines.push(`${worker.fullName}: документ «${doc.title}»`)
        }
        worker.documents = worker.documents.filter((d) => !(d.diskFileId && gone.has(d.diskFileId)))
        if (worker.photoFileId && gone.has(worker.photoFileId)) {
          dropPhoto(worker)
          lines.push(`${worker.fullName}: фото`)
        }
      }
      if (lines.length) save()
      return lines
    },

    listBrigades(viewer?: Pick<User, 'role' | 'workerId'>): Brigade[] {
      const list =
        viewer?.role === 'master' && viewer.workerId
          ? state.brigades.filter((b) => b.masterIds.includes(viewer.workerId!))
          : state.brigades
      return structuredClone(list)
    },

    createBrigade(body: Partial<BrigadeDraft>): Brigade {
      const brigade: Brigade = { id: uid('b'), ...parseBrigadeDraft(body, null) }
      state.brigades.push(brigade)
      return structuredClone(brigade)
    },

    updateBrigade(id: string, body: Partial<BrigadeDraft>): Brigade {
      const brigade = findBrigade(id)
      if (brigade.archived) conflict('Бригада в архиве — сначала верните её из архива')
      Object.assign(brigade, parseBrigadeDraft(body, id))
      return structuredClone(brigade)
    },

    /** Deletes a brigade without past assignments together with its future ones. */
    removeBrigade(id: string): void {
      findBrigade(id)
      if (hasPastAssignments(state.assignments, (a) => a.brigadeId === id, today())) {
        conflict('У бригады есть прошлые или текущие назначения — отправьте её в архив')
      }
      state.brigades = state.brigades.filter((b) => b.id !== id)
      dropFutureAssignments((a) => a.brigadeId === id)
    },

    setBrigadeArchived(id: string, archived: boolean): Brigade {
      const brigade = findBrigade(id)
      if (archived) {
        if (isBusyToday((a) => a.brigadeId === id)) conflict('Бригада сейчас работает на объекте — сначала завершите назначение')
        dropFutureAssignments((a) => a.brigadeId === id)
        brigade.archived = true
      } else {
        if (membershipConflicts(brigade.memberIds, state.brigades, id).length) {
          conflict('Часть состава уже работает в других бригадах — вернуть бригаду из архива нельзя')
        }
        delete brigade.archived
      }
      return structuredClone(brigade)
    },

    listAssignments(filter: { objectId?: string; brigadeId?: string }): BrigadeAssignment[] {
      return structuredClone(
        state.assignments
          .filter((a) => !filter.objectId || a.objectId === filter.objectId)
          .filter((a) => !filter.brigadeId || a.brigadeId === filter.brigadeId)
          .sort((a, b) => a.from.localeCompare(b.from)),
      )
    },

    createAssignment(actor: AssignmentActor, body: Partial<AssignmentDraft>): WithWarnings<BrigadeAssignment> {
      const { item, warnings } = checkCompliance(actor, body, null)
      assertMasterOwnsBrigade(actor, findBrigade(item.brigadeId))
      const assignment: BrigadeAssignment = { id: uid('a'), ...item }
      state.assignments.push(assignment)
      return { item: structuredClone(assignment), warnings }
    },

    updateAssignment(actor: AssignmentActor, id: string, body: Partial<AssignmentDraft>): WithWarnings<BrigadeAssignment> {
      const index = state.assignments.findIndex((a) => a.id === id)
      if (index < 0) notFound('Назначение не найдено')
      const { item, warnings } = checkCompliance(actor, body, id)
      assertMasterOwnsBrigade(actor, findBrigade(item.brigadeId))
      state.assignments[index] = { id, ...item }
      return { item: structuredClone(state.assignments[index]), warnings }
    },

    removeAssignment(id: string): void {
      if (!state.assignments.some((a) => a.id === id)) notFound('Назначение не найдено')
      state.assignments = state.assignments.filter((a) => a.id !== id)
    },

    hasObjectHistory(objectId: string): boolean {
      return hasPastAssignments(state.assignments, (a) => a.objectId === objectId, today())
    },

    isObjectBusy(objectId: string): boolean {
      return isBusyToday((a) => a.objectId === objectId)
    },

    removeAssignmentsForObject(objectId: string): void {
      state.assignments = state.assignments.filter((a) => a.objectId !== objectId)
    },

    removeFutureAssignmentsForObject(objectId: string): void {
      dropFutureAssignments((a) => a.objectId === objectId)
    },

    closeAssignmentsForObject(objectId: string, lastDay: string): void {
      state.assignments = state.assignments
        .filter((a) => a.objectId !== objectId || a.from <= lastDay)
        .map((a) => (a.objectId === objectId && a.to > lastDay ? { ...a, to: lastDay } : a))
    },

    /** Crew on duty: fired workers are excluded, vacation is reported through `employment`. */
    crew(objectId: string, date: string): ObjectCrew[] {
      return state.assignments
        .filter((a) => a.objectId === objectId && rangeContains(a.from, a.to, date))
        .map((assignment) => {
          const brigade = findBrigade(assignment.brigadeId)
          const people = (ids: string[]) => ids.map(crewMember).filter((m): m is CrewMember => m !== null)
          const leaders = new Set([...brigade.masterIds, ...brigade.foremanIds])
          return {
            assignment: structuredClone(assignment),
            brigadeName: brigade.name,
            masters: people(brigade.masterIds),
            foremen: people(brigade.foremanIds),
            members: people(brigade.memberIds.filter((id) => !leaders.has(id))),
          }
        })
    },
  }

  return persisted(
    repository,
    [
      'createWorker',
      'updateWorker',
      'removeWorker',
      'setEmployment',
      'addDocument',
      'updateDocument',
      'removeDocument',
      'setPhoto',
      'removePhoto',
      'createBrigade',
      'updateBrigade',
      'removeBrigade',
      'setBrigadeArchived',
      'createAssignment',
      'updateAssignment',
      'removeAssignment',
      'removeAssignmentsForObject',
      'removeFutureAssignmentsForObject',
      'closeAssignmentsForObject',
    ],
    () => snapshot.save(state),
  )
}

export type PersonnelRepository = ReturnType<typeof createPersonnelRepository>
