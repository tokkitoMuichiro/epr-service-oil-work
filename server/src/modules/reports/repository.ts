import { recordChanges } from '../../changes.js'
import { persisted, type Database, type Storage } from '../../db.js'
import { badRequest, conflict, notFound, nowIso, trimmed, uid } from '../../http.js'
import {
  parseReportVolume,
  reportStoragePath,
  validateReportDraft,
  type DailyReport,
  type DailyReportDraft,
  type DronePeriod,
  type ReportWorkItem,
} from '../../shared.js'
import type { ContractsRepository } from '../contracts/repository.js'

function byDateDesc(a: DailyReport, b: DailyReport) {
  return b.date.localeCompare(a.date)
}

function parseDraft(body: Partial<DailyReportDraft>): DailyReportDraft {
  const periods: DronePeriod[] = Array.isArray(body.dronePeriods) ? body.dronePeriods : []
  const workItems: ReportWorkItem[] = Array.isArray(body.workItems) ? body.workItems : []
  const draft: DailyReportDraft = {
    operationId: trimmed(body.operationId).slice(0, 80) || undefined,
    objectId: trimmed(body.objectId),
    date: trimmed(body.date),
    authorName: trimmed(body.authorName),
    workStartFrom: trimmed(body.workStartFrom),
    workStartTo: trimmed(body.workStartTo),
    estimatedCompletion: trimmed(body.estimatedCompletion),
    dronePeriods: periods
      .map((p) => ({ from: trimmed(p?.from), to: trimmed(p?.to) }))
      .filter((p) => p.from || p.to),
    staffItr: trimmed(body.staffItr),
    staffForemen: trimmed(body.staffForemen),
    staffWorkers: trimmed(body.staffWorkers),
    workStage: trimmed(body.workStage),
    techMeans: trimmed(body.techMeans),
    volumes: trimmed(body.volumes),
    workItems: workItems
      .map((w) => ({
        itemId: trimmed(w?.itemId),
        name: trimmed(w?.name),
        unit: trimmed(w?.unit),
        volume: parseReportVolume(w?.volume),
      }))
      .filter((w) => w.itemId),
    ppe: trimmed(body.ppe),
    nextDay: trimmed(body.nextDay),
    problems: trimmed(body.problems),
  }
  const error = validateReportDraft(draft)
  if (error) badRequest(error)
  return draft
}

/**
 * One row per daily report in `daily_reports`. Migrates once from the legacy JSON snapshot
 * `reports` so older databases keep working without rewriting the whole file on each save.
 */
