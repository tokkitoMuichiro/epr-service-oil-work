import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createStorage, openDatabase } from '../../db.js'
import { createMockDisk } from '../../disk/mock.js'
import { HttpError } from '../../http.js'
import type { User } from '../../shared.js'
import { createLiveBitrixIm } from '../bitrix-im/index.js'
import { FAKE_WEBHOOK, createFakeBitrix } from '../../testing/fake-bitrix.js'
import { createEquipmentService } from './service.js'
import { TRANSFER_NOTIFY_DEBOUNCE_MS, createTransferNotifier } from './transfer-notify.js'

/** In-memory sliding timers for digest tests (avoids Node mock.timers gaps around clearTimeout). */
function createFakeClock() {
  let now = 0
  let seq = 0
  const timers = new Map<number, { fn: () => void; at: number }>()

  function setTimeoutFn(fn: () => void, ms?: number) {
    const id = ++seq
    timers.set(id, { fn, at: now + Math.max(0, Number(ms) || 0) })
    return id as unknown as ReturnType<typeof setTimeout>
  }

  function clearTimeoutFn(id: ReturnType<typeof setTimeout> | undefined) {
    if (id === undefined) return
    timers.delete(id as unknown as number)
  }

  function tick(ms: number) {
    now += ms
    const due = [...timers.entries()]
      .filter(([, timer]) => timer.at <= now)
      .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])
    for (const [id, timer] of due) {
      if (!timers.has(id)) continue
      timers.delete(id)
      timer.fn()
    }
  }

  return { setTimeoutFn, clearTimeoutFn, tick }
}

function user(patch: Partial<User> & Pick<User, 'id' | 'fullName' | 'role'>): User {
  return {
    login: patch.id,
    workerId: null,
    bitrixUserId: null,
    hasPassword: true,
    active: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...patch,
  }
}

const admin = user({ id: 'u-admin', fullName: 'Админ', role: 'admin', bitrixUserId: '101' })
const master = user({ id: 'u-master', fullName: 'Мастер', role: 'master', bitrixUserId: '102' })
const keeper = user({ id: 'u-keeper', fullName: 'Кладовщик', role: 'storekeeper', bitrixUserId: '103' })
const otherKeeper = user({ id: 'u-keeper-2', fullName: 'Кладовщик 2', role: 'storekeeper', bitrixUserId: '104' })

function setup(options?: {
  users?: User[]
  bitrixIm?: Parameters<typeof createEquipmentService>[1]['bitrixIm']
  transferNotify?: Parameters<typeof createEquipmentService>[1]['transferNotify']
}) {
  const storage = createStorage(openDatabase())
  const disk = createMockDisk(storage)
  const users = options?.users ?? [admin, master, keeper, otherKeeper]
  const service = createEquipmentService(storage, {
    disk,
    users: () => users,
    bitrixIm: options?.bitrixIm,
    transferNotify: options?.transferNotify,
  })
  return { service, users }
}

describe('equipment remarks', () => {
  it('creates, lists, updates and deletes remarks with permissions', () => {
    const { service } = setup()
    const item = service.create(master, {
      name: 'Насос',
      type: 'SERIAL',
      factoryNumber: 'N-1',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: master.id,
    })

    const first = service.createRemark(master, item.id, 'Нет упаковки')
    const second = service.createRemark(master, item.id, 'Заменили хомуты')
    const listed = service.listRemarks(admin, item.id)
    assert.deepEqual(
      listed.map((r) => r.text),
      ['Заменили хомуты', 'Нет упаковки'],
    )

    const updated = service.updateRemark(master, item.id, first.id, 'Нет заводской упаковки')
    assert.equal(updated.text, 'Нет заводской упаковки')

    assert.throws(
      () => service.updateRemark(keeper, item.id, first.id, 'Чужое'),
      (error: unknown) => error instanceof HttpError && error.status === 403,
    )

    service.removeRemark(admin, item.id, second.id)
    assert.equal(service.listRemarks(master, item.id).length, 1)

    const history = service.history(master, item.id)
    assert.ok(history.some((h) => h.action === 'REMARK_ADDED'))
    assert.ok(history.some((h) => h.action === 'REMARK_UPDATED'))
    assert.ok(history.some((h) => h.action === 'REMARK_REMOVED'))
  })

  it('cascades remarks when the item is deleted', async () => {
    const { service } = setup()
    const item = service.create(admin, {
      name: 'Дрель',
      type: 'SERIAL',
      factoryNumber: 'D-1',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: admin.id,
    })
    service.createRemark(admin, item.id, 'Временно')
    await service.remove(admin, item.id)
    assert.throws(
      () => service.listRemarks(admin, item.id),
      (error: unknown) => error instanceof HttpError && error.status === 404,
    )
  })
})

