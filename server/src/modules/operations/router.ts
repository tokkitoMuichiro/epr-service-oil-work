import { recordChanges } from '../../changes.js'
import { Router, type Request } from 'express'
import type { Database } from '../../db.js'
import { badRequest, conflict, forbidden, notFound, nowIso, param, requestUser, trimmed, uid } from '../../http.js'
import {
  assetDisplayName,
  authFor,
  canEditItem,
  canReadArea,
  canViewBlock,
  canViewAllList,
  canExport,
  identityLabel,
  ownsItem,
  isIncomingFor,
  isIsoDate,
  ownerLabel,
  qualificationLabel,
  todayIso,
  type CountSheet,
  type Expense,
  type SiteView,
  type WorkTask,
} from '../../shared.js'
import type { OverviewSources } from '../overview/router.js'
import type { UserRepository } from '../auth/repository.js'
import type { Plans } from './plans.js'

export function operationsRouter(s: OverviewSources, db: Database, users: UserRepository, plans: Plans) {
  const router = Router()
  db.exec(`CREATE TABLE IF NOT EXISTS operations (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, target TEXT NOT NULL, payload TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS operations_target ON operations(kind,target)`)
  function records<T>(kind: string, target?: string): T[] {
    const rows =
      target === undefined
        ? db.prepare('SELECT payload FROM operations WHERE kind=? ORDER BY rowid DESC').all(kind)
        : db.prepare('SELECT payload FROM operations WHERE kind=? AND target=? ORDER BY rowid DESC').all(kind, target)
    return rows.map((r) => JSON.parse(String(r.payload)))
  }
  function put(kind: string, target: string, item: { id: string }) {
    const old = db.prepare('SELECT payload FROM operations WHERE id=?').get(item.id)
    recordChanges(kind + '[' + item.id + ']', old && JSON.parse(String(old.payload)), item)
    db.prepare('INSERT OR REPLACE INTO operations VALUES(?,?,?,?)').run(item.id, kind, target, JSON.stringify(item))
  }
  function permissions(req: Request) {
    return s.access.permissionsOf(requestUser(req).role)
  }
  function equipment(req: Request) {
    if (!canViewBlock(permissions(req), 'equipment')) forbidden()
    const state = s.equipment.state(requestUser(req))
    const auth = authFor(state.persona, state.permissions)
    const all = canViewAllList(auth)
    const items = state.items.filter((i) => all || ownsItem(auth, i) || isIncomingFor(auth, i, state.transfers))
    return { ...state, items, auth, all }
  }
  const people = () =>
    users
      .list()
      .filter((u) => u.active)
      .map((u) => ({
        id: u.id,
        name: u.fullName,
        review: s.access.has(u.role, 'reports_edit') && s.access.has(u.role, 'reports_view'),
      }))
  router.get('/search', (req, res) => {
    const q = trimmed(req.query.q).toLowerCase().slice(0, 120)
    const page = Math.max(1, Math.trunc(Number(req.query.page) || 1))
    const hits: { label: string; to: string }[] = []
    let total = 0
    const perms = permissions(req)
    const add = (label: string, to: string) => {
      if (!label.toLowerCase().includes(q)) return
      if (total >= (page - 1) * 25 && hits.length < 25) hits.push({ label, to })
      total++
    }
    if (!q) return res.json({ items: [], total: 0 })
    if (canReadArea(perms, 'personnel'))
      for (const w of s.personnel.listWorkers(requestUser(req).role)) {
        add('Персонал · ' + w.fullName + ' · ' + w.position, '/personnel?worker=' + encodeURIComponent(w.id))
      }
    if (canViewBlock(perms, 'contracts'))
      for (const c of s.contracts.list())
        for (const o of c.objects) {
          add([c.name, o.location, o.name].join(' · '), '/contracts?object=' + encodeURIComponent(o.id))
        }
    if (canViewBlock(perms, 'equipment')) {
      const e = equipment(req)
      for (const i of e.items) {
        const path =
          (e.all ? '/equipment/all' : '/equipment/mine') +
          (i.category === 'CARD' ? '/cards' : i.category === 'VEHICLE' ? '/vehicles' : '')
        add(
          [i.name, identityLabel(i), ownerLabel(i, e.people, e.warehouses)].join(' · '),
          path + '?item=' + encodeURIComponent(i.id),
        )
      }
    }
    if (canReadArea(perms, 'reports')) {
      const names = new Map(s.contracts.reportObjects('', true).map((o) => [o.id, o.name]))
      const rows = db
        .prepare(
          "SELECT object_id,date,json_extract(payload,'$.authorName') AS author FROM daily_reports ORDER BY date DESC,object_id",
        )
        .iterate()
      for (const row of rows) {
        const id = String(row.object_id)
        if (names.has(id))
          add(
            ['Отчёт', names.get(id), row.date, row.author].join(' · '),
            '/reports?archive=1&object=' + encodeURIComponent(id) + '&date=' + row.date,
          )
      }
    }
    res.json({ items: hits, total })
  })
  router.get('/leads', (req, res) => {
    if (!canViewBlock(permissions(req), 'contracts')) forbidden()
    const names = new Map(people().map((p) => [p.id, p.name]))
    const rows = db.prepare("SELECT id, json_extract(payload,'$.lead') AS lead FROM site_plans").all()
    res.json(Object.fromEntries(rows.map((r) => [String(r.id), names.get(String(r.lead)) ?? 'Не назначен'])))
  })
  function site(req: Request) {
    const perms = permissions(req)
    if (!canReadArea(perms, 'contracts')) forbidden()
    const id = param(req, 'id')
    const found = s.contracts.findObject(id)
    if (!found) notFound('Объект не найден')
    const date = isIsoDate(req.query.date) ? req.query.date : (s.today?.() ?? todayIso())
    const plan = plans.get(id)
    const edit = requestUser(req).role === 'admin'
    const directory = people()
    const assets = canViewBlock(perms, 'equipment')
      ? equipment(req)
          .items.filter((i) => i.category !== 'CARD')
          .map((i) => ({
            id: i.id,
            name: assetDisplayName(i) + ' · ' + identityLabel(i),
            documents: i.documents.map((d) => d.fileName),
          }))
      : []
    const programs = canViewBlock(perms, 'training')
      ? s.training
          .listDirections()
          .flatMap((d) => d.programs)
          .filter((p) => !p.isArchived)
          .map((p) => ({ id: p.id, name: p.name }))
      : []
    const view: SiteView = {
      plan: {
        ...plan,
        links: plan.links.filter((l) => assets.some((a) => a.id === l.id)),
        programs: plan.programs.filter((p) => programs.some((a) => a.id === p)),
      },
      people: edit ? directory : [],
      programs: edit ? programs : programs.filter((p) => plan.programs.includes(p.id)),
      assets: edit ? assets : assets.filter((a) => plan.links.some((l) => l.id === a.id)),
      crew: canReadArea(perms, 'brigades')
        ? s.personnel.crew(id, date).map((c) => ({
            brigade: c.brigadeName,
            members: [...c.masters, ...c.foremen, ...c.members]
              .filter((w) => w.employment === 'active')
              .map((w) => w.fullName),
          }))
        : [],
      lead: directory.find((u) => u.id === plan.lead)?.name ?? 'Не назначен',
      reviewer: directory.find((u) => u.id === plan.reviewer)?.name ?? 'Администратор',
      dates: canReadArea(perms, 'reports') ? s.reports.dates(id) : [],
      today: s.today?.() ?? todayIso(),
      qualifications: (found.object.requiredQualificationIds ?? []).map(qualificationLabel),
    }
    return view
  }
  router.get('/sites/:id', (req, res) => res.json(site(req)))
  router.post('/sites/:id', (req, res) => {
    if (requestUser(req).role !== 'admin') forbidden()
    const view = site(req)
    plans.save(
      param(req, 'id'),
      req.body,
      view.people,
      view.assets.map((a) => a.id),
      view.programs.map((p) => p.id),
    )
    res.json(site(req))
  })
  router.get('/tasks', (req, res) => {
    const u = requestUser(req)
    const admin = u.role === 'admin'
    res.json({ items: records<WorkTask>('task', admin ? undefined : u.id), people: admin ? people() : [] })
  })
  router.post('/tasks', (req, res) => {
    const u = requestUser(req)
    const body = req.body ?? {}
    const title = trimmed(body.title).slice(0, 200)
    const owner = people().find((p) => p.id === (u.role === 'admin' ? body.owner : u.id))
    const objectId = trimmed(body.objectId)
    if (objectId && (!canViewBlock(permissions(req), 'contracts') || !s.contracts.findObject(objectId))) forbidden()
    if (!title || !owner || !isIsoDate(body.deadline)) badRequest('Укажите поручение, срок и исполнителя')
    const item: WorkTask = {
      id: uid('job'),
      title,
      objectId,
      owner: owner.id,
      ownerName: owner.name,
      deadline: body.deadline,
      events: [{ actor: u.fullName, at: nowIso(), state: 'Назначено', note: '' }],
    }
    put('task', owner.id, item)
    res.json({ item })
  })
  router.post('/tasks/:id', (req, res) => {
    const u = requestUser(req)
    const row = db.prepare("SELECT payload FROM operations WHERE id=? AND kind='task'").get(param(req, 'id'))
    const item: WorkTask | undefined = row && JSON.parse(String(row.payload))
    if (!item || (u.role !== 'admin' && item.owner !== u.id)) forbidden()
    const state = trimmed(req.body?.state)
    if (!['В работе', 'Готово', 'Возвращено'].includes(state)) badRequest('Проверьте статус')
    if (item.events.length !== req.body.version) conflict('Поручение изменилось. Обновите список.')
    if ((item.events.at(-1)?.state === 'Готово') !== (state === 'Возвращено'))
      conflict('Недопустимый переход поручения')
    item.events.push({ at: nowIso(), actor: u.fullName, state, note: trimmed(req.body.note).slice(0, 500) })
    put('task', item.owner, item)
    res.json({ item })
  })
  router.get('/counts', (req, res) => {
    const e = equipment(req)
    const allowed = new Set(e.items.map((i) => i.id))
    res.json({
      items: records<CountSheet>('count', canExport(e.auth) ? undefined : requestUser(req).id)
        .filter(
          (r) => r.rows.every((row) => allowed.has(row.id)) && (r.actorId === requestUser(req).id || canExport(e.auth)),
        )
        .slice(0, 50),
    })
  })
  router.post('/counts', (req, res) => {
    const e = equipment(req)
    const rows = req.body?.rows
    if (!Array.isArray(rows) || !rows.length || new Set(rows.map((r) => r?.id)).size !== rows.length)
      badRequest('Проверьте список сверки')
    const assets = new Map(e.items.map((i) => [i.id, i]))
    const item: CountSheet = {
      id: uid('count'),
      actorId: requestUser(req).id,
      at: nowIso(),
      actor: requestUser(req).fullName,
      rows: rows.map((row) => {
        const asset = assets.get(row?.id)
        if (!asset) forbidden()
        if (asset.quantity !== row.expected) conflict('Остаток изменился. Обновите список.')
        if (!Number.isSafeInteger(row.actual) || row.actual < 0) badRequest('Проверьте фактическое количество')
        return { id: asset.id, name: assetDisplayName(asset), actual: row.actual, expected: asset.quantity }
      }),
    }
    put('count', requestUser(req).id, item)
    res.json({ item })
  })
  function assetId(req: Request, write = false) {
    const e = equipment(req)
    const asset = e.items.find((i) => i.id === param(req, 'id'))
    if (!asset || (write && !canEditItem(e.auth, asset))) forbidden()
    return asset.id
  }
  router.get('/expenses/:id', (req, res) => res.json({ items: records<Expense>('cost', assetId(req)) }))
  router.post('/expenses/:id', (req, res) => {
    const id = assetId(req, true)
    const { amount, currency, note } = req.body ?? {}
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      amount > 1e10 ||
      Math.abs(amount * 100 - Math.round(amount * 100)) > 0.0001 ||
      !['RUB', 'KZT', 'USD', 'EUR', 'CNY'].includes(currency) ||
      !trimmed(note)
    )
      badRequest('Проверьте сумму, валюту и описание')
    const item: Expense = {
      id: uid('cost'),
      asset: id,
      at: nowIso(),
      actor: requestUser(req).fullName,
      amount,
      currency,
      note: trimmed(note).slice(0, 500),
    }
    put('cost', id, item)
    res.json({ item })
  })
  function transfer(req: Request, write = false) {
    const e = equipment(req)
    const t = e.transfers.find((t) => t.id === param(req, 'id'))
    const id = requestUser(req).id
    if (!t || (write && ![t.fromUserId, t.toUserId, t.actorUserId].includes(id) && !e.auth.can('edit_all'))) forbidden()
    return t.id
  }
  router.get('/photos/:id', (req, res) => res.json({ items: records('photo', transfer(req)) }))
  router.post('/photos/:id', (req, res) => {
    const id = transfer(req, true)
    const { image, stage } = req.body ?? {}
    if (
      typeof image !== 'string' ||
      !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/=]+$/.test(image) ||
      image.length > 850000 ||
      !['Выдача', 'Возврат'].includes(stage)
    )
      badRequest('Нужен снимок JPEG до 620 КБ')
    const item = { id: uid('photo'), stage, image, actor: requestUser(req).fullName, at: nowIso() }
    put('photo', id, item)
    res.json({ item })
  })
  return router
}
