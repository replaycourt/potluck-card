// Plays the start page in a silent headless browser: the whole story, then free play up to the end.
// Takes a picture of every step and checks that every list adds up to what is in the pot.
// usage: node scripts/play.mjs [base-url] [out-dir] [desktop|phone] [en|de]
import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
const [base = 'http://127.0.0.1:8787', out = '.tmp/play', mode = 'desktop', lang = 'en'] = process.argv.slice(2), phone = mode === 'phone', say = (en, de) => (lang === 'de' ? de : en);
mkdirSync(out, { recursive: true });
const context = await chromium.launchPersistentContext(resolve(`.tmp/browser-profile-${mode}`), { // the same profile every time, one for each mode
  channel: 'msedge', headless: true, args: ['--mute-audio', '--hide-scrollbars'],
  viewport: phone ? { width: 414, height: 896 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
});
context.setDefaultTimeout(90_000); // with real test services a step can take a while
const page = await context.newPage(), errors = [], t0 = Date.now();
page.on('pageerror', (e) => errors.push(e.message));

/** The lines of the sum beside the pot, and the total below them, in cents. */
const sums = () => page.evaluate(() => {
  const cents = (s) => { const [, sign, n] = s.match(/([−]?)\$?([\d.,]+)/), [, whole, part = '0'] = n.match(/^(.*?)(?:[.,](\d\d))?$/); return (sign ? -1 : 1) * (Number(whole.replace(/[.,]/g, '')) * 100 + Number(part)); };
  const rows = [...document.querySelectorAll('.pot1 .tally > div')], total = rows.find((r) => r.classList.contains('now'));
  return total && [rows.filter((r) => r !== total).reduce((s, r) => s + cents(r.lastElementChild.textContent), 0), cents(total.lastElementChild.textContent)];
});
const shot = async (name) => {
  await page.waitForTimeout(900); // amounts count up, money flies
  const [sum, total] = (await sums()) ?? [0, 0];
  if (sum !== total) errors.push(`${name}: the lines make ${sum}, the pot says ${total}`);
  await page.screenshot({ path: `${out}/${mode}-${lang}-${name}.png`, fullPage: true });
  console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), name);
};
try {
  await page.goto(`${base}/?lang=${lang}`); await page.evaluate(() => document.fonts.ready);
  for (let n = 1; n <= 11; n++) {
    await page.waitForFunction((n) => new RegExp(`: ${n} (of|von) 11$`).test(document.querySelector('.tell small').textContent), n);
    await shot(`story-${String(n).padStart(2, '0')}`);
    await page.locator('.stage .hint').click(); // after the last step this is "Try it yourself"
  }
  const [weber, klein] = [0, 1].map((i) => page.locator('.phone1').nth(i)), tap = (where, en, de) => where.getByRole('button', { name: say(en, de) }).click();
  await page.locator('.join').waitFor(); await shot('free-1-start');
  await tap(weber, 'I take a card', 'Ich nehme eine Karte'); await tap(weber, 'Museum', 'Museum'); await tap(weber, /^Fetch \$144/, /^144\s\$ auf die Karte/);
  await weber.getByRole('button', { name: say(/^Pay \$144 now/, /^Jetzt 144\s\$ bezahlen/) }).waitFor(); await shot('free-2-fetched');
  await tap(klein, 'Freeze the card', 'Karte sperren'); await tap(weber, 'Try to pay all the same', 'Trotzdem versuchen'); await weber.getByText(say('Not paid: the card is frozen', 'Nicht bezahlt: Die Karte ist gesperrt')).waitFor(); await shot('free-3-frozen');
  await tap(klein, 'Unfreeze the card', 'Karte entsperren'); await tap(weber, /^Pay \$144 now/, /^Jetzt 144\s\$ bezahlen/); await weber.getByText(say('Paid: $144', /Bezahlt: 144/)).waitFor(); await shot('free-4-paid');
  await tap(klein, 'The trip is over', 'Fahrt vorbei'); await klein.locator('.settle .btn.big').click(); await page.locator('.home').waitFor(); await shot('free-5-over');
} catch (e) { errors.push(e.message.split('\n')[0]); await page.screenshot({ path: `${out}/${mode}-${lang}-error.png`, fullPage: true }).catch(() => {}); }
await context.close();
console.log(errors.length ? `ERRORS ${JSON.stringify(errors)}` : 'OK');
process.exitCode = errors.length ? 1 : 0;
