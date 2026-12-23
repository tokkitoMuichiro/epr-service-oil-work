import { formatReportBitrixComment, type DailyReport } from '../../shared.js'
import type { BitrixTasks } from '../bitrix-tasks/index.js'
import type { ReportsRepository } from './repository.js'

export function createDelivery(reports: ReportsRepository, tasks: BitrixTasks) {
  const active = new Set<string>()
  async function send(item: DailyReport, retry = false) {
    if (active.has(item.id)) return item
    active.add(item.id)
    try {
      const current = reports.get(item.objectId, item.date)
      if (current.updatedAt !== item.updatedAt || current.delivery === 'sent') return current
      const key = current.deliveryKey
      const task = current.deliveryTask
      if (!key || !task) return current
      const marker = 'ERP-ID ' + key
      const pending = current.delivery === 'failed' ? reports.delivery(current, 'pending') : current
      try {
        if (retry) {
          if (!tasks.hasComment) throw Error('Нет доступа к комментариям')
          if (await tasks.hasComment(task, marker)) return reports.delivery(pending, 'sent')
          if (!(await tasks.isActive(task))) throw Error('Задача неактивна')
          const latest = reports.get(item.objectId, item.date)
          if (latest.updatedAt !== pending.updatedAt || latest.delivery !== 'pending') return latest
        }
        await tasks.addComment(task, formatReportBitrixComment(pending) + '\n\n' + marker)
      } catch {
        return reports.delivery(pending, 'failed')
      }
      return reports.delivery(pending, 'sent')
    } finally {
      active.delete(item.id)
    }
  }
  async function flush() {
    for (const item of reports.list()) {
      if (!item.deliveryKey || !['failed', 'pending'].includes(item.delivery ?? '')) continue
      if (Date.now() - Date.parse(item.updatedAt) < 120000) continue
      await send(item, true)
    }
  }
  return { send, flush }
}
