import { Router } from 'express'
import type { AuditLog } from '../../db.js'
import { badRequest, conflict, forbidden, requestRole, param, requestUser, trimmed } from '../../http.js'
import { createDelivery } from './delivery.js'
import { isIsoDate } from '../../shared.js'
import type { BitrixTasks } from '../bitrix-tasks/index.js'
import type { ContractsRepository } from '../contracts/repository.js'
import type { ReportsRepository } from './repository.js'

export interface ReportsBitrix {
  tasks: BitrixTasks
  background?: boolean
  audit?: AuditLog
  plans?: import('../operations/plans.js').Plans
}

export function reportsRouter(reports: ReportsRepository, contracts: ContractsRepository, bitrix?: ReportsBitrix) {
  const router = Router()
  const tasks = bitrix?.tasks
  const delivery = tasks && createDelivery(reports, tasks)
  if (delivery && bitrix?.background) {
    const sync = () => delivery.flush().catch(() => console.warn('Проверка отправки отчётов будет повторена'))
    setTimeout(sync, 5000).unref()
    setInterval(sync, 300000).unref()
  }

  router.get('/objects', (req, res) => {
    res.json({
      items: contracts
        .reportObjects(trimmed(req.query.q), req.query.archive === '1')
        .map((o) => ({ ...o, reviewer: bitrix?.plans?.get(o.id).reviewer })),
    })
  })

  router.get('/', (req, res) => {
    res.json({ items: reports.list(trimmed(req.query.objectId) || undefined) })
  })

  router.get('/:objectId/dates', (req, res) => {
    const objectId = param(req, 'objectId')
    res.json({ objectId, dates: reports.dates(objectId) })
  })

  router.get('/:objectId/:date', (req, res) => {
    const date = param(req, 'date')
    if (!isIsoDate(date)) badRequest('Дата должна быть в формате YYYY-MM-DD')
    res.json({ item: reports.get(param(req, 'objectId'), date) })
  })

  router.get('/:objectId/:date/history', (req, res) => {
    const item = reports.get(param(req, 'objectId'), param(req, 'date'))
    res.json({ items: reports.history(item.id) })
  })

  router.post('/:objectId/:date/state', (req, res) => {
    const { state, expectedVersion, note } = req.body ?? {}
    if (state !== 'review' && state !== 'approved' && state !== 'returned') badRequest('Неизвестное действие')
    const reviewer = bitrix?.plans?.get(param(req, 'objectId')).reviewer
    if (state !== 'review' && (reviewer ? requestUser(req).id !== reviewer : requestRole(req) !== 'admin'))
      forbidden('Решение принимает назначенный проверяющий')
    if (state === 'returned' && !trimmed(note)) badRequest('Укажите причину возврата')
    const report = reports.get(param(req, 'objectId'), param(req, 'date'))
    const item = reports.transition(report, trimmed(expectedVersion), requestUser(req).fullName, state, trimmed(note))
    res.json({ item })
  })

  router.post('/:objectId/:date/retry', async (req, res) => {
    const objectId = param(req, 'objectId')
    const item = reports.get(objectId, param(req, 'date'))
    if (!delivery || !item.deliveryKey || item.delivery !== 'failed' || req.body?.expectedVersion !== item.updatedAt) {
      conflict('Повторная отправка недоступна. Обновите архив.')
    }
    const updated = await delivery.send(item, true)
    if (updated.delivery !== 'sent') conflict('Отправка не подтверждена. Проверьте задачу Битрикс24.')
    res.json({ item: updated })
  })

  router.post('/', async (req, res) => {
    const body = req.body ?? {}
    if (body.submittedBy && body.submittedBy !== requestUser(req).id) forbidden('Смена принадлежит другому сотруднику')
    const objectId = trimmed(body.objectId)
    const found = contracts.findObject(objectId)
    if (!found) badRequest('Объект не найден')
    // A retried POST after a lost response should not publish the comment twice.
    if (
      typeof body.operationId === 'string' &&
      body.operationId &&
      isIsoDate(body.date) &&
      reports.dates(objectId).includes(body.date)
    ) {
      const current = reports.get(objectId, body.date)
      if (current.operationId === body.operationId) {
        res.json({ item: current, bitrixWarning: current.delivery === 'failed' ? 'Проверьте Битрикс24' : undefined })
        return
      }
    }
    if (!contracts.reportObjects().some((o) => o.id === objectId)) conflict('Объект недоступен для новых отчётов')
    const taskId = found.object.bitrixTaskId
    if (!taskId) conflict('По объекту нет привязанной задачи Битрикс — отчёт недоступен')
    if (tasks) {
      const active = await tasks.isActive(taskId)
      if (!active) conflict('Задача Битрикс не в статусе «В работе» — отчёт недоступен')
    }

    let item = reports.save(body, requestUser(req).fullName, Boolean(tasks))
    if (delivery) item = await delivery.send(item)
    const bitrixWarning = item.delivery === 'failed' ? 'Не удалось подтвердить доставку отчёта' : undefined
    if (bitrixWarning) {
      const user = requestUser(req)
      bitrix?.audit?.record({
        userId: user.id,
        userName: user.fullName,
        action: 'report_bitrix_comment_failed',
        details: JSON.stringify({ objectId, taskId, reportId: item.id }),
      })
    }
    res.json({ item, ...(bitrixWarning ? { bitrixWarning } : {}) })
  })

  return router
}
