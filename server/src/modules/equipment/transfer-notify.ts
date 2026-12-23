import { positionsLabel, type OwnerType, type Warehouse } from '../../shared.js'
import type { BitrixIm } from '../bitrix-im/index.js'
import { log } from '../../log.js'

export const TRANSFER_NOTIFY_DEBOUNCE_MS = 45_000

export type DigestKind = 'PENDING' | 'REPAIR'

export interface DigestRecipient {
  userId: string
  bitrixUserId: string
  fullName: string
}

export interface PendingDigestEvent {
  kind: 'PENDING'
  actorUserId: string
  actorName: string
  toOwnerType: OwnerType
  toUserId: string | null
  toWarehouseId: string | null
  toLabel: string
  transferId: string
  equipmentId: string
}

export interface RepairDigestEvent {
  kind: 'REPAIR'
  actorUserId: string
  actorName: string
  repairWarehouseId: string
  repairWarehouseName: string
  transferId: string
  equipmentId: string
  equipmentName: string
  /** Short factory / plate / card number when present. */
  shortId: string | null
}

export type DigestEvent = PendingDigestEvent | RepairDigestEvent

export interface TransferNotifyDeps {
  im: Pick<BitrixIm, 'notify'>
  debounceMs?: number
  /** Test seam for timers. */
  setTimeoutFn?: typeof setTimeout
  clearTimeoutFn?: typeof clearTimeout
  /** Recipients for a user target (must be active + have bitrixUserId). */
  userRecipient: (userId: string) => DigestRecipient | null
  /** Keepers of a warehouse who have bitrixUserId. */
  warehouseRecipients: (warehouseId: string) => DigestRecipient[]
  /** Still-PENDING transfer ids → equipment ids (unique count). */
  pendingEquipmentIds: (transferIds: string[]) => string[]
  /** Items still on the repair warehouse among the given equipment ids. */
  repairDigestItems: (
    repairWarehouseId: string,
    equipmentIds: string[],
  ) => { equipmentId: string; name: string; shortId: string | null }[]
  publicUrl?: string | null
}

interface Bucket {
  key: string
  kind: DigestKind
  actorUserId: string
  actorName: string
  toOwnerType?: OwnerType
  toUserId?: string | null
  toWarehouseId?: string | null
  toLabel?: string
  repairWarehouseId?: string
  repairWarehouseName?: string
  transferIds: Set<string>
  /** equipmentId → display snapshot for repair digests */
  repairItems: Map<string, { name: string; shortId: string | null }>
  timer: ReturnType<typeof setTimeout> | null
}

function pendingKey(event: PendingDigestEvent) {
  const target = event.toOwnerType === 'USER' ? `u:${event.toUserId}` : `w:${event.toWarehouseId}`
  return `PENDING:${event.actorUserId}:${event.toOwnerType}:${target}`
}

function repairKey(event: RepairDigestEvent) {
  return `REPAIR:${event.actorUserId}:${event.repairWarehouseId}`
}

function hintSuffix(publicUrl?: string | null) {
  if (publicUrl) return ` ${publicUrl.replace(/\/+$/, '')}/equipment/mine`
  return ' Примите в ERP → Оборудование → Моё.'
}

function pendingMessage(params: {
  n: number
  actorName: string
  toOwnerType: OwnerType
  toLabel: string
  publicUrl?: string | null
}) {
  const nLabel = positionsLabel(params.n)
  if (params.toOwnerType === 'USER') {
    return `Вам передали оборудование: ${nLabel} ожидают принятия. От: ${params.actorName}.${hintSuffix(params.publicUrl)}`
  }
  return `На базу «${params.toLabel}» передали оборудование: ${nLabel} ожидают принятия. От: ${params.actorName}.${hintSuffix(params.publicUrl)}`
}

function repairMessage(params: {
  items: { name: string; shortId: string | null }[]
  actorName: string
  warehouseName: string
}) {
  const n = params.items.length
  if (n === 1) {
    const item = params.items[0]!
    const idPart = item.shortId ? ` (${item.shortId})` : ''
    return `На склад «${params.warehouseName}» поступило: ${item.name}${idPart}. От: ${params.actorName}.`
  }
  return `На склад «${params.warehouseName}» поступило: ${positionsLabel(n)}. От: ${params.actorName}.`
}

