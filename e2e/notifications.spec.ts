import { expect, test, type APIRequestContext, type Page } from '@playwright/test'
import type { EquipmentState } from '../shared/src/equipment'
import { NO_SESSION, signIn } from './support/session'
import { createUser } from './support/users'

const RECEIVER = { login: 'e2e-receiver', password: 'e2e-receiver-pass', fullName: 'Получателев Иван Петрович', role: 'storekeeper' as const }

async function equipmentState(request: APIRequestContext): Promise<EquipmentState> {
  return (await request.get('/api/equipment/state')).json()
}

/** The admin creates a position and hands it over to the receiver. */
async function transferToReceiver(request: APIRequestContext, name: string) {
  const state = await equipmentState(request)
  const receiver = state.people.find((p) => p.fullName === RECEIVER.fullName)
  const created = await request.post('/api/equipment', {
    data: { name, type: 'SERIAL', factoryNumber: name, quantity: 1, condition: 'OK', ownerType: 'USER', ownerUserId: state.persona.id },
  })
  expect(created.status(), await created.text()).toBe(201)
  const transfer = await request.post('/api/equipment/transfers', {
    data: { equipmentId: (await created.json()).item.id, quantity: 1, toOwnerType: 'USER', toUserId: receiver?.id },
  })
  expect(transfer.status(), await transfer.text()).toBe(201)
}

function toast(page: Page, text: string) {
  return page.locator('.toast').filter({ hasText: text })
}

test('получатель видит передачу при входе и в уже открытом приложении', async ({ page, browser }) => {
  await createUser(page.request, RECEIVER)
  await transferToReceiver(page.request, 'Насос для входа')

  const context = await browser.newContext({ storageState: NO_SESSION })
  const receiverPage = await context.newPage()
  await receiverPage.goto('/login')
  await signIn(receiverPage, RECEIVER.login, RECEIVER.password)
  await expect(toast(receiverPage, 'Насос для входа')).toBeVisible()

  await transferToReceiver(page.request, 'Насос в работе')
  await receiverPage.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(toast(receiverPage, 'Насос в работе')).toHaveCount(1)

  await receiverPage.setViewportSize({ width: 390, height: 844 })
  await receiverPage.reload()
  await expect(receiverPage.locator('.toast').first()).toBeVisible()
  await expect(receiverPage.locator('.toast')).toHaveCount(0)
  await context.close()
})

test('кладовщик базы «Ремонт» видит, что позиция в ремонте дольше 7 дней', async ({ page }) => {
  await page.route('**/api/equipment/state', async (route) => {
    const response = await route.fetch()
    const state = (await response.json()) as EquipmentState
    const repair = state.warehouses.find((w) => w.slug === 'repair')
    if (!repair) throw new Error('Нет базы «Ремонт»')
    repair.keeperIds = [state.persona.id]
    Object.assign(state.items[0], {
      ownerType: 'WAREHOUSE',
      ownerWarehouseId: repair.id,
      ownerUserId: null,
      condition: 'IN_REPAIR',
      repairArrivedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000).toISOString(),
    })
    await route.fulfill({ response, json: state })
  })
  await page.goto('/')
  await expect(toast(page, 'В ремонте дольше 7 дней')).toHaveCount(1)
})
