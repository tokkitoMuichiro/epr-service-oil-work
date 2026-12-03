import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { FAKE_WEBHOOK } from '../../testing/fake-bitrix.js'
import { createLiveBitrixIm } from './index.js'

describe('createLiveBitrixIm', () => {
  it('posts Bitrix REST fields USER_ID / MESSAGE / TYPE', async () => {
    let payload: Record<string, unknown> | null = null
    const fetchImpl: typeof fetch = async (_input, init) => {
      payload = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      return Response.json({ result: true })
    }
    const im = createLiveBitrixIm({ webhookUrl: FAKE_WEBHOOK, fetchImpl })
    await im.notify({ toBitrixUserId: '42', message: 'Вам передали оборудование: 1 позиция' })
    assert.deepEqual(payload, {
      USER_ID: 42,
      MESSAGE: 'Вам передали оборудование: 1 позиция',
      TYPE: 'SYSTEM',
    })
    assert.equal('to' in (payload ?? {}), false)
    assert.equal('message' in (payload ?? {}), false)
  })
})
