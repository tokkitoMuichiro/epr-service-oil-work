import { AsyncLocalStorage } from 'node:async_hooks'

export interface Change {
  field: string
  before: string
  after: string
}
export const changes = new AsyncLocalStorage<Change[]>()
export const auditedSnapshots = new Set(['personnel', 'equipment', 'contracts', 'training', 'access'])
const safe = new Set(
  'id objectId brigadeId equipmentId workerId role status state condition category quantity plannedVolume volume actual expected amount currency delivery date plannedStart plannedEnd actualStart actualEnd startDate endDate from to deadline expiresAt expiresOn validUntil type fillStatus ownerType ownerUserId warehouseId ownerWarehouseId reviewer lead owner stage version maintenanceDate inspectionDate employment supervisors'.split(
    ' ',
  ),
)
function value(key: string, v: unknown) {
  if (v == null) return '—'
  if (safe.has(key) && typeof v !== 'object' && /^[\p{L}\d .:_+-]{1,90}$/u.test(String(v))) return String(v)
  return 'скрыто'
}
function identifiable(v: unknown): v is { id: string } {
  return !!v && typeof v === 'object' && 'id' in v && typeof v.id === 'string' && /^[\w-]{1,80}$/.test(v.id)
}
function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}
// Capture persisted domain data only. Free text, files, credentials and personal data are excluded.
export function recordChanges(area: string, previous: unknown, next: unknown) {
  const log = changes.getStore()
  if (!log) return
  function visit(field: string, key: string, a: unknown, b: unknown) {
    if (!log || Object.is(a, b) || log.length > 200) return
    if (log.length === 200) {
      log.push({ field: 'Достигнут лимит журнала', before: '…', after: '…' })
      return
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      const left: unknown[] = Array.isArray(a) ? a : []
      const right: unknown[] = Array.isArray(b) ? b : []
      if (left.every(identifiable) && right.every(identifiable)) {
        const old = new Map(left.map((x) => [x.id, x]))
        const current = new Map(right.map((x) => [x.id, x]))
        for (const id of new Set([...old.keys(), ...current.keys()]))
          visit(field + '[' + id + ']', key, old.get(id), current.get(id))
      } else {
        for (let i = 0; i < Math.max(left.length, right.length); i++) {
          visit(
            field + '[' + i + ']',
            area === 'access' || ['weekdays', 'programs', 'requiredQualificationIds'].includes(key) ? 'id' : key,
            left[i],
            right[i],
          )
        }
      }
      return
    }
    if (object(a) || object(b)) {
      const left = object(a) ? a : {}
      const right = object(b) ? b : {}
      for (const name of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (
          !/^[\w-]{1,80}$/.test(name) ||
          /secret|password|token|signature|answer|question|image|content|webhook|base64|^data$/i.test(name)
        )
          continue
        visit(field + '.' + name, name, left[name], right[name])
      }
      return
    }
    log.push({ field, before: value(key, a), after: value(key, b) })
  }
  visit(area, '', previous, next)
}
