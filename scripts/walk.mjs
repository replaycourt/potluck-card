// Walks one whole trip through a running API and checks that every phone sees the same.
// usage: node scripts/walk.mjs [http://127.0.0.1:8787] [families, 4] [seed: they come as the example families of the demo, at most 37]
import assert from 'node:assert/strict';
const base = process.argv[2] ?? 'http://127.0.0.1:8787', families = Number(process.argv[3] ?? 4), seeded = process.argv[4] === 'seed', EACH = 15_000, HOTEL = 228_000;
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), ...a);
const post = async (path, body, token) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  return { status: r.status, ...(await r.json()) };
};
const sum = (list) => list.reduce((a, b) => a + b, 0);
const trip = await post('/api/trips', { name: 'Class trip', suggested: EACH, demo: seeded });
assert.ok(trip.code && trip.key, JSON.stringify(trip));
log('trip', trip.code);
const phones = [];
const join = async (name, key) => {
  const phone = { ...await post(`/api/trips/${trip.code}/join`, { name, key }), name, view: null, heard: '' };
  assert.ok(phone.token, JSON.stringify(phone));
  assert.equal(phone.goes, !!key);
  phone.ws = new WebSocket(`${base.replace('http', 'ws')}/api/trips/${trip.code}/live`);
  phone.ws.onmessage = (m) => { if (m.data !== 'pong') { phone.view = JSON.parse(m.data); phone.heard += m.data; } };
  phones.push(phone);
  return phone;
};
const act = async (phone, action) => { const r = await post(`/api/trips/${trip.code}/act`, action, phone.token); if (r.error) throw new Error(`${action.do}: ${r.error.code} ${r.error.message}`); };
const until = async (what, ok, ms = 90_000) => {
  const end = Date.now() + ms;
  while (!phones.every((p) => p.view && ok(p.view))) { if (Date.now() > end) throw new Error(`timeout: ${what} ${JSON.stringify(phones[0].view)}`); await new Promise((r) => setTimeout(r, 40)); }
  for (const { view: v } of phones) assert.equal(sum(v.entries.map((e) => e.cents + e.fee)), v.pot, 'the list adds up to the pot');
  log(what);
};
try {
  const weber = await join('Ms Weber', trip.key), klein = await join('Mr Klein', trip.key), parents = [];
  for (let i = 1; i <= (seeded ? 1 : families); i++) parents.push(await join(`Parent ${i}`));
  const [parent] = parents, payers = parents.length + (seeded ? families : 0), paid = payers * EACH;
  await Promise.all(parents.map((p) => act(p, { do: 'pay', cents: EACH })));
  if (seeded) await act(weber, { do: 'seed', families, cents: EACH });
  await until(`${payers} families have paid in`, (v) => v.pot === paid && v.receipts.every((r) => r.state !== 'sending'));
  await assert.rejects(act(parent, { do: 'take' }), /NOT_COMPANION/);
  await Promise.all([weber, klein].map((p) => act(p, { do: 'take' })));
  await until('two cards are taken', (v) => v.cards.length === 2);
  const card = (v, p) => v.cards.find((c) => c.holder === p.member), id = (p) => card(p.view, p).id;
  let spent = 0;
  if (weber.view.pot > 250_000) { // the one big bill of a class trip
    await act(weber, { do: 'load', cents: HOTEL });
    await until('money for the hotel', (v) => card(v, weber).balance === HOTEL);
    await act(weber, { do: 'shop', merchant: 'Hotel', cents: HOTEL });
    await until('the hotel is paid', (v) => card(v, weber).balance === 0);
    spent = HOTEL;
  }
  // Together a little more than there is: one of the two gets it.
  const most = Math.floor(weber.view.pot / 1.03 / 2) + 100;
  const both = await Promise.allSettled([weber, klein].map((p) => act(p, { do: 'load', cents: most })));
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected'], String(both.map((r) => r.reason)));
  assert.match(String(both.find((r) => r.reason).reason), /POOR/);
  const [first, second] = both[0].status === 'fulfilled' ? [weber, klein] : [klein, weber];
  await until('one of them has got the money, the other one a clear no', (v) => card(v, first).balance === most && card(v, second).balance + card(v, second).loading === 0);
  await act(first, { do: 'shop', merchant: 'Lunch', cents: most });
  await act(second, { do: 'load', cents: 2500 });
  await until('lunch is paid, and there is money for the next bill', (v) => v.purchases.at(-1)?.merchant === 'Lunch' && card(v, first).balance === 0 && card(v, second).balance === 2500);
  await act(first, { do: 'freeze', card: id(second), on: true });
  await act(second, { do: 'shop', merchant: 'Unknown shop', cents: 2500 });
  await until('a frozen card declines', (v) => v.purchases.at(-1)?.reason === 'frozen');
  await assert.rejects(act(first, { do: 'settle' }), /FROZEN/);
  await assert.rejects(act(parent, { do: 'lose', card: id(second) }), /NOT_COMPANION/);
  await act(first, { do: 'lose', card: id(second) });
  await until('that card is lost, and everyone sees how much it is', (v) => { const c = card(v, second); return c.closed === 'lost' && c.lostBy === first.member && c.left === 2500 && v.entries.some((e) => e.kind === 'lost' && e.cents === -2500); });
  const { pot } = parent.view;
  await act(first, { do: 'settle' });
  await until('settled', (v) => v.settled && !v.settling);
  const v = parent.view, back = v.members.map((m) => m.back);
  assert.equal(sum(back), pot, 'what goes back is what was in the pot');
  assert.equal(pot + v.fees + spent + most + 2500, paid);
  assert.equal(sum(v.members.map((m) => m.lost)), 2500);
  assert.ok(phones.every((p) => JSON.stringify(p.view) === JSON.stringify(v)), 'all phones see the same');
  for (const p of phones) assert.ok(!p.heard.includes(trip.key), 'nobody hears the key');
  assert.equal((await post(`/api/trips/${trip.code}/act`, { do: 'settle' }, 'wrong')).status, 403);
  log('back', [...new Set(back.filter(Boolean))].map((c) => (c / 100).toFixed(2)).join(' or '), 'for each of', payers, '|', v.engine, v.chain);
  for (const r of v.receipts.filter((x) => families < 5 || x.kind !== 'pay')) log('receipt', r.kind, r.state, r.members?.length ?? '', r.signature ?? '');
  log('OK');
} finally { phones.forEach((p) => p.ws.close()); }
