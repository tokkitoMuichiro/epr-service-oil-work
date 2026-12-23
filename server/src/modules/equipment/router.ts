import { Router } from 'express'
import { param, rawBody, requestDisposition, requestRole, requestUser, sendFile, trimmed, uploadedFile } from '../../http.js'
import { EQUIPMENT_DOCUMENT_MAX_BYTES, todayIso, type EquipmentCondition, type EquipmentNotifyCheck } from '../../shared.js'
import { XLSX_MIME } from '../../excel.js'
import { equipmentWorkbook } from './excel.js'
import type { AccessStore } from '../access/store.js'
import type { BitrixIm } from '../bitrix-im/index.js'
import type { EquipmentService } from './service.js'

const documentBody = rawBody(EQUIPMENT_DOCUMENT_MAX_BYTES)

export function equipmentRouter(service: EquipmentService, deps: { access: AccessStore; bitrixIm: BitrixIm }) {
  const router = Router()

  router.get('/state', (req, res) => {
    res.json(service.state(requestUser(req)))
  })

  router.get('/notifications/check', async (req, res) => {
    deps.access.requirePermission(requestRole(req), 'settings_manage')
    const item: EquipmentNotifyCheck = { ...(await deps.bitrixIm.check()), ...service.notifyGaps() }
    res.json({ item })
  })

  router.get('/export.xlsx', (req, res) => {
    const data = equipmentWorkbook(service.exportRows(requestUser(req)))
    sendFile(res, { data, mimeType: XLSX_MIME }, `Учёт оборудования ${todayIso()}.xlsx`)
  })

  router.post('/export/bitrix', (req, res) => {
    res.json({ item: service.exportToBitrix(requestUser(req), todayIso()) })
  })

  router.post('/', (req, res) => {
    res.status(201).json({ item: service.create(requestUser(req), req.body ?? {}) })
  })

  router.post('/transfers', (req, res) => {
    res.status(201).json({ item: service.createTransfer(requestUser(req), req.body ?? {}) })
  })

  router.post('/transfers/bulk', (req, res) => {
    res.json({ item: service.bulkTransfer(requestUser(req), req.body ?? {}) })
  })

  router.post('/warehouses', (req, res) => {
    res.status(201).json({ item: service.createWarehouse(requestUser(req), req.body ?? {}) })
  })

  router.patch('/warehouses/:id', (req, res) => {
    res.json({ item: service.updateWarehouse(requestUser(req), param(req, 'id'), req.body ?? {}) })
  })

  router.delete('/warehouses/:id', (req, res) => {
    service.removeWarehouse(requestUser(req), param(req, 'id'))
    res.status(204).end()
  })

  router.patch('/:id', (req, res) => {
    res.json({ item: service.update(requestUser(req), param(req, 'id'), req.body ?? {}) })
  })

  router.delete('/:id', async (req, res) => {
    await service.remove(requestUser(req), param(req, 'id'))
    res.status(204).end()
  })

  router.patch('/:id/condition', (req, res) => {
    const body = req.body ?? {}
    const condition = trimmed(body.condition) as EquipmentCondition
    res.json({ item: service.updateCondition(requestUser(req), param(req, 'id'), condition, body.note) })
  })

  router.post('/:id/accept', (req, res) => {
    res.json({ item: service.accept(requestUser(req), param(req, 'id')) })
  })

  router.post('/:id/cancel', (req, res) => {
    res.json({ item: service.cancel(requestUser(req), param(req, 'id')) })
  })

  router.post('/:id/fill/flag', (req, res) => {
    res.json({ item: service.flagFill(requestUser(req), param(req, 'id'), req.body?.comment) })
  })

  router.post('/:id/fill/confirm', (req, res) => {
    res.json({ item: service.confirmFill(requestUser(req), param(req, 'id')) })
  })

  router.get('/:id/history', (req, res) => {
    res.json({ items: service.history(requestUser(req), param(req, 'id')) })
  })

  router.get('/:id/remarks', (req, res) => {
    res.json({ items: service.listRemarks(requestUser(req), param(req, 'id')) })
  })

  router.post('/:id/remarks', (req, res) => {
    res.status(201).json({ item: service.createRemark(requestUser(req), param(req, 'id'), req.body?.text) })
  })

  router.patch('/:id/remarks/:remarkId', (req, res) => {
    res.json({
      item: service.updateRemark(requestUser(req), param(req, 'id'), param(req, 'remarkId'), req.body?.text),
    })
  })

  router.delete('/:id/remarks/:remarkId', (req, res) => {
    service.removeRemark(requestUser(req), param(req, 'id'), param(req, 'remarkId'))
    res.status(204).end()
  })

  router.post('/:id/documents', documentBody, async (req, res) => {
    const meta = { fileName: trimmed(req.query.fileName) }
    res.status(201).json({ item: await service.addDocument(requestUser(req), param(req, 'id'), meta, uploadedFile(req)) })
  })

  router.get('/:id/documents/:docId/file', async (req, res) => {
    const { doc, file } = await service.documentFile(requestUser(req), param(req, 'id'), param(req, 'docId'))
    sendFile(res, file, doc.fileName, { disposition: requestDisposition(req) })
  })

  router.delete('/:id/documents/:docId', async (req, res) => {
    res.json({ item: await service.removeDocument(requestUser(req), param(req, 'id'), param(req, 'docId')) })
  })

  return router
}
