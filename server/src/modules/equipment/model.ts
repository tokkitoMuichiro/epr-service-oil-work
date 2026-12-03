import {
  REPAIR_WAREHOUSE_SLUG,
  assetDisplayName,
  type EquipmentDocument,
  type EquipmentHistoryEntry,
  type EquipmentItem,
  type EquipmentRemark,
  type Transfer,
  type Warehouse,
} from '../../shared.js'

export const EQUIPMENT_KEY = 'equipment'
/** Files uploaded before Bitrix Disk; read from SQLite while they last. */
export const EQUIPMENT_FILES_BUCKET = 'equipment'

/** Documents are stored inside {@link EquipmentItem}; the Disk id never leaves the server. */
export interface EquipmentDocumentRecord extends EquipmentDocument {
  diskFileId?: string
}

export function diskFileIdOf(doc: EquipmentDocument): string {
  return (doc as EquipmentDocumentRecord).diskFileId ?? ''
}

export function withoutDiskFileId(doc: EquipmentDocument): EquipmentDocument {
  const { diskFileId: _id, ...rest } = doc as EquipmentDocumentRecord
  return rest
}

/** `ERP/Оборудование/<номер> <название>`. */
export function equipmentFolderName(item: Pick<EquipmentItem, 'name' | 'category' | 'plateNumber' | 'factoryNumber'>): string {
  return [item.factoryNumber?.trim(), assetDisplayName(item)].filter(Boolean).join(' ')
}

export interface EquipmentData {
  warehouses: Warehouse[]
  items: EquipmentItem[]
  transfers: Transfer[]
  history: EquipmentHistoryEntry[]
  remarks: EquipmentRemark[]
}

export function repairWarehouse(): Warehouse {
  return {
    id: 'wh-repair',
    name: 'Ремонт',
    slug: REPAIR_WAREHOUSE_SLUG,
    isSystem: true,
    address: 'Системная база ремонта',
    keeperIds: [],
  }
}

export function emptyEquipment(): EquipmentData {
  return { warehouses: [repairWarehouse()], items: [], transfers: [], history: [], remarks: [] }
}

/** Normalize legacy snapshots: repairArrivedAt, remarks array, repair-warehouse conditions. */
export function migrateEquipmentData(data: EquipmentData): EquipmentData {
  if (!Array.isArray(data.remarks)) data.remarks = []
  const repair = data.warehouses.find((w) => w.slug === REPAIR_WAREHOUSE_SLUG)
  for (const item of data.items) {
    if (item.repairArrivedAt === undefined) item.repairArrivedAt = null
    if (!repair || item.ownerType !== 'WAREHOUSE' || item.ownerWarehouseId !== repair.id) {
      if (item.condition === 'REPAIRED') {
        item.condition = 'IN_REPAIR'
        if (!item.repairArrivedAt) item.repairArrivedAt = item.updatedAt
      }
      continue
    }
    if (item.condition !== 'IN_REPAIR' && item.condition !== 'REPAIRED') {
      item.condition = 'IN_REPAIR'
    }
    if (!item.repairArrivedAt) item.repairArrivedAt = item.updatedAt
  }
  return data
}
