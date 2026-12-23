import { addDaysIso, daysBetweenIso, isIsoDate } from './dates.js'
import type { ReportDay } from './reports.js'
import type { WorkItem } from './contracts.js'

export interface SitePlan {
  reviewer: string
  lead: string
  weekdays: number[]
  pauses: { from: string; to: string; reason: string }[]
  links: { id: string; from: string; to: string }[]
  programs: string[]
  supervisors: boolean
  version: number
}
export const defaultPlan = (): SitePlan => ({
  reviewer: '',
  lead: '',
  weekdays: [1, 2, 3, 4, 5, 6, 7],
  pauses: [],
  links: [],
  programs: [],
  supervisors: false,
  version: 0,
})
export function shiftReason(plan: SitePlan, date: string) {
  return (
    plan.pauses.find((p) => p.from <= date && p.to >= date)?.reason ||
    (plan.weekdays.includes(new Date(date).getUTCDay() || 7) ? '' : 'Выходной')
  )
}
export function shiftDays(from: string, to: string, plan: SitePlan, dates: string[], today: string) {
  const saved = new Set(dates)
  if (!isIsoDate(from) || !isIsoDate(to)) return []
  return Array.from({ length: Math.max(0, Math.min(3660, daysBetweenIso(from, to) + 1)) }, (_, i) => {
    const date = addDaysIso(from, i)
    const off = shiftReason(plan, date)
    return { date, off, state: saved.has(date) ? 'Сдан' : off ? 'Перерыв' : date < today ? 'Пропуск' : 'План' }
  })
}
export interface WorkTask {
  id: string
  title: string
  objectId: string
  owner: string
  ownerName: string
  deadline: string
  events: { at: string; actor: string; state: string; note: string }[]
}
export interface CountRow {
  id: string
  name: string
  expected: number
  actual: number
}
export interface CountSheet {
  actorId: string
  id: string
  actor: string
  at: string
  rows: CountRow[]
}
export interface Expense {
  id: string
  asset: string
  at: string
  actor: string
  amount: number
  currency: string
  note: string
}
export interface SiteView {
  plan: SitePlan
  people: { id: string; name: string; review: boolean }[]
  programs: { id: string; name: string }[]
  assets: { id: string; name: string; documents: string[] }[]
  crew: { brigade: string; members: string[] }[]
  lead: string
  reviewer: string
  dates: string[]
  today: string
  qualifications: string[]
}
export function performance(work: Pick<WorkItem, 'id' | 'plannedVolume'>, reports: ReportDay[]) {
  const days = [...reports].sort((a, b) => a.date.localeCompare(b.date))
  const values = days.map((d) => d.volumes[work.id] || 0)
  const mean = (a: number[]) => (a.length ? +(a.reduce((sum, v) => sum + v, 0) / a.length).toFixed(2) : null)
  let total = 0
  let completed = ''
  let prediction = ''
  days.forEach((day, i) => {
    total += values[i] ?? 0
    if (work.plannedVolume > 0 && total >= work.plannedVolume && !completed) completed = day.date
    const rate = mean(values.slice(Math.max(0, i - 6), i + 1))
    if (i >= 2 && rate && !completed && work.plannedVolume > total) {
      const shifts = Math.ceil((work.plannedVolume - total) / rate)
      if (shifts < 3650) prediction = addDaysIso(day.date, shifts)
    }
  })
  return {
    total: +total.toFixed(2),
    current: mean(values.slice(-7)),
    prior: mean(values.slice(-14, -7)),
    prediction,
    completed,
    error: prediction && completed ? daysBetweenIso(prediction, completed) : null,
  }
}
