import { expect, test } from '@playwright/test'

test('обзор показывает сводку и ведёт к объекту в контрактах', async ({ page }) => {
  await page.goto('/')
  await expect(page.getByRole('heading', { level: 1, name: 'Обзор' })).toBeAttached()
  await expect(page.getByRole('navigation', { name: 'Ключевые показатели' })).toContainText('Объектов в работе')

  await expect(page.getByRole('heading', { name: 'График на неделю' })).toBeVisible()
  const row = page.locator('.mini__row[href^="/contracts?object="]').first()
  await expect(row).toBeVisible()
  const name = (await row.locator('strong').textContent())?.trim() ?? ''
  expect(name).not.toBe('')

  await row.click()
  await expect(page).toHaveURL(/\/contracts$/)
  await expect(page.getByRole('heading', { level: 2, name })).toBeVisible()
})