describe('equipment repair warehouse', () => {
  it('enters repair as IN_REPAIR with repairArrivedAt and leaves only from REPAIRED', () => {
    const { service } = setup()
    const north = service.createWarehouse(keeper, { name: 'База Тест', keeperIds: [keeper.id] })
    service.updateWarehouse(admin, 'wh-repair', { name: 'Ремонт', keeperIds: [keeper.id] })

    const item = service.create(master, {
      name: 'Компрессор',
      type: 'SERIAL',
      factoryNumber: 'K-1',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: master.id,
    })

    const moved = service.updateCondition(master, item.id, 'IN_REPAIR', 'Не запускается')
    assert.equal(moved.condition, 'IN_REPAIR')
    assert.equal(moved.ownerWarehouseId, 'wh-repair')
    assert.ok(moved.repairArrivedAt)

    assert.throws(
      () =>
        service.createTransfer(keeper, {
          equipmentId: item.id,
          quantity: 1,
          toOwnerType: 'USER',
          toUserId: master.id,
        }),
      (error: unknown) =>
        error instanceof HttpError && error.status === 403 && /Отремонтировано/.test(error.message),
    )

    const repaired = service.updateCondition(keeper, item.id, 'REPAIRED')
    assert.equal(repaired.condition, 'REPAIRED')
    assert.equal(repaired.repairArrivedAt, moved.repairArrivedAt)
    assert.equal(repaired.conditionNote, 'Не запускается')

    const back = service.updateCondition(keeper, item.id, 'IN_REPAIR')
    assert.equal(back.condition, 'IN_REPAIR')
    assert.equal(back.repairArrivedAt, moved.repairArrivedAt)

    service.updateCondition(keeper, item.id, 'REPAIRED')
    const transfer = service.createTransfer(keeper, {
      equipmentId: item.id,
      quantity: 1,
      toOwnerType: 'WAREHOUSE',
      toWarehouseId: north.id,
    })
    assert.equal(transfer.status, 'PENDING')
    const pending = service.state(keeper).items.find((i) => i.id === item.id)
    assert.equal(pending?.condition, 'REPAIRED')

    const accepted = service.accept(keeper, item.id)
    assert.equal(accepted.condition, 'OK')
    assert.equal(accepted.conditionNote, null)
    assert.equal(accepted.repairArrivedAt, null)
    assert.equal(accepted.ownerWarehouseId, north.id)
  })

  it('rejects REPAIRED outside the repair warehouse', () => {
    const { service } = setup()
    const item = service.create(admin, {
      name: 'Насос',
      type: 'SERIAL',
      factoryNumber: 'N-9',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: admin.id,
    })
    assert.throws(
      () => service.updateCondition(admin, item.id, 'REPAIRED'),
      (error: unknown) => error instanceof HttpError && error.status === 400,
    )
  })
})

describe('transfer Bitrix digest', () => {
  it('debounces PENDING digests and recounts only remaining pending', async () => {
    const clock = createFakeClock()
    const notifies: { toBitrixUserId: string; message: string }[] = []
    const { service } = setup({
      bitrixIm: {
        async notify(input) {
          notifies.push(input)
        },
      },
      transferNotify: {
        debounceMs: TRANSFER_NOTIFY_DEBOUNCE_MS,
        setTimeoutFn: clock.setTimeoutFn as typeof setTimeout,
        clearTimeoutFn: clock.clearTimeoutFn as typeof clearTimeout,
      },
    })

    const a = service.create(admin, {
      name: 'Насос Альфа',
      type: 'SERIAL',
      factoryNumber: 'A-1',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: admin.id,
    })
    const b = service.create(admin, {
      name: 'Насос Бета',
      type: 'SERIAL',
      factoryNumber: 'B-1',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: admin.id,
    })
    service.createTransfer(admin, {
      equipmentId: a.id,
      quantity: 1,
      toOwnerType: 'USER',
      toUserId: master.id,
    })
    service.createTransfer(admin, {
      equipmentId: b.id,
      quantity: 1,
      toOwnerType: 'USER',
      toUserId: master.id,
    })
    service.accept(master, a.id)

    clock.tick(TRANSFER_NOTIFY_DEBOUNCE_MS)
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(notifies.length, 1)
    assert.equal(notifies[0]?.toBitrixUserId, '102')
    assert.match(notifies[0]?.message ?? '', /1 позиция/)
    assert.doesNotMatch(notifies[0]?.message ?? '', /Альфа|Бета/)
    service.disposeTransferNotify()
  })

  it('sends a separate repair digest with the name when N=1', async () => {
    const clock = createFakeClock()
    const notifies: { toBitrixUserId: string; message: string }[] = []
    const { service } = setup({
      users: [admin, master, { ...keeper, bitrixUserId: '103' }],
      bitrixIm: {
        async notify(input) {
          notifies.push(input)
        },
      },
      transferNotify: {
        debounceMs: TRANSFER_NOTIFY_DEBOUNCE_MS,
        setTimeoutFn: clock.setTimeoutFn as typeof setTimeout,
        clearTimeoutFn: clock.clearTimeoutFn as typeof clearTimeout,
      },
    })
    service.updateWarehouse(admin, 'wh-repair', { name: 'Ремонт', keeperIds: [keeper.id] })
    const item = service.create(master, {
      name: 'Генератор',
      type: 'SERIAL',
      factoryNumber: 'G-77',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: master.id,
    })
    service.createTransfer(master, {
      equipmentId: item.id,
      quantity: 1,
      toOwnerType: 'WAREHOUSE',
      toWarehouseId: 'wh-repair',
    })

    clock.tick(TRANSFER_NOTIFY_DEBOUNCE_MS)
    await Promise.resolve()
    await Promise.resolve()

    assert.equal(notifies.length, 1)
    assert.equal(notifies[0]?.toBitrixUserId, '103')
    assert.match(notifies[0]?.message ?? '', /Генератор/)
    assert.match(notifies[0]?.message ?? '', /G-77/)
    assert.doesNotMatch(notifies[0]?.message ?? '', /ожидают принятия/)
    service.disposeTransferNotify()
  })

  it('keeps transfer successful when live im.notify fails', async () => {
    const fake = createFakeBitrix()
    const failingFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      if (url.includes('im.notify')) return Response.json({ error: 'insufficient_scope' }, { status: 403 })
      return fake.fetchImpl(input, init)
    }
    const im = createLiveBitrixIm({ webhookUrl: FAKE_WEBHOOK, fetchImpl: failingFetch })
    const { service } = setup({
      bitrixIm: im,
      transferNotify: { debounceMs: 1 },
    })
    const item = service.create(admin, {
      name: 'Насос',
      type: 'SERIAL',
      factoryNumber: 'N-2',
      quantity: 1,
      condition: 'OK',
      ownerType: 'USER',
      ownerUserId: admin.id,
    })
    const transfer = service.createTransfer(admin, {
      equipmentId: item.id,
      quantity: 1,
      toOwnerType: 'USER',
      toUserId: master.id,
    })
    assert.equal(transfer.status, 'PENDING')
    service.disposeTransferNotify()
  })
})