function migrateFromSnapshot(db: Database, storage: Storage): void {
  const count = (db.prepare('SELECT COUNT(*) AS n FROM daily_reports').get() as { n: number }).n
  if (count > 0) return
  const legacy = storage.snapshot<DailyReport[]>('reports', { empty: () => [] })
  if (!legacy.state.length) return
  const insert = db.prepare(
    'INSERT OR REPLACE INTO daily_reports (id, object_id, date, payload, updated_at) VALUES (?, ?, ?, ?, ?)',
  )
  db.exec('BEGIN')
  try {
    for (const report of legacy.state) {
      insert.run(report.id, report.objectId, report.date, JSON.stringify(report), report.updatedAt)
    }
    // Keep an empty snapshot so older code paths / size metrics do not show a huge blob.
    legacy.save([])
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function createReportsRepository(contracts: ContractsRepository, storage: Storage) {
  const db = storage.db
  migrateFromSnapshot(db, storage)

  const selectAll = db.prepare('SELECT payload FROM daily_reports ORDER BY date DESC')
  const selectByObject = db.prepare('SELECT payload FROM daily_reports WHERE object_id = ? ORDER BY date DESC')
  const selectOne = db.prepare('SELECT payload FROM daily_reports WHERE object_id = ? AND date = ?')
  const selectExists = db.prepare('SELECT 1 AS ok FROM daily_reports WHERE object_id = ? LIMIT 1')
  const selectDates = db.prepare('SELECT date FROM daily_reports WHERE object_id = ? ORDER BY date DESC')
  const upsert = db.prepare(
    `INSERT INTO daily_reports (id, object_id, date, payload, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(object_id, date) DO UPDATE SET
       id = excluded.id,
       payload = excluded.payload,
       updated_at = excluded.updated_at`,
  )

  function parsePayload(payload: string): DailyReport {
    return JSON.parse(payload) as DailyReport
  }

  db.exec(`CREATE TABLE IF NOT EXISTS report_history (
    seq INTEGER PRIMARY KEY, report_id TEXT NOT NULL, payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS report_history_id ON report_history(report_id)`)

  function write(draft: DailyReportDraft, version: string | undefined, actor: string,
    transition?: DailyReport['state'], note = '', send = false): DailyReport {
    db.exec('BEGIN IMMEDIATE')
    try {
      const row = selectOne.get(draft.objectId, draft.date)
      const old = row && parsePayload(String(row.payload))
      if (old ? version !== old.updatedAt || !version : version !== undefined || transition) {
        conflict('Отчёт уже существует или изменён. Откройте актуальную версию в архиве.')
      }
      if (old?.delivery === 'pending' && Date.now() - Date.parse(old.updatedAt) < 120000) {
        conflict('Дождитесь завершения отправки в Битрикс24')
      }
      if (old?.state === 'approved') conflict('Утверждённый отчёт защищён от изменений')
      if (old?.state === 'review' && !['approved', 'returned'].includes(transition ?? '')) {
        conflict('Отчёт уже на проверке')
      }
      if ((transition === 'approved' || transition === 'returned') && old?.state !== 'review') {
        conflict('Отчёт ещё не отправлен на проверку')
      }
      const now = old && old.updatedAt >= nowIso() ? new Date(Date.parse(old.updatedAt) + 1).toISOString() : nowIso()
      const report: DailyReport = {
        ...(transition && old ? old : draft),
        id: old?.id ?? uid('r'), createdAt: old?.createdAt ?? now, updatedAt: now,
        deliveryKey: transition ? old?.deliveryKey : send ? uid('delivery') + '-' + now : undefined,
        deliveryTask: transition ? old?.deliveryTask : send ? contracts.findObject(draft.objectId)?.object.bitrixTaskId ?? undefined : undefined,
        delivery: transition ? old?.delivery : send ? 'pending' : undefined,
        changedBy: actor, state: transition ?? 'saved', reviewNote: note,
        storagePath: reportStoragePath(draft.objectId, draft.date),
      }
      if (old) db.prepare('INSERT INTO report_history(report_id,payload) VALUES (?,?)').run(old.id, JSON.stringify(old))
      upsert.run(report.id, report.objectId, report.date, JSON.stringify(report), now)
      recordChanges('report['+report.id+']',old,report)
      db.exec('COMMIT')
      return report
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  const repository = {
    // A delayed Bitrix response must never overwrite a newer version of the shift.
    delivery(item: DailyReport, status: 'pending' | 'sent' | 'failed') {
      const result = db.prepare(`UPDATE daily_reports SET payload=json_set(payload,'$.delivery',?)
        WHERE id=? AND updated_at=? AND json_extract(payload,'$.delivery')=?`)
        .run(status, item.id, item.updatedAt, item.delivery ?? '')
      if (result.changes !== 1) conflict('Состояние отправки изменилось. Обновите архив.')
      recordChanges('report['+item.id+']',{delivery:item.delivery},{delivery:status})
      return { ...item, delivery: status }
    },
    history(id: string) {
      return db.prepare('SELECT payload FROM report_history WHERE report_id=? ORDER BY seq DESC')
        .all(id).map(row => parsePayload(String(row.payload)))
    },
    transition(item: DailyReport, version: string, actor: string, state: 'review' | 'returned' | 'approved', note: string) {
      return write(item, version, actor, state, note)
    },
    hasReports(objectId: string): boolean {
      return Boolean(selectExists.get(objectId))
    },

    list(objectId?: string): DailyReport[] {
      const rows = (
        objectId ? selectByObject.all(objectId) : selectAll.all()
      ) as { payload: string }[]
      return rows.map((r) => parsePayload(r.payload)).sort(byDateDesc)
    },

    dates(objectId: string): string[] {
      return (selectDates.all(objectId) as { date: string }[]).map((r) => r.date)
    },

    get(objectId: string, date: string): DailyReport {
      const row = selectOne.get(objectId, date) as { payload: string } | undefined
      if (!row) notFound('Отчёта за эту дату нет')
      return structuredClone(parsePayload(row.payload))
    },

    save(body: Partial<DailyReportDraft>, actor = '', send = false): DailyReport {
      const draft = parseDraft(body)
      const found = contracts.findObject(draft.objectId)
      if (!found) notFound('Объект не найден')
      draft.workItems = draft.workItems.map((item) => {
        const work = found.object.works.find((entry) => entry.id === item.itemId)
        if (!work) badRequest(`Вид работ «${item.name || item.itemId}» не найден на объекте`)
        return { itemId: work.id, name: work.title, unit: work.unit, volume: item.volume }
      })
      return write(draft, body.expectedVersion, actor, undefined, '', send)
    },
  }

  // `save` writes the row itself; persisted still wraps for a uniform mutator contract.
  return persisted(repository, ['save'], () => undefined)
}

export type ReportsRepository = ReturnType<typeof createReportsRepository>