export function createTransferNotifier(deps: TransferNotifyDeps) {
  const debounceMs = deps.debounceMs ?? TRANSFER_NOTIFY_DEBOUNCE_MS
  const schedule = deps.setTimeoutFn ?? setTimeout
  const cancel = deps.clearTimeoutFn ?? clearTimeout
  const buckets = new Map<string, Bucket>()

  function clearTimer(bucket: Bucket) {
    if (bucket.timer) {
      cancel(bucket.timer)
      bucket.timer = null
    }
  }

  function recipientsFor(bucket: Bucket, excludeUserId: string): DigestRecipient[] {
    let list: DigestRecipient[] = []
    if (bucket.kind === 'PENDING') {
      if (bucket.toOwnerType === 'USER' && bucket.toUserId) {
        const one = deps.userRecipient(bucket.toUserId)
        list = one ? [one] : []
      } else if (bucket.toWarehouseId) {
        list = deps.warehouseRecipients(bucket.toWarehouseId)
      }
    } else if (bucket.repairWarehouseId) {
      list = deps.warehouseRecipients(bucket.repairWarehouseId)
    }
    return list.filter((r) => r.userId !== excludeUserId && r.bitrixUserId)
  }

  async function fire(bucket: Bucket) {
    buckets.delete(bucket.key)
    clearTimer(bucket)

    try {
      if (bucket.kind === 'PENDING') {
        const equipmentIds = deps.pendingEquipmentIds([...bucket.transferIds])
        const n = equipmentIds.length
        if (!n || !bucket.toOwnerType) return
        const message = pendingMessage({
          n,
          actorName: bucket.actorName,
          toOwnerType: bucket.toOwnerType,
          toLabel: bucket.toLabel ?? '',
          publicUrl: deps.publicUrl,
        })
        const recipients = recipientsFor(bucket, bucket.actorUserId)
        await Promise.all(recipients.map((r) => deps.im.notify({ toBitrixUserId: r.bitrixUserId, message })))
        return
      }

      if (!bucket.repairWarehouseId) return
      const stillThere = deps.repairDigestItems(bucket.repairWarehouseId, [...bucket.repairItems.keys()])
      if (!stillThere.length) return
      const message = repairMessage({
        items: stillThere,
        actorName: bucket.actorName,
        warehouseName: bucket.repairWarehouseName ?? 'Ремонт',
      })
      const recipients = recipientsFor(bucket, bucket.actorUserId)
      await Promise.all(recipients.map((r) => deps.im.notify({ toBitrixUserId: r.bitrixUserId, message })))
    } catch (error) {
      log.error('Дайджест передачи в Bitrix не отправлен', error)
    }
  }

  function arm(bucket: Bucket) {
    clearTimer(bucket)
    bucket.timer = schedule(() => {
      void fire(bucket)
    }, debounceMs)
  }

  function enqueue(event: DigestEvent) {
    if (event.kind === 'PENDING') {
      const key = pendingKey(event)
      let bucket = buckets.get(key)
      if (!bucket) {
        bucket = {
          key,
          kind: 'PENDING',
          actorUserId: event.actorUserId,
          actorName: event.actorName,
          toOwnerType: event.toOwnerType,
          toUserId: event.toUserId,
          toWarehouseId: event.toWarehouseId,
          toLabel: event.toLabel,
          transferIds: new Set(),
          repairItems: new Map(),
          timer: null,
        }
        buckets.set(key, bucket)
      }
      bucket.actorName = event.actorName
      bucket.toLabel = event.toLabel
      bucket.transferIds.add(event.transferId)
      arm(bucket)
      return
    }

    const key = repairKey(event)
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = {
        key,
        kind: 'REPAIR',
        actorUserId: event.actorUserId,
        actorName: event.actorName,
        repairWarehouseId: event.repairWarehouseId,
        repairWarehouseName: event.repairWarehouseName,
        transferIds: new Set(),
        repairItems: new Map(),
        timer: null,
      }
      buckets.set(key, bucket)
    }
    bucket.actorName = event.actorName
    bucket.repairWarehouseName = event.repairWarehouseName
    bucket.transferIds.add(event.transferId)
    bucket.repairItems.set(event.equipmentId, { name: event.equipmentName, shortId: event.shortId })
    arm(bucket)
  }

  function dispose() {
    for (const bucket of buckets.values()) clearTimer(bucket)
    buckets.clear()
  }

  /** Test helper: number of open buckets. */
  function pendingBucketCount() {
    return buckets.size
  }

  return { enqueue, dispose, pendingBucketCount, fireNow: async (key: string) => {
    const bucket = buckets.get(key)
    if (bucket) await fire(bucket)
  } }
}

export type TransferNotifier = ReturnType<typeof createTransferNotifier>

export function shortEquipmentId(item: {
  factoryNumber?: string | null
  plateNumber?: string | null
  cardNumber?: string | null
}): string | null {
  const value = item.factoryNumber || item.plateNumber || item.cardNumber
  const text = typeof value === 'string' ? value.trim() : ''
  return text || null
}

export function warehouseKeepersWithBitrix(
  warehouse: Warehouse | undefined,
  users: { id: string; fullName: string; active: boolean; bitrixUserId: string | null }[],
): DigestRecipient[] {
  if (!warehouse) return []
  const byId = new Map(users.map((u) => [u.id, u]))
  const result: DigestRecipient[] = []
  for (const keeperId of warehouse.keeperIds) {
    const user = byId.get(keeperId)
    if (!user || !user.active || !user.bitrixUserId) continue
    result.push({ userId: user.id, bitrixUserId: user.bitrixUserId, fullName: user.fullName })
  }
  return result
}
