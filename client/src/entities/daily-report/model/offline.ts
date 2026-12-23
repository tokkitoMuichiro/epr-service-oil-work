import type { ReportObjectRef, DailyReportDraft } from './types'

const trust = 'erp:trusted-reports'
const prefix = 'erp:outbox:'
interface Cache {
  id: string
  until: number
  objects: ReportObjectRef[]
}

export function clearOffline() {
  for (const storage of [sessionStorage, localStorage]) {
    for (const key of Object.keys(storage)) {
      if (key === trust || key.startsWith(prefix) || key.startsWith('erp:shift:') || key.startsWith('erp:queued:'))
        storage.removeItem(key)
    }
  }
}
export function cached(): Cache | null {
  try {
    const data: Cache = JSON.parse(localStorage.getItem(trust) || 'null')
    if (!data) return null
    if (data.until > Date.now() && Array.isArray(data.objects)) return data
    clearOffline()
  } catch {
    /* Storage disabled */
  }
  return null
}
export function storageFor(id: string) {
  return cached()?.id === id ? localStorage : sessionStorage
}
export function trustDevice(id: string, objects: ReportObjectRef[]) {
  localStorage.setItem(trust, JSON.stringify({ id, until: Date.now() + 7 * 86400000, objects }))
  for (const key of Object.keys(sessionStorage)) {
    if (key.startsWith(prefix + id + ':') || key.startsWith('erp:shift:[' + JSON.stringify(id) + ',')) {
      localStorage.setItem(key, sessionStorage.getItem(key)!)
      sessionStorage.removeItem(key)
    }
  }
}
function key(id: string, d: DailyReportDraft) {
  return prefix + id + ':' + JSON.stringify([d.objectId, d.date])
}
export function pending(id: string) {
  const storage = storageFor(id)
  return Object.keys(storage)
    .filter((k) => k.startsWith(prefix + id + ':'))
    .map((k) => JSON.parse(storage.getItem(k)!) as DailyReportDraft)
}
export function enqueue(id: string, draft: DailyReportDraft) {
  const storage = storageFor(id)
  const old = storage.getItem(key(id, draft))
  if (old && JSON.parse(old).operationId !== draft.operationId)
    throw Error('Смена уже в очереди. Сначала отмените предыдущую отправку.')
  const operationId = draft.operationId || crypto.randomUUID?.() || String(Date.now()) + '-' + Math.random()
  storage.setItem(key(id, draft), JSON.stringify({ ...draft, operationId }))
}
export function dequeue(id: string, draft: DailyReportDraft) {
  const storage = storageFor(id)
  const old = storage.getItem(key(id, draft))
  if (old && JSON.parse(old).operationId === draft.operationId) storage.removeItem(key(id, draft))
}
