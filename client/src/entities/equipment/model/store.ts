import { defineStore } from 'pinia'
import { computed, ref, watch, type Ref } from 'vue'
import { DOCUMENT_UPLOAD_ERROR, documentUploadMimeType } from '@shared/files'
import { useRoleStore } from '@/entities/role'
import { ApiError, errorMessage as toMessage } from '@/shared/api'
import { reloadStatus } from '@/shared/lib/load-status'
import { equipmentApi } from '../api/equipment'
import {
  REPAIR_WAREHOUSE_SLUG,
  authFor,
  canConfirmFill,
  isIncomingFor,
  isOnOrIncomingToWarehouse,
  ownerLabel,
  ownsItem,
  type BitrixExportResult,
  type BulkTransferDraft,
  type BulkTransferResult,
  type EquipmentCondition,
  type EquipmentDraft,
  type EquipmentItem,
  type EquipmentPatch,
  type EquipmentPermission,
  type EquipmentPerson,
  type EquipmentState,
  type Transfer,
  type TransferDraft,
  type Warehouse,
  type WarehouseDraft,
} from './types'

const NOBODY: EquipmentPerson = { id: '', fullName: '—', role: 'office', warehouseIds: [] }

/** Keeps the old reference when nothing changed, so lists and open cards do not re-render on every refresh. */
function assignChanged<T>(target: Ref<T>, next: T) {
  if (JSON.stringify(target.value) !== JSON.stringify(next)) target.value = next
}

/** No connection, an expired session or a restarting server: the next refresh or user action deals with it. */
function isTransient(error: unknown) {
  return error instanceof ApiError && (error.status === 0 || error.status === 401 || error.status >= 500)
}

