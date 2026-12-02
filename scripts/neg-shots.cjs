#!/usr/bin/env node
// v0.26 shots: the negotiation sheet (round one), the client's answer pop-up, and a later round, on Mac, iPad, iPhone.
// usage: node scripts/neg-shots.cjs <url> <outDir> <save.json> [views=mac,ipad,iphone]
const fs = require('fs');
const path = require('path');
const { chromium } = require(process.env.PW || 'playwright');

const [url, out, saveF, viewsArg] = process.argv.slice(2);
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

async function load(page) {
  const text = fs.readFileSync(saveF, 'utf8');
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.evaluate((t) => { localStorage.clear(); localStorage.setItem('contrail-acmi:save:auto', t); }, text);
  for (let i = 0; ; i++) {
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => window.__contrail && window.__contrail.screen === 'title', null, { timeout: 90000 });
      break;
    } catch (e) { if (i >= 2) throw e; }
  }
  await sleep(600);
  await page.evaluate(() => window.__contrail.closeModal());
  await sleep(200);
  await page.getByRole('button', { name: /Continue/ }).first().click();
  await page.waitForSelector('.shell', { timeout: 60000 });
  await page.evaluate(() => {
    const s = window.__contrail;
    s.setSettings({ autoPause: Object.fromEntries(Object.keys(s.settings.autoPause).map((k) => [k, false])), toasts: false, sound: false, music: false, globe: false, globeSpin: false });
    s.modal = null; s.paused = true; s.toasts = []; s.emit();
  });
  await sleep(800);
}

async function shot(page, name) {
  if (!page.__touch) await page.mouse.move(2, 2).catch(() => {});
  await sleep(450);
  await page.screenshot({ path: path.join(out, `${name}.png`) });
  const lint = await page.evaluate(() => {
    const o = [];
    if (document.documentElement.scrollWidth > window.innerWidth + 1) o.push(`page overflows sideways (${document.documentElement.scrollWidth})`);
    const m = document.querySelector('.modal');
    if (m) { const r = m.getBoundingClientRect(); if (r.bottom > window.innerHeight + 1 || r.top < -1) o.push(`modal off screen ${Math.round(r.top)}..${Math.round(r.bottom)}`); if (r.right > window.innerWidth + 1) o.push('modal too wide'); }
    for (const el of document.querySelectorAll('.neg-sheet *, .sc-offer-foot *, .v91-counter *')) {
      if (el.children.length || el.classList.contains('help-q')) continue;
      const st = getComputedStyle(el);
      if (el.scrollWidth > el.clientWidth + 2 && st.overflow === 'visible' && el.clientWidth > 0 && st.display !== 'inline') o.push(`text wider than its box: ${(el.textContent || '').slice(0, 40)}`);
    }
    return [...new Set(o)].slice(0, 8);
  });
  if (lint.length) problems.push(`${name}: ${lint.join('; ')}`);
  console.log('shot', name, lint.length ? lint.join('; ') : '');
}

/** Opens the first open offer whose Negotiate button is live. */
async function openNegotiable(page) {
  const ids = await page.evaluate(() => Object.values(window.__contrail.game.offers).filter((o) => o.status === 'open' && !o.counter && o.product.kind !== 'dry').sort((a, b) => (a.product.kind === 'wet' ? 0 : 1) - (b.product.kind === 'wet' ? 0 : 1) || b.estValue - a.estValue).map((o) => o.id));
  for (const id of ids) {
    await page.evaluate((i) => window.__contrail.openModal({ kind: 'offer', offerId: i }), id);
    await sleep(700);
    const b = page.locator('.sc-offer-foot button', { hasText: 'Negotiate' });
    if (await b.count() && await b.first().isEnabled()) return id;
  }
  return null;
}

(async () => {
  const browser = await chromium.launch();
  for (const v of (viewsArg || 'mac,ipad,iphone').split(',')) {
    const ctx = await browser.newContext(VIEWS[v]);
    const page = await ctx.newPage();
    page.__touch = !!VIEWS[v].hasTouch;
    page.on('pageerror', (e) => problems.push(`${v}: page error ${e.message}`));
    await load(page);
    const id = await openNegotiable(page);
    if (!id) { problems.push(`${v}: no offer to negotiate`); await ctx.close(); continue; }
    await page.locator('.sc-offer-foot button', { hasText: 'Negotiate' }).first().click();
    await sleep(400);
    for (let i = 0; i < 4; i++) await page.locator('.neg-price .stepper button[aria-label="Increase"]').click();
    const more = page.locator('.neg-terms button', { hasText: /More MGH|Softer cancellation/ });
    if (await more.count()) await more.first().click();
    await sleep(300);
    await page.locator('.neg-sheet').scrollIntoViewIfNeeded();
    await shot(page, `${v}-1-sheet`);
    // The reply: counter offers at +5 % and play to the answer until one leaves the offer open.
    await page.evaluate(() => window.__contrail.closeModal());
    let open = null;
    for (let i = 0; i < 8 && !open; i++) {
      const oid = await page.evaluate(() => window.__contrail.dev.counterReply());
      if (!oid) break;
      await sleep(900);
      open = await page.evaluate((x) => (window.__contrail.game.offers[x]?.status === 'open' ? x : null), oid);
      if (!open) await page.evaluate(() => window.__contrail.closeModal());
    }
    if (open) {
      await page.waitForSelector('.v91-counter', { timeout: 5000 }).catch(() => {});
      await shot(page, `${v}-2-reply`);
      await page.evaluate((x) => { const s = window.__contrail; s.closeModal(); s.openModal({ kind: 'offer', offerId: x }); }, open);
      await sleep(800);
      await page.locator('.neg-sheet').scrollIntoViewIfNeeded().catch(() => {});
      await shot(page, `${v}-3-answer`);
      const again = page.locator('.sc-offer-foot button', { hasText: 'Counter again' });
      if (await again.count()) {
        await again.click();
        await sleep(400);
        await page.locator('.neg-sheet').scrollIntoViewIfNeeded();
        await shot(page, `${v}-4-round2`);
      }
    } else problems.push(`${v}: no open answer to show`);
    await ctx.close();
  }
  await browser.close();
  console.log(problems.length ? `PROBLEMS\n${problems.join('\n')}` : 'no problems');
})().catch((e) => { console.error(e); process.exit(1); });
