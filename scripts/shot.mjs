// Takes screenshots with one headless, muted Edge and one fixed profile.
// usage: node scripts/shot.mjs <jobs.json>
// jobs: [{url, out, width, height, scale?, mobile?, full?, wait?}]
//   scale: device pixels per CSS pixel (default 1); mobile: phone viewport with touch;
//   full: the whole page instead of the first screen; wait: extra milliseconds before the picture
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const groups = new Map();
for (const job of JSON.parse(readFileSync(process.argv[2], 'utf8'))) {
  const options = { deviceScaleFactor: job.scale ?? 1, isMobile: !!job.mobile, hasTouch: !!job.mobile };
  const key = JSON.stringify(options);
  if (!groups.has(key)) groups.set(key, { options, jobs: [] });
  groups.get(key).jobs.push(job);
}

let failed = 0;
const fail = (job, text) => { failed++; console.error(`[${job.out}] ${text}`); };

async function shoot(context, job) {
  const page = await context.newPage();
  try {
    page.on('console', (m) => m.type() === 'error' && console.error(`[${job.out}] ${m.text()}`));
    page.on('pageerror', (e) => fail(job, e.message));
    await page.setViewportSize({ width: job.width, height: job.height });
    const response = await page.goto(job.url, { waitUntil: 'load' });
    if (response && response.status() >= 400) return fail(job, `HTTP ${response.status()}`);
    await page.evaluate(() => document.fonts.ready);
    if (job.wait) await page.waitForTimeout(job.wait);
    // Against the asked width: in phone mode innerWidth grows with a page that is too wide.
    const overflow = await page.evaluate((width) => document.documentElement.scrollWidth - width, job.width);
    mkdirSync(dirname(resolve(job.out)), { recursive: true });
    await page.screenshot({ path: resolve(job.out), fullPage: !!job.full });
    if (overflow > 0) fail(job, `wider than the screen by ${overflow}px`);
    else console.log(job.out);
  } catch (e) {
    fail(job, e.message);
  } finally {
    await page.close();
  }
}

// Scale and phone mode belong to the browser context, so each combination gets its own start.
for (const { options, jobs } of groups.values()) {
  const context = await chromium.launchPersistentContext(resolve('.tmp/browser-profile'), {
    channel: 'msedge',
    headless: true,
    args: ['--mute-audio', '--allow-file-access-from-files', '--hide-scrollbars'],
    ...options,
  });
  try { await Promise.all(jobs.map((job) => shoot(context, job))); } finally { await context.close(); }
}
process.exit(failed ? 1 : 0);
