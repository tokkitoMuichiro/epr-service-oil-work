import {
  canManageRemark as canManageRemarkAuthor,
  canTransferItem,
  canLeaveRepairWarehouse,
  isOnRepairWarehouse,
  isPendingAccept,
  isRepairStale as isRepairStaleShared,
  type EquipmentAuth,
  type EquipmentItem,
  type EquipmentRemark,
  type Transfer,
  type Warehouse,
} from './types'

/** Nice-to-have list marker on the «Ремонт» page. */
export const REPAIR_STALE_MARKER = '> 7 дн.'

/**
 * Rights allow transfer, but leave from «Ремонт» is blocked while IN_REPAIR.
 * Used to show a disabled «Передать» + tip (domain `canTransferItem` is false).
 */
export function showRepairTransferHint(
  auth: EquipmentAuth,
  item: EquipmentItem,
  transfers: Transfer[],
  warehouses: Warehouse[],
) {
  if (!isOnRepairWarehouse(item, warehouses)) return false
  if (canLeaveRepairWarehouse(item, warehouses)) return false
  if (!auth.can('transfer')) return false
  if (isPendingAccept(item, transfers)) return false
  return canTransferItem(auth, { ...item, condition: 'REPAIRED' }, transfers, warehouses)
}

/** Edit/delete remark: author or privileged, blocked while pending accept. */
export function canEditRemark(
  auth: EquipmentAuth,
  remark: EquipmentRemark,
  item: EquipmentItem,
  transfers: Transfer[],
) {
  if (isPendingAccept(item, transfers)) return false
  return canManageRemarkAuthor(auth, remark)
}

/** Row marker: IN_REPAIR on repair warehouse longer than threshold. */
export function isRepairStaleRow(
  item: EquipmentItem,
  transfers: Transfer[],
  warehouses: Warehouse[],
  nowMs = Date.now(),
) {
  if (!isOnRepairWarehouse(item, warehouses)) return false
  return isRepairStaleShared(item, transfers, nowMs)
}
