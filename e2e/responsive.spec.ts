import { expect, test } from '@playwright/test'

test('нижнее меню остаётся у края экрана после прокрутки и смены высоты', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.goto('/')
  const nav = page.getByRole('navigation', { name: 'Быстрые переходы' })
  await expect(nav.getByRole('link', { name: 'Отчёты' })).toBeVisible()

  for (const height of [844, 720, 480]) {
    await page.setViewportSize({ width: 320, height })
    await page.locator('.overview').evaluate((body) => { body.scrollTop = body.scrollHeight })
    await expect.poll(async () => {
      const box = await nav.boundingBox()
      return box && Math.round(box.y + box.height)
    }).toBe(height)
  }

  const contractsLink = nav.getByRole('link', { name: 'Контракты' })
  expect(await contractsLink.evaluate((link) => {
    const range = document.createRange()
    range.selectNodeContents(link)
    const text = range.getBoundingClientRect()
    return Math.ceil(text.width) <= Math.floor(link.getBoundingClientRect().width)
  })).toBe(true)
  await nav.getByRole('button', { name: 'Поиск' }).click()
  await expect(page.getByRole('textbox', { name: 'Поиск по ERP' })).toBeFocused()
  await page.keyboard.press('Escape')
  await nav.getByRole('link', { name: 'Отчёты' }).click()
  await expect(page).toHaveURL(/\/reports$/)
  await expect(nav.getByRole('link', { name: 'Отчёты' })).toHaveAttribute('aria-current', 'page')
  await page.setViewportSize({ width: 1024, height: 768 })
  await expect(nav).toHaveCount(0)
})

test('нижнее меню не перекрыто содержимым ни в одном разделе', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  for (const path of ['/', '/contracts', '/personnel', '/reports', '/training', '/equipment/all', '/equipment/mine', '/equipment/people', '/equipment/warehouses', '/equipment/history', '/settings']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    const isNavOnTop = await page.evaluate(() => Boolean(document.elementFromPoint(195, innerHeight - 10)?.closest('.mobile-links')))
    expect(isNavOnTop, path).toBe(true)
  }
})

test('кнопки действий в строках списков не обрезаются', async ({ page }) => {
  const query = new URLSearchParams({ title: 'Памятка', programIds: 'pr-fire', fileName: 'memo.pdf', mimeType: 'application/pdf' })
  const upload = await page.request.post('/api/training/materials/upload?' + query, {
    headers: { 'Content-Type': 'application/octet-stream' },
    data: Buffer.from('%PDF-memo'),
  })
  expect(upload.status(), await upload.text()).toBe(201)
  for (const width of [1440, 1024, 390]) {
    await page.setViewportSize({ width, height: 844 })
    for (const path of ['/training/materials', '/training/directions', '/training', '/equipment/warehouses', '/equipment/all', '/settings']) {
      await page.goto(path)
      const cells = page.locator('li .ui-rows__cell--actions, li .cell--actions')
      await cells.first().waitFor()
      const clipped = await cells.evaluateAll((list) => list.filter((cell) => {
        const box = cell.getBoundingClientRect()
        return [...cell.querySelectorAll('button')].some((button) => {
          const b = button.getBoundingClientRect()
          return b.width > 0 && (b.left < box.left - 1 || b.right > box.right + 1)
        })
      }).length)
      expect(clipped, path + ' ' + width).toBe(0)
    }
  }
})

test('фильтр оборудования работает в одной панели и восстанавливается при возврате', async ({ page }) => {
  await page.goto('/equipment/all?filter=repair')
  const filter = page.getByLabel('Фильтр оборудования', { exact: true })
  await expect(filter).toHaveValue('repair')
  await expect(page.getByLabel('Все состояния', { exact: true })).toHaveCount(0)
  await expect(page.locator('.condition-text').first()).toContainText('Требует ремонта')
  await filter.selectOption('')
  await expect(page).toHaveURL(/\/equipment\/all$/)
  await page.goBack()
  await expect(filter).toHaveValue('repair')
})

test('фильтры сотрудников показывают выбор из ссылки и сбрасываются вместе', async ({ page }) => {
  await page.goto('/personnel?filter=working')
  await page.getByRole('button', { name: 'Фильтры' }).click()
  const filters = page.getByRole('dialog', { name: 'Фильтры сотрудников' })
  await expect(filters.getByLabel('Занятость на объектах')).toHaveValue('working')
  await expect(filters.getByLabel('Статус в компании')).toHaveValue('active')
  await filters.getByLabel('Сроки документов').selectOption('expired')
  await expect(page).toHaveURL(/filter=expired/)
  await expect(page.locator('.legend__filter')).toHaveText('Просроченные документы')
  await filters.getByRole('button', { name: 'Сбросить фильтры' }).click()
  await expect(page).toHaveURL(/\/personnel$/)
  await expect(filters.getByLabel('Сроки документов')).toHaveValue('')
  await expect(filters.getByLabel('Занятость на объектах')).toHaveValue('')
})
