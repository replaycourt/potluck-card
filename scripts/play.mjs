// Plays the demo in a silent headless browser and takes pictures on the way.
// usage: node scripts/play.mjs <base-url> <out-dir> [desktop|phone] [desktop width]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const [base, out, mode = 'desktop', width = '1440'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const phone = mode === 'phone';
const context = await chromium.launchPersistentContext(resolve(`.tmp/browser-profile${phone ? '-phone' : width === '1440' ? '' : '-narrow'}`), {
  channel: 'msedge', headless: true, args: ['--mute-audio', '--hide-scrollbars'],
  viewport: phone ? { width: 414, height: 896 } : { width: Number(width), height: 900 },
  deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
});
const errors = [];
const watch = (page) => { page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text())); return page; };
context.setDefaultTimeout(10_000);
const page = watch(await context.newPage());
const t0 = Date.now();
/** Anything that sticks out of its phone. */
const sticksOut = (p) => p.evaluate(() => [...document.querySelectorAll('.phone')].flatMap((f) => { const r = f.getBoundingClientRect(); return [...f.querySelectorAll('*')].filter((x) => { const b = x.getBoundingClientRect(); return b.width && (b.right > r.right + 1 || b.left < r.left - 1 || b.bottom > r.bottom + 1); }).map((x) => `${x.className || x.tagName}: ${x.textContent.slice(0, 24)}`); }).slice(0, 4));
/** The card must show its four parts from top to bottom inside its own frame. */
const brokenCard = (p) => p.evaluate(() => [...document.querySelectorAll('.card')].filter((c) => c.offsetWidth).some((c) => { const f = c.getBoundingClientRect(); const first = c.firstElementChild.getBoundingClientRect(), fill = c.querySelector('.card-fill').getBoundingClientRect(); return first.top - f.top > f.height * 0.2 || fill.height < f.height * 0.15; }));
const shot = async (name, p = page, full = false) => {
  if (await brokenCard(p)) errors.push(`${name}: the card is broken`);
  const out_ = await sticksOut(p); if (out_.length) errors.push(`${name} sticks out: ${out_.join(' | ')}`); await p.screenshot({ path: `${out}/${mode}-${name}.png`, fullPage: full }); console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), name); };
const caption = (text) => page.waitForFunction((t) => document.querySelector('.caption')?.textContent.includes(t), text, { timeout: 60_000 });
try {
  if (phone) {
    await page.goto(`${base}/`); await page.evaluate(() => document.fonts.ready); await shot('home', page, true);
    await page.goto(`${base}/new`); await shot('new');
    await page.getByRole('textbox').fill('Lisbon'); await page.getByRole('button', { name: 'Create the trip' }).click();
    await page.waitForURL('**/t/*');
    await page.getByRole('textbox').fill('Mia'); await shot('join');
    await page.getByRole('button', { name: 'Join the trip' }).click();
    await page.getByRole('button', { name: /Pay \$100/ }).waitFor(); await shot('chip-in');
    await page.getByRole('button', { name: '$150', exact: true }).click();
    await page.getByRole('button', { name: /Pay \$150/ }).click();
    await page.getByRole('button', { name: 'Pay', exact: true }).waitFor({ timeout: 60_000 }); await page.waitForTimeout(700); await shot('active');
    await page.getByRole('button', { name: 'Invite' }).click(); await page.getByText(/\/t\/[A-Z0-9]{8}$/).waitFor(); await shot('invite');
    await page.getByRole('button', { name: 'Close' }).click();
    await page.getByRole('button', { name: 'Last day' }).click(); await page.getByText('Last day: the card is not refilled').waitFor();
    await page.getByRole('button', { name: 'Last day' }).click(); await page.getByText('Last day: the card is not refilled').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Pay', exact: true }).click(); await shot('shop');
    await page.getByRole('button', { name: /Tasca Azul/ }).click();
    await page.getByRole('heading', { name: 'Who was it?' }).waitFor(); await shot('who');
    await page.getByRole('button', { name: 'Me, for everyone' }).click();
    await page.getByRole('button', { name: 'Freeze', exact: true }).click();
    await page.getByRole('button', { name: 'Unfreeze' }).waitFor(); await shot('frozen');
    await page.reload(); await page.getByRole('button', { name: 'Unfreeze' }).waitFor();
    await page.getByRole('button', { name: 'Settle' }).click(); await shot('settle');
    await page.getByRole('button', { name: /^Send/ }).click();
    await page.getByText('back to you', { exact: true }).waitFor({ timeout: 20_000 }); await page.waitForTimeout(700); await shot('settled');
  } else {
    await page.goto(`${base}/`); await page.evaluate(() => document.fonts.ready); await shot('start');
    // a tap on an example phone starts a real trip
    await page.locator('.example').nth(1).click(); await page.locator('.example').first().waitFor({ state: 'detached' });
    await page.locator('.hero').getByRole('button', { name: 'Start over' }).click();
    await page.getByRole('button', { name: /Watch a trip/ }).click();
    await caption('The pot becomes'); await page.waitForTimeout(1500); await shot('card');
    await caption('Ravi pays'); await page.getByRole('heading', { name: 'Who was it?' }).first().waitFor(); await page.waitForTimeout(400); await shot('purchase');
    await caption('Anyone can freeze'); await page.waitForTimeout(1900); await shot('frozen');
    await caption('That was the whole trip'); await page.waitForTimeout(900); await shot('settled'); await shot('full', page, true);
  }
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  const small = await page.evaluate(() => [...document.querySelectorAll('button,a.btn')].filter((b) => b.offsetHeight && b.offsetHeight < 44).map((b) => `${b.textContent} ${b.offsetHeight}`));
  console.log('overflow', wide, 'small targets', JSON.stringify(small));
} catch (e) {
  errors.push(e.message.split('\n')[0]);
  await page.screenshot({ path: `${out}/${mode}-failure.png` }).catch(() => {});
} finally { await context.close(); }
if (errors.length) { console.error('ERRORS', errors.slice(0, 8)); process.exit(1); }
console.log('OK');