export const useEquipmentStore = defineStore('equipment', () => {
  const roleStore = useRoleStore()
  const persona = ref<EquipmentPerson>(NOBODY)
  const permissions = ref<EquipmentPermission[]>([])
  const people = ref<EquipmentPerson[]>([])
  const warehouses = ref<Warehouse[]>([])
  const items = ref<EquipmentItem[]>([])
  const transfers = ref<Transfer[]>([])
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const errorMessage = ref('')
  const actionError = ref('')
  const busy = ref(false)
  const lastBitrixExport = ref<BitrixExportResult | null>(null)
  /** Grows with every foreground load or reset: a background answer requested earlier is stale. */
  let revision = 0

  const auth = computed(() => authFor(persona.value, permissions.value))
  const isReady = computed(() => status.value === 'ready')

  function reset() {
    revision += 1
    persona.value = NOBODY
    permissions.value = []
    people.value = []
    warehouses.value = []
    items.value = []
    transfers.value = []
    status.value = 'idle'
    errorMessage.value = ''
    actionError.value = ''
    busy.value = false
    lastBitrixExport.value = null
  }

  // Drop cached state on logout / user or role switch so inbox and badges never show the previous persona.
  watch(
    () => (roleStore.user ? `${roleStore.user.id}:${roleStore.user.role}` : null),
    (key, previous) => {
      if (key === previous) return
      reset()
    },
  )

  const repairWarehouse = computed(() => warehouses.value.find((w) => w.slug === REPAIR_WAREHOUSE_SLUG) ?? null)

  const pendingIncoming = computed(() =>
    items.value.filter((item) => isIncomingFor(auth.value, item, transfers.value)),
  )

  const needsFixMine = computed(() =>
    items.value.filter((item) => item.fillStatus === 'NEEDS_FIX' && ownsItem(auth.value, item)),
  )

  const pendingReview = computed(() =>
    items.value.filter((item) => item.fillStatus === 'PENDING_REVIEW' && canConfirmFill(auth.value, item)),
  )

  const myItems = computed(() =>
    items.value.filter(
      (item) =>
        (item.ownerType === 'USER' && item.ownerUserId === persona.value.id) ||
        isIncomingFor(auth.value, item, transfers.value),
    ),
  )

  function applyState(state: EquipmentState) {
    assignChanged(persona, state.persona)
    assignChanged(permissions, state.permissions)
    assignChanged(people, state.people)
    assignChanged(warehouses, state.warehouses)
    // Transfers first: a pending item without its transfer would not count as incoming.
    assignChanged(transfers, state.transfers)
    assignChanged(items, state.items)
  }

  async function fetchState() {
    revision += 1
    applyState(await equipmentApi.state())
  }

  /** Picks up other people's changes (incoming transfers, repairs) while the app stays open. */
  async function refreshInBackground() {
    if (status.value !== 'ready' || busy.value) return
    const requested = revision
    try {
      const state = await equipmentApi.state()
      if (requested === revision && !busy.value) applyState(state)
    } catch (e) {
      if (!isTransient(e)) actionError.value = toMessage(e, 'Не удалось обновить данные оборудования')
    }
  }

  async function load() {
    status.value = reloadStatus(status.value)
    errorMessage.value = ''
    actionError.value = ''
    try {
      await fetchState()
      status.value = 'ready'
    } catch (e) {
      status.value = 'error'
      errorMessage.value = toMessage(e, 'Ошибка загрузки')
    }
  }

  async function mutate(action: () => Promise<unknown>, fallback: string): Promise<boolean> {
    busy.value = true
    actionError.value = ''
    try {
      await action()
      await fetchState()
      return true
    } catch (e) {
      actionError.value = toMessage(e, fallback)
      return false
    } finally {
      busy.value = false
    }
  }

  function clearActionError() {
    actionError.value = ''
  }

  function findItem(id: string | null | undefined) {
    return items.value.find((i) => i.id === id) ?? null
  }

  function personName(id?: string | null) {
    return people.value.find((p) => p.id === id)?.fullName ?? '—'
  }

  function warehouseName(id?: string | null) {
    return warehouses.value.find((w) => w.id === id)?.name ?? '—'
  }

  function labelForOwner(item: EquipmentItem) {
    return ownerLabel(item, people.value, warehouses.value)
  }

  function itemsOfUser(userId: string) {
    return items.value.filter((i) => i.ownerType === 'USER' && i.ownerUserId === userId)
  }

  function itemsOnWarehouse(warehouseId: string) {
    return items.value.filter((i) => isOnOrIncomingToWarehouse(i, warehouseId, transfers.value))
  }

  function fetchHistory(id: string) {
    return equipmentApi.history(id)
  }

  function fetchRemarks(id: string) {
    return equipmentApi.listRemarks(id)
  }

  function createRemark(id: string, text: string) {
    return equipmentApi.createRemark(id, text)
  }

  function updateRemark(id: string, remarkId: string, text: string) {
    return equipmentApi.updateRemark(id, remarkId, text)
  }

  function removeRemark(id: string, remarkId: string) {
    return equipmentApi.removeRemark(id, remarkId)
  }

  function createItem(draft: EquipmentDraft, files: File[] = []) {
    return mutate(async () => {
      const item = await equipmentApi.create(draft)
      for (const file of files) await equipmentApi.addDocument(item.id, file)
    }, 'Не удалось создать позицию')
  }

  function updateItem(id: string, patch: EquipmentPatch) {
    return mutate(() => equipmentApi.update(id, patch), 'Не удалось сохранить карточку')
  }

  function removeItem(id: string) {
    return mutate(() => equipmentApi.remove(id), 'Не удалось удалить позицию')
  }

  function updateCondition(id: string, condition: EquipmentCondition, note?: string) {
    return mutate(() => equipmentApi.updateCondition(id, condition, note), 'Не удалось сменить состояние')
  }

  function createTransfer(draft: TransferDraft) {
    return mutate(() => equipmentApi.createTransfer(draft), 'Не удалось создать передачу')
  }

  async function bulkTransfer(draft: BulkTransferDraft): Promise<BulkTransferResult | null> {
    let result: BulkTransferResult | null = null
    const isDone = await mutate(async () => {
      result = await equipmentApi.bulkTransfer(draft)
    }, 'Не удалось передать позиции')
    return isDone ? result : null
  }

  function acceptTransfer(id: string) {
    return mutate(() => equipmentApi.accept(id), 'Не удалось принять передачу')
  }

  function cancelTransfer(id: string) {
    return mutate(() => equipmentApi.cancel(id), 'Не удалось отменить передачу')
  }

  function flagFill(id: string, comment: string) {
    return mutate(() => equipmentApi.flagFill(id, comment), 'Не удалось отправить замечание')
  }

  function confirmFill(id: string) {
    return mutate(() => equipmentApi.confirmFill(id), 'Не удалось подтвердить заполнение')
  }

  function addDocuments(id: string, files: File[]) {
    return mutate(async () => {
      for (const file of files) {
        if (!documentUploadMimeType(file.name)) throw new Error(DOCUMENT_UPLOAD_ERROR)
        await equipmentApi.addDocument(id, file)
      }
    }, 'Не удалось загрузить документ')
  }

  function removeDocument(id: string, docId: string) {
    return mutate(() => equipmentApi.removeDocument(id, docId), 'Не удалось удалить документ')
  }

  function downloadDocument(id: string, docId: string, fileName: string) {
    return mutate(() => equipmentApi.downloadDocument(id, docId, fileName), 'Не удалось скачать документ')
  }

  function saveWarehouse(draft: WarehouseDraft, id?: string) {
    return mutate(
      () => (id ? equipmentApi.updateWarehouse(id, draft) : equipmentApi.createWarehouse(draft)),
      'Не удалось сохранить базу',
    )
  }

  function removeWarehouse(id: string) {
    return mutate(() => equipmentApi.removeWarehouse(id), 'Не удалось удалить базу')
  }

  function exportExcel() {
    return mutate(() => equipmentApi.exportExcel(), 'Не удалось выгрузить Excel')
  }

  function exportToBitrix() {
    return mutate(async () => {
      lastBitrixExport.value = await equipmentApi.exportToBitrix()
    }, 'Не удалось выгрузить в Битрикс')
  }

  return {
    persona,
    permissions,
    people,
    warehouses,
    items,
    transfers,
    status,
    errorMessage,
    actionError,
    busy,
    lastBitrixExport,
    auth,
    isReady,
    repairWarehouse,
    pendingIncoming,
    needsFixMine,
    pendingReview,
    myItems,
    load,
    refreshInBackground,
    reset,
    clearActionError,
    findItem,
    personName,
    warehouseName,
    labelForOwner,
    itemsOfUser,
    itemsOnWarehouse,
    fetchHistory,
    fetchRemarks,
    createRemark,
    updateRemark,
    removeRemark,
    createItem,
    updateItem,
    removeItem,
    updateCondition,
    createTransfer,
    bulkTransfer,
    acceptTransfer,
    cancelTransfer,
    flagFill,
    confirmFill,
    addDocuments,
    removeDocument,
    downloadDocument,
    saveWarehouse,
    removeWarehouse,
    exportExcel,
    exportToBitrix,
  }
})
