import { test, expect } from '@playwright/test'

test.use({ serviceWorkers: 'allow' })

test('доверенное устройство открывает две смены без сети и синхронизирует их после перезапуска', async ({
  page,
  context,
}) => {
  await page.goto('/reports')
  await page.locator('.objects__item').first().waitFor()
  const objects = (await (await page.request.get('/api/reports/objects')).json()).items
  expect(objects.length).toBeGreaterThanOrEqual(2)
  await page.getByRole('button', { name: 'Включить офлайн-режим' }).click()
  await page.getByRole('button', { name: 'Включить', exact: true }).click()
  await expect(page.getByText(/Офлайн-режим включён на 7 дней/)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Выключить офлайн-режим' })).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await context.setOffline(true)
  await page.reload()
  await expect(page.getByText('Отчёты без сети')).toBeVisible()
  for (const site of objects.slice(0, 2)) {
    await page.getByRole('combobox', { name: 'Объект' }).selectOption(site.id)
    await page.locator('input[type=date]').first().fill('2020-08-18')
    await page.getByLabel('Составил').fill('Мастер')
    await page.getByLabel('Предполагаемое завершение работ').fill('2020-08-25')
    const next = page.getByRole('button', { name: 'Далее' })
    await next.click()
    for (const name of ['ИТР', 'Бригадиры', 'Рабочие', 'Этап работ']) await page.getByLabel(name).fill('1')
    await next.click()
    await page.getByLabel('Используемые технические средства').fill('Насос')
    await page.getByLabel(/Неучтённые объёмы|Выполненные объёмы/).fill('10 м³')
    await next.click()
    await page.getByLabel('Работы на следующий день').fill('Продолжить')
    await page.getByRole('button', { name: 'В очередь' }).click()
    await expect(page.locator('.report-form')).toHaveCount(0)
  }
  await page.close()
  const reopened = await context.newPage()
  await reopened.goto('/reports')
  await expect(reopened.getByText('Отчёты без сети')).toBeVisible()
  await context.setOffline(false)
  await expect(reopened.locator('.objects__item').first()).toBeVisible()
  for (const site of objects.slice(0, 2)) {
    await expect
      .poll(async () => (await reopened.request.get('/api/reports/' + site.id + '/2020-08-18')).status())
      .toBe(200)
  }
  await expect(reopened.getByText(/В очереди/)).toHaveCount(0)
})
