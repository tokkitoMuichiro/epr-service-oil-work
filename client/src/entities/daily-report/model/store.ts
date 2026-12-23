import { cached, dequeue, enqueue, pending, storageFor } from './offline'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useRoleStore } from '@/entities/role'
import { ApiError, errorMessage as toMessage } from '@/shared/api'
import { reloadStatus } from '@/shared/lib/load-status'
import { dailyReportsApi } from '../api/reports'
import type { DailyReport, DailyReportDraft, ReportObjectRef, ReportsMode } from './types'

export const useDailyReportsStore = defineStore('daily-reports', () => {
  const catalog = ref<ReportObjectRef[]>([])
  const active = ref<ReportObjectRef[]>([])
  const objects = ref<ReportObjectRef[]>([])
  const reports = ref<DailyReport[]>([])
  const status = ref<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const errorMessage = ref('')
  const searchQuery = ref('')
  const searching = ref(false)
  const searchError = ref('')
  let searchRequest = 0
  const mode = ref<ReportsMode>('create')
  const selectedObjectId = ref<string | null>(null)
  const selectedDate = ref<string | null>(null)
  const archiveDates = ref<string[]>([])
  const archiveError = ref('')
  const viewingReport = ref<DailyReport | null>(null)
  const saving = ref(false)
  const saveError = ref('')
  const lastSaved = ref<DailyReport | null>(null)

  const session = useRoleStore()
  const queue = ref<DailyReportDraft[]>([])
  const trusted = ref(false)
  const queueErrors = ref<Record<string, string>>({})
  function refreshQueue() {
    const id = session.user?.id
    trusted.value = !!id && cached()?.id === id
    try {
      queue.value = id ? pending(id) : []
      const activeIds = new Set(queue.value.map((shift) => shift.operationId))
      for (const id of Object.keys(queueErrors.value)) {
        if (!activeIds.has(id)) delete queueErrors.value[id]
      }
    } catch {
      queue.value = []
      saveError.value = 'Не удалось прочитать очередь устройства'
    }
  }
  watch(
    () => session.user?.id,
    () => {
      queueErrors.value = {}
      clearObject()
      reports.value = []
      catalog.value = []
      active.value = []
      objects.value = []
      mode.value = 'create'
      status.value = 'idle'
      refreshQueue()
    },
    { immediate: true, flush: 'sync' },
  )

  function cancelQueued(draft: DailyReportDraft) {
    try {
      if (session.user) dequeue(session.user.id, draft)
    } catch {
      saveError.value = 'Не удалось очистить очередь на устройстве'
    }
    refreshQueue()
  }
  async function flush() {
    if (saving.value || !session.user || !navigator.onLine) return
    refreshQueue()
    const id = session.user.id
    for (const draft of [...queue.value]) {
      if (id !== session.user?.id || !navigator.onLine) break
      const saved = await saveReport(draft)
      if (!saved && draft.operationId && id === session.user?.id) {
        queueErrors.value[draft.operationId] = saveError.value
      }
    }
  }

  const selectedObject = computed(() => catalog.value.find((o) => o.id === selectedObjectId.value) ?? null)

  const isEmpty = computed(() => status.value === 'ready' && catalog.value.length === 0)

  const objectReportDates = computed(() => {
    if (!selectedObjectId.value) return [] as string[]
    return reports.value.filter((r) => r.objectId === selectedObjectId.value).map((r) => r.date)
  })

  async function load() {
    status.value = reloadStatus(status.value)
    errorMessage.value = ''
    try {
      const [objs, available, allReports] = await Promise.all([
        dailyReportsApi.listObjects('', true),
        dailyReportsApi.listObjects(''),
        dailyReportsApi.listReports(),
      ])
      active.value = available
      catalog.value = objs
      reports.value = allReports
      status.value = 'ready'
      if (selectedObjectId.value && !objs.some((o) => o.id === selectedObjectId.value)) {
        clearObject()
      }
      await search(searchQuery.value)
    } catch (e) {
      status.value = 'error'
      errorMessage.value = toMessage(e, 'Ошибка загрузки')
    }
  }

  /** Фильтрует только список объектов: общий статус и выбранный объект не трогает. */
  async function search(query: string) {
    searchQuery.value = query
    const request = ++searchRequest
    searchError.value = ''
    if (!navigator.onLine) {
      const list = mode.value === 'archive' ? catalog.value : active.value
      objects.value = list.filter((o) =>
        [o.name, o.location, o.contractName].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
      )
      return
    }
    if (!query.trim()) {
      searching.value = false
      objects.value = mode.value === 'archive' ? catalog.value : active.value
      return
    }
    searching.value = true
    try {
      const found = await dailyReportsApi.listObjects(query, mode.value === 'archive')
      if (request === searchRequest) objects.value = found
    } catch (e) {
      if (request === searchRequest) searchError.value = toMessage(e, 'Не удалось выполнить поиск')
    } finally {
      if (request === searchRequest) searching.value = false
    }
  }

  function setMode(next: ReportsMode) {
    mode.value = next
    if (next === 'create' && !active.value.some((o) => o.id === selectedObjectId.value)) clearObject()
    void search(searchQuery.value)
    lastSaved.value = null
    saveError.value = ''
    viewingReport.value = null
    selectedDate.value = null
    if (next === 'archive' && selectedObjectId.value) {
      void loadArchiveDates(selectedObjectId.value)
    }
  }

  function selectObject(id: string) {
    selectedObjectId.value = id
    lastSaved.value = null
    saveError.value = ''
    viewingReport.value = null
    selectedDate.value = null
    if (mode.value === 'archive') {
      void loadArchiveDates(id)
    }
  }

  function clearObject() {
    selectedObjectId.value = null
    selectedDate.value = null
    viewingReport.value = null
    archiveDates.value = []
    archiveError.value = ''
    lastSaved.value = null
  }

  async function loadArchiveDates(objectId: string) {
    archiveError.value = ''
    try {
      const dates = await dailyReportsApi.listDates(objectId)
      if (selectedObjectId.value === objectId) archiveDates.value = dates
    } catch (e) {
      archiveDates.value = []
      archiveError.value = toMessage(e, 'Не удалось загрузить архив')
    }
  }

  async function openArchiveDate(date: string) {
    if (!selectedObjectId.value) return
    const objectId = selectedObjectId.value
    selectedDate.value = date
    archiveError.value = ''
    try {
      const report = await dailyReportsApi.getByObjectAndDate(objectId, date)
      if (selectedObjectId.value === objectId && selectedDate.value === date && mode.value === 'archive')
        viewingReport.value = report
    } catch (e) {
      if (selectedObjectId.value !== objectId || selectedDate.value !== date) return
      viewingReport.value = null
      archiveError.value = toMessage(e, 'Не удалось открыть отчёт')
    }
  }

  async function openSavedInArchive() {
    const saved = lastSaved.value
    if (!saved) return
    selectedObjectId.value = saved.objectId
    setMode('archive')
    await openArchiveDate(saved.date)
  }

  async function saveReport(draft: DailyReportDraft): Promise<DailyReport | null> {
    if (saving.value || !session.user) return null
    if (!draft.operationId && queue.value.some((d) => d.date === draft.date && d.objectId === draft.objectId)) {
      saveError.value = 'Смена ожидает отправки. Отмените её в очереди перед правкой.'
      return null
    }
    const userId = session.user.id
    const operationId = draft.operationId || crypto.randomUUID?.() || String(Date.now()) + '-' + Math.random()
    const submission = { ...draft, operationId, submittedBy: userId }
    saving.value = true
    saveError.value = ''
    try {
      const { item: saved, bitrixWarning } = await dailyReportsApi.save(submission)
      if (session.user?.id !== userId) return null
      cancelQueued(submission)
      try {
        const key = 'erp:shift:' + JSON.stringify([userId, draft.objectId])
        storageFor(userId).removeItem(key + ':' + draft.date)
        if (storageFor(userId).getItem(key) === draft.date) storageFor(userId).removeItem(key)
      } catch {
        /* server confirmed the write */
      }
      reports.value = [saved, ...reports.value.filter((r) => r.id !== saved.id)]
      if (selectedObjectId.value !== saved.objectId) return saved
      lastSaved.value = saved
      if (mode.value === 'archive' && selectedObjectId.value) {
        await loadArchiveDates(selectedObjectId.value)
      }
      if (bitrixWarning)
        saveError.value = 'Отчёт сохранён в ERP. Не удалось отправить комментарий в Битрикс24. Проверьте задачу.'
      return saved
    } catch (e) {
      if (session.user?.id !== userId) return null
      saveError.value = toMessage(e, 'Не удалось сохранить')
      if (e instanceof ApiError && e.status === 0) {
        try {
          enqueue(userId, submission)
          refreshQueue()
        } catch {
          saveError.value = 'Нет связи. Очередь недоступна, не закрывайте форму.'
        }
      }
      return null
    } finally {
      saving.value = false
    }
  }

  return {
    objects,
    active,
    reports,
    status,
    errorMessage,
    searchQuery,
    searching,
    searchError,
    mode,
    selectedObjectId,
    selectedObject,
    selectedDate,
    archiveDates,
    archiveError,
    viewingReport,
    saving,
    queue,
    queueErrors,
    trusted,
    refreshQueue,
    flush,
    cancelQueued,
    saveError,
    lastSaved,
    isEmpty,
    objectReportDates,
    load,
    search,
    setMode,
    selectObject,
    clearObject,
    loadArchiveDates,
    openArchiveDate,
    openSavedInArchive,
    saveReport,
  }
})
