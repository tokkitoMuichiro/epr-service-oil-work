import { Router } from 'express'
import { requestUser } from '../../http.js'
import {
  addDaysIso,
  defaultPlan,
  shiftReason,
  canReadArea,
  canViewBlock,
  documentOverview,
  equipmentOverview,
  overviewObjects,
  overviewWindow,
  reportDaysOf,
  todayIso,
  type Overview,
} from '../../shared.js'
import type { AccessStore } from '../access/store.js'
import type { ContractsRepository } from '../contracts/repository.js'
import type { EquipmentService } from '../equipment/service.js'
import type { PersonnelRepository } from '../personnel/repository.js'
import type { ReportsRepository } from '../reports/repository.js'
import type { TrainingRepository } from '../training/repository.js'

export interface OverviewSources {
  plans?: import('../operations/plans.js').Plans
  access: AccessStore
  contracts: ContractsRepository
  reports: ReportsRepository
  equipment: EquipmentService
  personnel: PersonnelRepository
  training: TrainingRepository
  today?: () => string
}

export function overviewRouter(sources: OverviewSources) {
  const router = Router()

  router.get('/', (req, res) => {
    const user = requestUser(req)
    const permissions = sources.access.permissionsOf(user.role)
    const today = sources.today?.() ?? todayIso()
    const reports =
      canReadArea(permissions, 'reports') || canReadArea(permissions, 'contracts') ? sources.reports.list() : []
    const visibleReports = canViewBlock(permissions, 'reports')
    const catalog = new Map(visibleReports ? sources.contracts.reportObjects('', true).map((o) => [o.id, o]) : [])
    const equipment = canViewBlock(permissions, 'equipment') ? sources.equipment.state(user) : null
    const recent = [
      ...(visibleReports
        ? reports
            .filter((r) => catalog.has(r.objectId))
            .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
            .slice(0, 5)
            .map((r) => ({
              at: r.updatedAt,
              label: 'Отчёт · ' + catalog.get(r.objectId)?.name + ' · ' + r.date,
              to: '/reports?archive=1&object=' + encodeURIComponent(r.objectId) + '&date=' + r.date,
            }))
        : []),
      ...(equipment?.transfers
        .slice()
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .slice(0, 5)
        .map((t) => ({
          at: t.createdAt,
          label: 'Передача · ' + t.equipmentName + ' · ' + t.fromLabel + ' → ' + t.toLabel,
          to: '/equipment/history',
        })) ?? []),
    ]
      .sort((a, b) => b.at.localeCompare(a.at))
      .slice(0, 5)
    const overview: Overview = {
      recent,
      reportTasks:
        permissions.includes('reports_edit') && catalog.size
          ? reports.flatMap((r) => {
              const plan = sources.plans?.get(r.objectId)
              const responsible = !plan?.lead || plan.lead === user.id || user.role === 'admin'
              const action =
                responsible && r.delivery === 'failed'
                  ? 'Проверить отправку'
                  : responsible && r.state === 'returned'
                    ? 'Доработать'
                    : r.state === 'review' && (plan?.reviewer ? plan.reviewer === user.id : user.role === 'admin')
                      ? 'Рассмотреть'
                      : ''
              if (!action) return []
              const object = catalog.get(r.objectId)
              return object ? [{ action, name: object.name, objectId: r.objectId, date: r.date }] : []
            })
          : [],
      today,
      window: overviewWindow(today),
      objects: canReadArea(permissions, 'contracts')
        ? overviewObjects(sources.contracts.list(), reportDaysOf(reports), today).map((o) => ({
            ...o,
            reportExpectedYesterday: !shiftReason(
              sources.plans?.get(o.objectId) ?? defaultPlan(),
              addDaysIso(today, -1),
            ),
          }))
        : null,
      equipment: equipment ? equipmentOverview(equipment) : null,
      documents: canReadArea(permissions, 'personnel')
        ? documentOverview(sources.personnel.listWorkers(user.role), today)
        : null,
      training: canViewBlock(permissions, 'training') ? sources.training.summary().counters : null,
      trainingAlerts: canViewBlock(permissions, 'training') ? sources.training.summary().alerts : null,
    }
    res.json({ item: overview })
  })

  return router
}
