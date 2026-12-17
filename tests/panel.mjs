// Optional smoke test with local Chrome and playwright-core. No real conversations or settings.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { fixture } from './host.js'
const { chromium } = createRequire(import.meta.url)('playwright-core')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const worker = await fixture()
const errors = [],
  saved = []
const page = await browser.newPage({ viewport: { width: 340, height: 800 }, offline: true })
page.setDefaultTimeout(4500)
page.on('pageerror', (e) => errors.push(e.message))
await page.exposeFunction('requestWorker', async (k, v) => {
  if (k === 'git') return [{ status: '??', path: '<demo>.txt' }]
  const res = await worker.request(k, v)
  if (res?.cfg && k !== 'options') {
    res.cfg.showGit = true
    res.git = [
      {
        name: 'example',
        branch: 'topic',
        changed: 1,
        untracked: 1,
        staged: 0,
        unstaged: 0,
        conflicts: 0,
        added: 0,
        removed: 0,
        ahead: 0,
        behind: 0,
      },
    ]
  }
  return res
})
await page.exposeFunction('saveFile', (file) => {
  saved.push(file)
  return { status: 'saved' }
})
await page.addInitScript(() => {
  window.orca = { plugin: { request: window.requestWorker, on() {} }, files: { saveAs: window.saveFile } }
})
const click = (action, value) =>
  page
    .locator('[data-do="' + action + '"]' + (value ? '[data-value="' + value + '"]' : ''))
    .first()
    .click()
const see = (selector) => page.locator(selector).first().waitFor()
const fit = async (name) => {
  assert.ok(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth <= innerWidth &&
        (!document.querySelector('dialog').open ||
          document.querySelector('dialog').scrollWidth <= document.querySelector('dialog').clientWidth),
    ),
    name + ' overflow',
  )
  if (process.env.SCREEN_DIR) await page.screenshot({ path: process.env.SCREEN_DIR + '/' + name + '.png' })
  console.log('PASS', name)
}
try {
  await page.goto(new URL('../panel/index.html', import.meta.url).href)
  await see('.hero')
  await fit('live')
  await click('pick')
  await click('pin', 'codex:session2')
  await click('follow')
  await click('tab', 'stats')
  await see('#trend i')
  await fit('stats')
  await page.selectOption('#type', 'requests')
  await click('page', '1')
  await page.getByText('2 / 6').waitFor()
  for (const format of ['csv', 'json']) {
    await click('export', format)
    await click('save')
    await page.locator('dialog').waitFor({ state: 'hidden' })
    assert.ok(!saved.at(-1).data.includes('private'))
  }
  assert.equal(JSON.parse(saved[1].data).length, 110)
  assert.equal(saved[0].data.split('\r\n').length, 111)
  await page.selectOption('#range', 'custom')
  await page.fill('#search', 'absent-model')
  await see('#result .empty')
  await click('tab', 'cost')
  await see('#result .hero')
  await fit('cost')
  await click('prices')
  await click('edit', 'demo')
  await page.waitForFunction(
    () => document.activeElement.id === 'model' || document.getElementById('model').value === 'demo',
  )
  for (let i = 0; i < 4; i++) await page.fill('#rate' + i, String(i + 1))
  await click('rate')
  await page.getByText('价格已更新，历史费用已重算').waitFor()
  await click('close')
  await page.locator('#result .big').filter({ hasText: '¥' }).first().waitFor()
  await page.emulateMedia({ colorScheme: 'dark' })
  await click('tab', 'git')
  await fit('git')
  await click('files')
  await page.getByText('<demo>.txt').waitFor()
  await click('close')
  await click('settings')
  await see('#prefs')
  await fit('settings')
  await page.selectOption('#style', 'mini')
  await page.locator('#prefs summary').first().click()
  await click('down', 'speed')
  await page.locator('#prefs [type=submit]').click()
  await page.locator('dialog').waitFor({ state: 'hidden' })
  assert.equal((await worker.request('options')).cfg.layout[0], 'turn')
  assert.deepEqual(errors, [])
  console.log('PASS pin, filters, export, rates, files and layout')
} catch (e) {
  console.log(
    errors,
    await page
      .locator('body')
      .innerText()
      .then((s) => s.slice(-500)),
  )
  throw e
} finally {
  worker.close()
  await browser.close()
}
