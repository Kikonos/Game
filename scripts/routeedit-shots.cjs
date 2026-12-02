#!/usr/bin/env node
// v0.26 shots of the route edit sheet (light and dark, Mac / iPad / iPhone): as opened, with changes and a hint applied.
// usage: node scripts/routeedit-shots.cjs <url> <outDir> <save.json> [routeId]
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const [url, out, saveF, rid] = process.argv.slice(2);
fs.mkdirSync(out, { recursive: true });
const UA_IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const VIEWS = {
  mac: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  ipad: { viewport: { width: 1180, height: 788 }, screen: { width: 1180, height: 820 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_IPAD },
  iphone: { viewport: { width: 852, height: 393 }, screen: { width: 852, height: 393 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true, userAgent: UA_IPHONE },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const problems = [];

async function load(page, file, theme) {
  const text = fs.readFileSync(file, 'utf8');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => { localStorage.clear(); localStorage.setItem('contrail-acmi:save:auto', t); }, text);
  for (let i = 0; ; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__contrail && window.__contrail.screen === 'title', null, { timeout: 60000 });
      break;
    } catch (e) { if (i >= 2) throw e; }
  }
  await sleep(600);
  await page.evaluate(() => window.__contrail.closeModal());
  await sleep(200);
  await page.getByRole('button', { name: /Continue/ }).first().click();
  await page.waitForSelector('.shell', { timeout: 30000 });
  await page.evaluate((th) => {
    const s = window.__contrail;
    s.setSettings({ theme: th, autoPause: Object.fromEntries(Object.keys(s.settings.autoPause).map((k) => [k, false])), toasts: false, sound: false, music: false });
    s.modal = null; s.paused = true; s.toasts = []; s.emit();
  }, theme);
  await sleep(800);
}

async function shot(page, name, scroll) {
  await sleep(700);
  if (scroll) await page.evaluate(() => { const b = document.querySelector('.modal-body'); if (b) b.scrollTop = b.scrollHeight; });
  await sleep(200);
  const f = path.join(out, `${name}.png`);
  await page.screenshot({ path: f });
  const lint = await page.evaluate(() => {
    const o = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) o.push(`page overflows sideways (${document.documentElement.scrollWidth})`);
    const m = document.querySelector('.modal');
    if (m) { const r = m.getBoundingClientRect(); if (r.bottom > window.innerHeight + 1 || r.top < -1) o.push(`modal off screen ${Math.round(r.top)}..${Math.round(r.bottom)}`); if (r.right > window.innerWidth + 1) o.push('modal too wide'); }
    const body = document.querySelector('.modal-body');
    if (body && body.scrollWidth > body.clientWidth + 1) o.push(`modal body scrolls sideways (${body.scrollWidth} > ${body.clientWidth})`);
    for (const el of document.querySelectorAll('.modal *')) {
      if (el.children.length || el.classList.contains('help-q')) continue;
      if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow === 'visible' && el.clientWidth > 0 && !el.closest('.ellipsis')) o.push(`text wider than its box: ${(el.textContent || '').slice(0, 40)}`);
    }
    return o;
  });
  if (lint.length) problems.push(`${name}: ${lint.join('; ')}`);
  console.log('shot', name, lint.length ? lint.join('; ') : '');
}

(async () => {
  const browser = await chromium.launch();
  for (const [v, opt] of Object.entries(VIEWS)) {
    for (const theme of ['dark', 'light']) {
      const ctx = await browser.newContext({ ...opt, colorScheme: theme });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => problems.push(`${v}: page error ${e.message}`));
      await load(page, saveF, theme);
      const id = rid ?? await page.evaluate(() => Object.values(window.__contrail.game.network.routes).find((r) => r.status === 'operating' && !r.closing)?.id);
      if (theme === 'dark') {
        await page.evaluate((r) => window.__contrail.openModal({ kind: 'route', routeId: r }), id);
        await shot(page, `${v}-${theme}-0-route-page`);
      }
      await page.evaluate((r) => window.__contrail.openModal({ kind: 'routeEdit', routeId: r, back: { kind: 'route', routeId: r } }), id);
      await shot(page, `${v}-${theme}-1-sheet`);
      // Drop two days, fares high, an hour later.
      for (const d of ['Tu', 'We']) await page.locator('.re-days .nw-day', { hasText: d }).first().click();
      await page.locator('.re-row', { hasText: 'Fares' }).locator('.seg button', { hasText: 'High' }).first().click();
      await page.locator('.re-row', { hasText: 'Leaves' }).locator('button[aria-label="Increase"]').first().click();
      await shot(page, `${v}-${theme}-2-changes`);
      await sleep(900);
      await shot(page, `${v}-${theme}-3-changes-scrolled`, true);
      const hint = page.locator('.re-hint').first();
      if (await hint.count()) { await hint.click(); await shot(page, `${v}-${theme}-4-hint`); }
      if (theme === 'dark') {
        // Confirm: the sheet goes back to the route page and the route has the draft.
        const before = await page.evaluate((r) => JSON.stringify(window.__contrail.game.network.routes[r].series), id);
        await sleep(600);
        await page.locator('.modal-foot button', { hasText: 'Confirm changes' }).click();
        await shot(page, `${v}-${theme}-5-confirmed`);
        const after = await page.evaluate((r) => ({ s: JSON.stringify(window.__contrail.game.network.routes[r].series), kind: window.__contrail.modal?.kind, note: window.__contrail.game.messages.some((m) => /route changed/.test(m.title)) }), id);
        if (after.s === before || after.kind !== 'route' || !after.note) problems.push(`${v}: confirm did not apply (${after.kind}, note ${after.note})`);
        else console.log('confirm ok', v);
      }
      await ctx.close();
    }
  }
  await browser.close();
  if (problems.length) { console.log('PROBLEMS'); for (const p of problems) console.log(' ', p); }
})().catch((e) => { console.error(e); process.exit(1); });