describe('createTransferNotifier unit', () => {
  it('slides the debounce window', async () => {
    const clock = createFakeClock()
    const sent: string[] = []
    const notifier = createTransferNotifier({
      im: {
        async notify(input) {
          sent.push(input.message)
        },
      },
      debounceMs: 45_000,
      setTimeoutFn: clock.setTimeoutFn as typeof setTimeout,
      clearTimeoutFn: clock.clearTimeoutFn as typeof clearTimeout,
      userRecipient: (id) =>
        id === 'u-master' ? { userId: 'u-master', bitrixUserId: '102', fullName: 'Мастер' } : null,
      warehouseRecipients: () => [],
      pendingEquipmentIds: (ids) => ids.map((id) => `eq-${id}`),
      repairDigestItems: () => [],
    })

    notifier.enqueue({
      kind: 'PENDING',
      actorUserId: 'u-admin',
      actorName: 'Админ',
      toOwnerType: 'USER',
      toUserId: 'u-master',
      toWarehouseId: null,
      toLabel: 'Мастер',
      transferId: 'tr-1',
      equipmentId: 'eq-1',
    })
    clock.tick(20_000)
    notifier.enqueue({
      kind: 'PENDING',
      actorUserId: 'u-admin',
      actorName: 'Админ',
      toOwnerType: 'USER',
      toUserId: 'u-master',
      toWarehouseId: null,
      toLabel: 'Мастер',
      transferId: 'tr-2',
      equipmentId: 'eq-2',
    })
    clock.tick(44_000)
    assert.equal(sent.length, 0)
    clock.tick(1_000)
    await Promise.resolve()
    assert.equal(sent.length, 1)
    assert.match(sent[0] ?? '', /2 позиции/)
    notifier.dispose()
  })
})

describe('notification setup check', () => {
  it('tells whether the webhook may send personal messages', async () => {
    const fake = createFakeBitrix()
    const im = createLiveBitrixIm({ webhookUrl: FAKE_WEBHOOK, fetchImpl: fake.fetchImpl })
    assert.deepEqual(await im.check(), { mode: 'live', canNotify: true, error: null })

    fake.scopes.splice(fake.scopes.indexOf('im'), 1)
    const denied = await im.check()
    assert.equal(denied.canNotify, false)
    assert.match(denied.error ?? '', /im/)
  })

  it('lists users and bases that notifications cannot reach', () => {
    const unlinked = user({ id: 'u-unlinked', fullName: 'Без Битрикс', role: 'storekeeper' })
    const { service } = setup({ users: [admin, keeper, unlinked] })
    const draft = { address: '', note: '' }
    service.createWarehouse(admin, { ...draft, name: 'Пустая', keeperIds: [] })
    service.createWarehouse(admin, { ...draft, name: 'Без связи', keeperIds: [unlinked.id] })
    service.createWarehouse(admin, { ...draft, name: 'Рабочая', keeperIds: [keeper.id] })

    const gaps = service.notifyGaps()
    assert.equal(gaps.usersWithoutBitrix, 1)
    assert.ok(gaps.warehousesWithoutKeepers.includes('Пустая'))
    assert.deepEqual(gaps.warehousesWithoutBitrix, ['Без связи'])
  })
})
