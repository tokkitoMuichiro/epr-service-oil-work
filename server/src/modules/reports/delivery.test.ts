import assert from 'node:assert/strict'
import { it } from 'node:test'
import type { DailyReport } from '../../shared.js'
import { createMockBitrixTasks } from '../bitrix-tasks/index.js'
import { createDelivery } from './delivery.js'
import type { ReportsRepository } from './repository.js'

it('recovers a lost acknowledgement after restart without posting twice', async () => {
  const tasks = createMockBitrixTasks()
  let current = {
    id: 'day',
    date: '2026-01-01',
    objectId: 'site',
    updatedAt: '2020-01-01T00:00:00Z',
    workItems: [],
    dronePeriods: [],
    delivery: 'pending',
    deliveryKey: 'unique',
    deliveryTask: '1',
  } as DailyReport
  const reports = {
    get: () => current,
    list: () => [current],
    delivery: (item: DailyReport, delivery: DailyReport['delivery']) => (current = { ...item, delivery }),
  } as unknown as ReportsRepository
  const post = tasks.addComment
  let attempts = 0
  tasks.addComment = async (id, text) => {
    attempts++
    await post(id, text)
    throw Error('No response')
  }
  await createDelivery(reports, tasks).send(current)
  assert.equal(current.delivery, 'failed')
  await createDelivery(reports, tasks).flush()
  assert.equal(current.delivery, 'sent')
  assert.equal(attempts, 1)
})

it('looks for a delivery marker beyond the first page of comments', async () => {
  const { createLiveBitrixTasks } = await import('../bitrix-tasks/index.js')
  const tasks = createLiveBitrixTasks({
    webhookUrl: 'https://demo.bitrix24.ru/rest/1/test/',
    fetchImpl: async (_url, init) => {
      const { start } = JSON.parse(String(init?.body))
      return Response.json(
        start === 0
          ? { result: [{ POST_MESSAGE: 'First' }], next: 50 }
          : { result: [{ POST_MESSAGE: 'ERP-ID later' }] },
      )
    },
  })
  assert.equal(await tasks.hasComment?.('42', 'ERP-ID later'), true)
})
