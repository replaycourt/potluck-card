// Plays the start page in a silent headless browser: the whole story, back and forth again, then free play up to the end.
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
const page = await context.newPage(), errors = [], t0 = Date.now(), at = (n) => page.waitForFunction((n) => new RegExp(`: ${n} (of|von) 11$`).test(document.querySelector('.tell small').textContent), n);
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
/** What stands in the pot and on the three phones, but for freezing: that belongs to the trip as it is now. */
const seen = async () => (await page.locator('.scene').innerText()).split('\n').filter((x) => x.trim() && !/^(Freeze|Karte sperren|If .* loses|Falls )/.test(x)).join('\n');
try {
  await page.goto(`${base}/?lang=${lang}`); await page.evaluate(() => document.fonts.ready);
  await page.locator('.words .btn').click(); // to the story: on a phone its button is only there while the story is in the window
  const forward = {}, press = (en, de) => page.getByRole('button', { name: say(en, de), exact: true }).click();
  const still = async () => { let a = await place(), b; for (let i = 0; i < 20 && a !== b; i++) { b = a; await page.waitForTimeout(150); a = await place(); } return a; }; // it glides in, and the page glides to the story
  await page.locator('.go1.near').waitFor({ state: 'attached' });
  const place = () => page.locator('.go1 .main').evaluate((b) => { const r = b.getBoundingClientRect(), t = b.closest('.tell').getBoundingClientRect(), low = getComputedStyle(b).position === 'fixed'; return [r.x, low ? innerHeight - r.bottom : r.y - t.y, r.width].map(Math.round).join(' '); });
  for (let n = 1; n <= 11; n++) {
    await at(n); const stands = await still(); forward.place ??= stands; if (stands !== forward.place) errors.push(`step ${n}: the button stands at ${stands}, not at ${forward.place}`); await shot(`story-${String(n).padStart(2, '0')}`);
    if (n < 11) forward[n] = await seen();
    if (n === 1) forward.button = await page.locator('.stage .hint').innerText();
    if (n === 10) { // all the way back and forth again: every step looks as it did
      for (const m of [9, 8, 7, 6, 5, 4, 3, 2, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) {
        if (m < 10 && !forward.turned) await press('Back', 'Zurück'); else await page.locator('.stage .hint').click();
        await at(m); await page.waitForTimeout(900); if (m === 1) forward.turned = true;
        if (await seen() !== forward[m]) errors.push(`step ${m} looks different after going back`);
      }
      console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), 'back and forth');
    }
    await page.locator('.stage .hint').click(); // after the last step this is "Try it yourself"
  }
  const [weber, klein] = [0, 1].map((i) => page.locator('.phone1').nth(i)), tap = (where, en, de) => where.getByRole('button', { name: say(en, de) }).click();
  await page.locator('.join').waitFor(); await shot('free-1-start');
  await tap(weber, 'I take a card', 'Ich nehme eine Karte'); await tap(weber, 'Museum', 'Museum');
  const sum = weber.locator('.money input'), example = await sum.inputValue(); // an example, until somebody types: then what they typed stays
  await sum.fill('50'); await tap(weber, 'Museum', 'Museum'); if (await sum.inputValue() !== '50') errors.push(`50 became ${await sum.inputValue()}`); await sum.fill('4000'); await weber.getByText(say('somebody can join with the link for the families', 'kann jemand mit dem Link für die Familien dazukommen')).waitFor(); await sum.fill(example);
  // One family is not part of it: a tap takes them out, and all the others stay in.
  const without = say('without example family 2', 'ohne Beispiel-Familie 2'), who = weber.locator('.who'), families = page.locator('.phone1').last(), says = async (where, what) => { const text = (await where.innerText()).replace(/\s+/g, ' '); for (const x of what) if (!text.includes(x)) errors.push(`"${x}" is missing in: ${text}`); };
  await who.locator('summary').click(); await who.locator('.names label').nth(1).click(); await who.locator('summary').click(); await says(who.locator('summary'), [without]);
  if (await who.locator('input:checked').count() !== 23) errors.push('a tap did not take out exactly one family');
  await tap(weber, /^Fetch \$144/, /^144\s\$ auf die Karte/);
  await weber.getByRole('button', { name: say(/^Pay \$144 now/, /^Jetzt 144\s\$ bezahlen/) }).waitFor(); await shot('free-2-fetched');
  await tap(klein, 'Freeze the card', 'Karte sperren'); await tap(weber, 'Try to pay $144 all the same', /^Trotzdem versuchen, 144\s\$/); await weber.getByText(say('Not paid: the card is frozen', 'Nicht bezahlt: Die Karte ist gesperrt')).waitFor(); await shot('free-3-frozen');
  await tap(klein, 'Unfreeze the card', 'Karte entsperren'); await tap(weber, /^Pay \$144 now/, /^Jetzt 144\s\$ bezahlen/); await weber.getByText(say('Paid: $144', /Bezahlt: 144/)).waitFor(); await shot('free-4-paid');
  await says(families.locator('.list'), [without]); await says(families.locator('.nowback'), [say('23 families', '23 Familien'), say('Example family 2', 'Beispiel-Familie 2')]);
  await tap(klein, 'I take a card', 'Ich nehme eine Karte'); // and never uses it: its price comes back, and the page says why it is more than there is in the pot
  const pot = page.locator('.pot1'); await tap(pot, 'End the trip', 'Fahrt beenden'); await pot.locator('.settle').getByText(say(/Klein’s card was never used/, /Kleins Karte wurde nie benutzt/)).waitFor();
  await pot.locator('.settle .btn.big').click(); await families.locator('.home').first().waitFor(); await shot('free-5-over');
  const back = (await families.locator('.home').allInnerTexts()).map((x) => [x.replace(/\s+/g, ' '), Number(x.match(/(\d+)[.,](\d\d)/)?.slice(1).join(''))]); // who was not part of it gets their part of the bill more: $144 and its fee, by 23
  if (back.length !== 2 || !back[0][0].includes('23 ') || !/amil(y|ie) 2/.test(back[1][0]) || Math.abs(back[1][1] - back[0][1] - 14832 / 23) > 5) errors.push(`back: ${JSON.stringify(back)}`);
  // Away from free play before its trip is ready: it must not turn up in the story.
  let hold = true; const held = [], calls = /\/api\/trips/;
  await page.route(calls, async (route) => { if (hold) await new Promise((go) => held.push(go)); await route.continue(); });
  await press('Start over', 'Von vorn anfangen'); await press('Show me again how it works', 'Noch einmal zeigen, wie es geht'); await at(1);
  hold = false; held.forEach((go) => go()); await page.waitForTimeout(3000); await page.unroute(calls);
  // Until the families have paid in, another trip would look the same: but its button would say that they are doing it.
  if (await seen() !== forward[1] || await page.locator('.stage .tell button').first().innerText() !== forward.button) errors.push('the trip of free play turned up in the story');
  await page.locator('.stage .hint').click(); await at(2); console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), 'away in time');
} catch (e) { errors.push(e.message.split('\n')[0]); await page.screenshot({ path: `${out}/${mode}-${lang}-error.png`, fullPage: true }).catch(() => {}); }
await context.close();
console.log(errors.length ? `ERRORS ${JSON.stringify(errors)}` : 'OK');
process.exitCode = errors.length ? 1 : 0;
