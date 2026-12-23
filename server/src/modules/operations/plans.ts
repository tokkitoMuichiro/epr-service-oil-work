import { recordChanges } from '../../changes.js'
import { defaultPlan, isIsoDate, type SitePlan } from '../../shared.js'
import { badRequest, conflict, trimmed } from '../../http.js'
import type { Database } from '../../db.js'

export function createPlans(db: Database) {
  db.exec('CREATE TABLE IF NOT EXISTS site_plans (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
  function get(id: string): SitePlan {
    const row = db.prepare('SELECT payload FROM site_plans WHERE id=?').get(id)
    return row ? JSON.parse(String(row.payload)) : defaultPlan()
  }
  function save(
    id: string,
    input: SitePlan,
    people: { id: string; review: boolean }[],
    assets: string[],
    programs: string[],
  ) {
    const old = get(id)
    if (input?.version !== old.version) conflict('Настройки изменились. Откройте карточку повторно.')
    const lead = trimmed(input.lead)
    const reviewer = trimmed(input.reviewer)
    if (lead && !people.some((p) => p.id === lead)) badRequest('Ответственный недоступен')
    if (reviewer && !people.some((p) => p.id === reviewer && p.review))
      badRequest('Проверяющему требуется право правки отчётов')
    if (![input.weekdays, input.links, input.pauses, input.programs].every(Array.isArray))
      badRequest('Проверьте параметры графика')
    const weekdays = [...new Set(input.weekdays)]
    if (!weekdays.length || weekdays.some((n) => !Number.isInteger(n) || n < 1 || n > 7))
      badRequest('Укажите рабочие дни')
    if (input.programs.some((p) => !programs.includes(p))) badRequest('Программа недоступна')
    function period(row: { from: string; to: string }) {
      if (!isIsoDate(row?.from) || !isIsoDate(row?.to) || row.from > row.to) badRequest('Проверьте даты периода')
      return { from: row.from, to: row.to }
    }
    const pauses = input.pauses.map((p) => {
      const reason = trimmed(p?.reason)
      if (!reason) badRequest('Укажите причину простоя')
      return { ...period(p), reason: reason.slice(0, 150) }
    })
    const links = input.links.map((l) => {
      if (!assets.includes(l?.id)) badRequest('Имущество недоступно')
      return { ...period(l), id: l.id }
    })
    const other = db
      .prepare('SELECT payload FROM site_plans WHERE id<>?')
      .all(id)
      .flatMap((r) => (JSON.parse(String(r.payload)) as SitePlan).links)
    for (const [i, l] of links.entries()) {
      if ([...other, ...links.slice(0, i)].some((a) => a.id === l.id && a.from <= l.to && a.to >= l.from))
        conflict('Техника уже назначена на этот период')
    }
    const plan: SitePlan = {
      lead,
      reviewer,
      weekdays,
      pauses,
      links,
      programs: [...new Set(input.programs)],
      supervisors: input.supervisors === true,
      version: old.version + 1,
    }
    db.prepare('INSERT OR REPLACE INTO site_plans(id,payload) VALUES (?,?)').run(id, JSON.stringify(plan))
    recordChanges('plan[' + id + ']', old, plan)
    return plan
  }
  return { get, save }
}
export type Plans = ReturnType<typeof createPlans>
