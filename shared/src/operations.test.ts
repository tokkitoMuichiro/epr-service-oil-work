import assert from 'node:assert/strict'
import { it } from 'node:test'
import { defaultPlan, performance, shiftDays } from './operations.js'

it('excludes pauses and weekends, keeps submitted shifts and never marks today missing', () => {
  const plan = {
    ...defaultPlan(),
    weekdays: [1, 2, 3, 4, 5],
    pauses: [{ from: '2026-09-28', to: '2026-09-28', reason: 'Простой' }],
  }
  const calendar = shiftDays('2026-09-25', '2026-09-29', plan, ['2026-09-26'], '2026-09-29')
  assert.deepEqual(
    calendar.map((day) => day.state),
    ['Пропуск', 'Сдан', 'Перерыв', 'Перерыв', 'План'],
  )
})

it('compares predicted completion with actual completion per work type', () => {
  const work = { id: 'a', plannedVolume: 10 }
  const days = [2, 2, 2, 4].map((a, i) => ({
    objectId: 'o',
    date: '2026-09-0' + (i + 1),
    workIds: ['a', 'b'],
    volumes: { a, b: 120 },
  }))
  assert.equal(performance(work, days.slice(0, 2)).prediction, '')
  assert.deepEqual(performance(work, days), {
    total: 10,
    current: 2.5,
    prior: null,
    prediction: '2026-09-05',
    completed: '2026-09-04',
    error: -1,
  })
})
