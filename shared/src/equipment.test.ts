import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  CONDITION_LABEL,
  REPAIR_WAREHOUSE_CONDITION_OPTIONS,
  ROLE_PERMISSIONS,
  authFor,
  canAcceptTransfer,
  canBrowse,
  canCancelPendingTransfer,
  canChangeCondition,
  canConfirmFill,
  canCreate,
  canCreateFor,
  canCreateRemark,
  canDeleteItem,
  canEditDocuments,
  canEditItem,
  canExport,
  canFlagFill,
  canLeaveRepairWarehouse,
  canManageRemark,
  canSeeFillComment,
  canStockWarehouse,
  canTransferItem,
  canViewAllList,
  conditionOptionsFor,
  conditionTone,
  identityLabel,
  isAllowedConditionFor,
  isOnOrIncomingToWarehouse,
  isRepairStale,
  isValidPlate,
  matchesEquipmentQuery,
  maintenanceDue,
  mergeEquipmentPatch,
  normalizeConditionNote,
  normalizeEquipmentFields,
  normalizePlate,
  normalizeRemarkText,
  ownerLabel,
  positionsLabel,
  repairOrigin,
  sortEquipment,
  sortEquipmentBy,
  validateEquipmentDraft,
  validateEquipmentPatch,
  withKeeperWarehouses,
  type EquipmentItem,
  type EquipmentPerson,
  type RolePermissions,
  type Transfer,
  type Warehouse,
} from './equipment.js'
import type { RoleId } from './roles.js'

const people: EquipmentPerson[] = [
  { id: 'u-admin', fullName: 'Админ', role: 'admin', warehouseIds: [] },
  { id: 'u-master', fullName: 'Мастер', role: 'master', warehouseIds: [] },
  { id: 'u-keeper', fullName: 'Кладовщик', role: 'storekeeper', warehouseIds: ['wh-north'] },
  { id: 'u-office', fullName: 'Офис', role: 'office', warehouseIds: [] },
]

function item(patch: Partial<EquipmentItem> = {}): EquipmentItem {
  return {
    id: 'eq-1',
    name: 'Насос',
    factoryNumber: 'N-1',
    quantity: 1,
    type: 'SERIAL',
    condition: 'OK',
    hasDocuments: false,
    documents: [],
    category: 'EQUIPMENT',
    ownerType: 'USER',
    ownerUserId: 'u-master',
    ownerWarehouseId: null,
    fillStatus: 'OK',
    repairArrivedAt: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

const pending: Transfer = {
  id: 'tr-1',
  equipmentId: 'eq-1',
  equipmentName: 'Насос',
  quantity: 1,
  status: 'PENDING',
  fromOwnerType: 'USER',
  fromUserId: 'u-master',
  fromLabel: 'Мастер',
  toOwnerType: 'WAREHOUSE',
  toWarehouseId: 'wh-north',
  toLabel: 'Север',
  actorUserId: 'u-master',
  actorName: 'Мастер',
  createdAt: '2026-01-02T00:00:00.000Z',
}

const PERSON_OF_ROLE: Partial<Record<RoleId, string>> = {
  admin: 'u-admin',
  master: 'u-master',
  storekeeper: 'u-keeper',
  office: 'u-office',
}

function authAs(role: RoleId, matrix: RolePermissions = ROLE_PERMISSIONS) {
  const person = people.find((p) => p.id === PERSON_OF_ROLE[role])
  assert.ok(person)
  return authFor(person, matrix[role])
}

const admin = authAs('admin')
const master = authAs('master')
const keeper = authAs('storekeeper')
const office = authAs('office')

describe('equipment permissions', () => {
  it('derives keeper bases from warehouses', () => {
    const warehouses: Warehouse[] = [
      { id: 'wh-1', name: 'Север', slug: 'n', isSystem: false, keeperIds: ['u-1'] },
      { id: 'wh-2', name: 'Юг', slug: 's', isSystem: false, keeperIds: [] },
    ]
    const [person] = withKeeperWarehouses([{ id: 'u-1', fullName: 'Кладовщик', role: 'storekeeper' }], warehouses)
    assert.deepEqual(person.warehouseIds, ['wh-1'])
  })

  it('lets everyone browse, but only view_all opens the full list', () => {
    assert.equal(canBrowse(master), true)
    assert.equal(canViewAllList(master), false)
    assert.equal(canViewAllList(office), true)
    assert.equal(canCreate(office), false)
    assert.equal(canTransferItem(office, item(), []), false)
  })

  it('blocks transfers and condition changes while a transfer is pending', () => {
    const inTransit = item({ pendingTransferId: 'tr-1' })
    assert.equal(canTransferItem(master, item(), []), true)
    assert.equal(canTransferItem(master, inTransit, [pending]), false)
    assert.equal(canChangeCondition(master, inTransit, [pending]), false)
    assert.equal(canDeleteItem(admin, inTransit, [pending]), false)
  })

  it('lets only the recipient accept and the sender cancel', () => {
    const inTransit = item({ pendingTransferId: 'tr-1' })
    assert.equal(canAcceptTransfer(keeper, inTransit, [pending]), true)
    assert.equal(canAcceptTransfer(master, inTransit, [pending]), false)
    assert.equal(canCancelPendingTransfer(master, inTransit, [pending]), true)
    assert.equal(canCancelPendingTransfer(office, inTransit, [pending]), false)
  })

  it('lists pending inbound transfers on the destination warehouse', () => {
    const inTransit = item({ pendingTransferId: 'tr-1' })
    assert.equal(isOnOrIncomingToWarehouse(inTransit, 'wh-north', [pending]), true)
    assert.equal(isOnOrIncomingToWarehouse(inTransit, 'wh-south', [pending]), false)
    assert.equal(isOnOrIncomingToWarehouse(item({ ownerType: 'WAREHOUSE', ownerWarehouseId: 'wh-north' }), 'wh-north', []), true)
  })

  it('restricts transfers from a base to its keeper', () => {
    const onBase = item({ ownerType: 'WAREHOUSE', ownerUserId: null, ownerWarehouseId: 'wh-north' })
    assert.equal(canTransferItem(keeper, onBase, []), true)
    assert.equal(canTransferItem(master, onBase, []), false)
    assert.equal(canTransferItem(keeper, { ...onBase, ownerWarehouseId: 'wh-repair' }, []), false)
  })

  it('handles fill review: blocks transfer, lets the owner fix the card', () => {
    const flagged = item({ fillStatus: 'NEEDS_FIX' })
    assert.equal(canTransferItem(admin, flagged, []), false)
    assert.equal(canEditItem(master, flagged), true)
    assert.equal(canEditItem(authAs('master', { ...ROLE_PERMISSIONS, master: [] }), item()), false)
    assert.equal(canFlagFill(admin, item(), []), true)
    assert.equal(canFlagFill(keeper, item(), []), false)
    assert.equal(canConfirmFill(admin, flagged), true)
    assert.equal(canConfirmFill(admin, item()), false)
    assert.equal(canSeeFillComment(master, flagged), true)
    assert.equal(canSeeFillComment(office, flagged), false)
  })

  it('has no conditions or documents for cards', () => {
    const card = item({ category: 'CARD', cardKind: 'FUEL', cardNumber: '7788' })
    assert.equal(canChangeCondition(admin, card, []), false)
    assert.equal(canEditDocuments(admin, card), false)
    assert.equal(canEditDocuments(master, item()), true)
  })

  it('limits assignment of new items to yourself or your base', () => {
    const own = { condition: 'OK' as const, ownerType: 'USER' as const, ownerUserId: 'u-master' }
    assert.equal(canCreateFor(master, own), true)
    assert.equal(canCreateFor(master, { ...own, ownerUserId: 'u-admin' }), false)
    assert.equal(canCreateFor(master, { ...own, ownerUserId: 'u-admin', condition: 'IN_REPAIR' }), true)
    assert.equal(canCreateFor(keeper, { ...own, ownerUserId: 'u-admin' }), true)
    assert.equal(canStockWarehouse(master, 'wh-north'), false)
    assert.equal(canStockWarehouse(keeper, 'wh-south'), true)
  })

  it('restricts Excel export to admin', () => {
    assert.equal(canExport(admin), true)
    assert.equal(canExport(keeper), false)
  })

  it('gives fill review to a role without making it privileged', () => {
    const reviewer = authAs('storekeeper', {
      ...ROLE_PERMISSIONS,
      storekeeper: [...ROLE_PERMISSIONS.storekeeper, 'review_fill'],
    })
    assert.equal(canFlagFill(reviewer, item(), []), true)
    assert.equal(canEditItem(reviewer, item()), false)
  })
})

describe('equipment draft validation', () => {
  const base = { name: 'Насос', condition: 'OK' as const, ownerType: 'USER' as const, ownerUserId: 'u-master' }

  it('requires a factory number for serial items', () => {
    assert.match(validateEquipmentDraft({ ...base, type: 'SERIAL', quantity: 1 }) ?? '', /заводской/)
    assert.equal(validateEquipmentDraft({ ...base, type: 'SERIAL', quantity: 1, factoryNumber: 'N-2' }), null)
  })

  it('requires a positive quantity for consumables', () => {
    assert.match(validateEquipmentDraft({ ...base, type: 'CONSUMABLE', quantity: 0 }) ?? '', /Количество/)
  })

  it('requires a note for broken states and skips the owner for repair', () => {
    const broken = { ...base, type: 'SERIAL' as const, quantity: 1, factoryNumber: 'N', condition: 'NEEDS_REPAIR' as const }
    assert.match(validateEquipmentDraft(broken) ?? '', /пояснение/)
    assert.equal(validateEquipmentDraft({ ...broken, conditionNote: 'Течёт сальник' }), null)
    assert.equal(
      validateEquipmentDraft({ ...broken, condition: 'IN_REPAIR', conditionNote: 'Подшипник', ownerUserId: '' }),
      null,
    )
    assert.deepEqual(normalizeConditionNote('OK', 'старое'), { note: null })
  })

  it('validates vehicles by plate format', () => {
    const vehicle = { ...base, category: 'VEHICLE' as const, name: 'ГАЗель', vehicleKind: 'TRUCK' as const }
    assert.match(validateEquipmentDraft({ ...vehicle, plateNumber: '123' }) ?? '', /госномер/)
    assert.equal(validateEquipmentDraft({ ...vehicle, plateNumber: 'а 123 вс 77' }), null)
    assert.equal(isValidPlate('АВ1234 199', 'TRAILER'), true)
    assert.equal(isValidPlate('А123ВС77', 'TRAILER'), false)
    assert.equal(normalizePlate('а 123-вс 77'), 'A123BC77')
    const fields = normalizeEquipmentFields({ ...vehicle, plateNumber: 'а 123 вс 77' })
    assert.equal(fields.plateNumber, 'A123BC77')
    assert.equal(fields.factoryNumber, 'A123BC77')
    assert.equal(fields.quantity, 1)
  })

  it('validates cards and builds default names', () => {
    const card = { ...base, category: 'CARD' as const, name: '', condition: undefined }
    assert.match(validateEquipmentDraft({ ...card, cardKind: 'BUSINESS', cardNumber: '12' }) ?? '', /4 цифры/)
    assert.match(validateEquipmentDraft({ ...card, cardKind: 'TRANSPONDER', cardNumber: 'T-1' }) ?? '', /транспондера/)
    assert.equal(validateEquipmentDraft({ ...card, cardKind: 'FUEL', cardNumber: '7001' }), null)
    const fields = normalizeEquipmentFields({ ...card, cardKind: 'BUSINESS', cardNumber: '**** 4455' })
    assert.equal(fields.cardNumber, '4455')
    assert.equal(fields.name, 'Бизнес-карта ****4455')
    assert.equal(identityLabel(item({ category: 'CARD', cardKind: 'BUSINESS', cardNumber: '4455' })), '****4455')
  })

  it('validates edits against the merged card', () => {
    const serial = item()
    assert.equal(validateEquipmentPatch(serial, { name: 'Насос НЦ' }), null)
    assert.match(validateEquipmentPatch(serial, { factoryNumber: ' ' }) ?? '', /заводской/)
    assert.equal(mergeEquipmentPatch(item({ category: 'VEHICLE' }), { type: 'CONSUMABLE' }).type, 'SERIAL')
  })
})

describe('equipment lists', () => {
  it('searches by name, number and plate in any script', () => {
    const vehicle = item({ category: 'VEHICLE', name: 'Камаз', plateNumber: 'A123BC77', vehicleKind: 'TRUCK' })
    assert.equal(matchesEquipmentQuery(vehicle, 'камаз'), true)
    assert.equal(matchesEquipmentQuery(vehicle, 'а123'), true)
    assert.equal(matchesEquipmentQuery(vehicle, 'грузовой'), true)
    assert.equal(matchesEquipmentQuery(vehicle, 'насос'), false)
  })

  it('labels owners without repeating the word «База»', () => {
    const warehouses: Warehouse[] = [
      { id: 'wh-north', name: 'База Север', slug: 'north', isSystem: false, keeperIds: [] },
      { id: 'wh-repair', name: 'Ремонт', slug: 'repair', isSystem: true, keeperIds: [] },
    ]
    const atWarehouse = (id: string) => item({ ownerType: 'WAREHOUSE', ownerUserId: null, ownerWarehouseId: id })
    assert.equal(ownerLabel(atWarehouse('wh-north'), people, warehouses), 'База Север')
    assert.equal(ownerLabel(atWarehouse('wh-repair'), people, warehouses), 'База: Ремонт')
    assert.equal(ownerLabel(atWarehouse('wh-gone'), people, warehouses), 'Производственная база')
    assert.equal(ownerLabel(item(), people, warehouses), 'Мастер')
  })

  it('puts flagged cards first', () => {
    const sorted = sortEquipment([
      item({ id: 'a', name: 'Анкер' }),
      item({ id: 'b', name: 'Болгарка', fillStatus: 'PENDING_REVIEW' }),
      item({ id: 'c', name: 'Вентилятор', fillStatus: 'NEEDS_FIX' }),
    ])
    assert.deepEqual(
      sorted.map((i) => i.id),
      ['c', 'b', 'a'],
    )
  })

  it('sorts equipment by a chosen column', () => {
    const sorted = sortEquipmentBy(
      [
        item({ id: 'a', name: 'Анкер', hasDocuments: false }),
        item({ id: 'b', name: 'Болгарка', hasDocuments: true, fillStatus: 'NEEDS_FIX' }),
      ],
      'documents',
      'desc',
      { owner: () => '', identity: (entry) => entry.factoryNumber ?? '' },
    )
    assert.deepEqual(
      sorted.map((entry) => entry.id),
      ['b', 'a'],
    )
    assert.equal(sorted[0]?.fillStatus, 'NEEDS_FIX')
  })

  it('finds who sent an item to repair', () => {
    const inRepair = item({ ownerType: 'WAREHOUSE', ownerUserId: null, ownerWarehouseId: 'wh-repair' })
    const toRepair: Transfer = {
      ...pending,
      id: 'tr-2',
      status: 'COMPLETED',
      toWarehouseId: 'wh-repair',
      toLabel: 'Ремонт',
      createdAt: '2026-01-05T00:00:00.000Z',
    }
    assert.deepEqual(repairOrigin(inRepair, [pending, toRepair]), {
      by: 'Мастер',
      from: 'Мастер',
      at: '2026-01-05T00:00:00.000Z',
    })
    assert.equal(repairOrigin(inRepair, [pending]), null)
  })

  it('pluralizes positions', () => {
    assert.equal(positionsLabel(1), '1 позиция')
    assert.equal(positionsLabel(3), '3 позиции')
    assert.equal(positionsLabel(12), '12 позиций')
    assert.equal(positionsLabel(21), '21 позиция')
  })
})

describe('equipment remarks and repair states', () => {
  const warehouses: Warehouse[] = [
    { id: 'wh-north', name: 'База Север', slug: 'north', isSystem: false, keeperIds: ['u-keeper'] },
    { id: 'wh-repair', name: 'Ремонт', slug: 'repair', isSystem: true, keeperIds: ['u-keeper'] },
  ]

  it('validates remark text length', () => {
    const empty = normalizeRemarkText('  ')
    assert.ok('error' in empty)
    assert.match(empty.error, /текст/i)
    const ok = normalizeRemarkText('ок')
    assert.ok('text' in ok)
    assert.equal(ok.text, 'ок')
    const long = normalizeRemarkText('x'.repeat(501))
    assert.ok('error' in long)
    assert.match(long.error, /500/)
  })

  it('allows remark create for editors and manage for author or privileged', () => {
    const owned = item({ ownerUserId: 'u-master' })
    assert.equal(canCreateRemark(master, owned, []), true)
    assert.equal(canCreateRemark(office, owned, []), false)
    assert.equal(canCreateRemark(master, item({ pendingTransferId: 'tr-1' }), [pending]), false)
    assert.equal(canManageRemark(master, { authorUserId: 'u-master' }), true)
    assert.equal(canManageRemark(master, { authorUserId: 'u-other' }), false)
    assert.equal(canManageRemark(admin, { authorUserId: 'u-other' }), true)
  })

  it('labels REPAIRED and exposes only repair conditions on the repair base', () => {
    assert.equal(CONDITION_LABEL.REPAIRED, 'Отремонтировано')
    assert.equal(conditionTone('REPAIRED'), 'ok')
    assert.deepEqual(
      normalizeConditionNote('REPAIRED', ''),
      { note: null },
    )
    const onRepair = item({
      ownerType: 'WAREHOUSE',
      ownerUserId: null,
      ownerWarehouseId: 'wh-repair',
      condition: 'IN_REPAIR',
      repairArrivedAt: '2026-01-01T00:00:00.000Z',
    })
    assert.deepEqual(
      conditionOptionsFor(onRepair, warehouses).map((o) => o.value),
      REPAIR_WAREHOUSE_CONDITION_OPTIONS.map((o) => o.value),
    )
    assert.equal(isAllowedConditionFor('REPAIRED', onRepair, warehouses), true)
    assert.equal(isAllowedConditionFor('OK', onRepair, warehouses), false)
    assert.equal(isAllowedConditionFor('REPAIRED', item(), warehouses), false)
    assert.match(validateEquipmentDraft({
      name: 'Насос',
      type: 'SERIAL',
      factoryNumber: 'N',
      quantity: 1,
      condition: 'REPAIRED',
      ownerType: 'USER',
      ownerUserId: 'u-master',
    }) ?? '', /Ремонт/)
  })

  it('blocks leaving the repair warehouse until REPAIRED', () => {
    const inRepair = item({
      ownerType: 'WAREHOUSE',
      ownerUserId: null,
      ownerWarehouseId: 'wh-repair',
      condition: 'IN_REPAIR',
      repairArrivedAt: '2026-01-01T00:00:00.000Z',
    })
    const repaired = { ...inRepair, condition: 'REPAIRED' as const }
    const repairKeeper = authFor(
      { id: 'u-keeper', fullName: 'Кладовщик', role: 'storekeeper', warehouseIds: ['wh-north', 'wh-repair'] },
      ROLE_PERMISSIONS.storekeeper,
    )
    assert.equal(canLeaveRepairWarehouse(inRepair, warehouses), false)
    assert.equal(canLeaveRepairWarehouse(repaired, warehouses), true)
    assert.equal(canTransferItem(repairKeeper, inRepair, [], warehouses), false)
    assert.equal(canTransferItem(repairKeeper, repaired, [], warehouses), true)
  })

  it('detects repair stale after 7 days of IN_REPAIR', () => {
    const arrived = '2026-01-01T00:00:00.000Z'
    const staleItem = item({
      ownerType: 'WAREHOUSE',
      ownerWarehouseId: 'wh-repair',
      condition: 'IN_REPAIR',
      repairArrivedAt: arrived,
    })
    const sixDays = Date.parse(arrived) + 6 * 24 * 60 * 60 * 1000
    const sevenDays = Date.parse(arrived) + 7 * 24 * 60 * 60 * 1000
    assert.equal(isRepairStale(staleItem, [], sixDays), false)
    assert.equal(isRepairStale(staleItem, [], sevenDays), true)
    assert.equal(isRepairStale({ ...staleItem, condition: 'REPAIRED' }, [], sevenDays), false)
  })
})

it('контролирует срок ближайшего ТО и поверки серийной позиции', () => {
  const asset = item({ serviceDue: '2026-10-20', calibrationDue: '2026-11-25' })
  assert.equal(maintenanceDue(asset, '2026-09-19'), null)
  assert.equal(maintenanceDue(asset, '2026-09-20'), 'soon')
  assert.equal(maintenanceDue(asset, '2026-10-21'), 'overdue')
  assert.equal(mergeEquipmentPatch(asset, { name: 'Тестер' }).serviceDue, asset.serviceDue)
  assert.equal(mergeEquipmentPatch(asset, { serviceDue: '' }).serviceDue, '')
})
