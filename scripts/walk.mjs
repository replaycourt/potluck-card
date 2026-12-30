// Walks one whole trip through a running API and checks every phone sees the same.
// usage: node scripts/walk.mjs [http://127.0.0.1:8787]
import assert from 'node:assert/strict';
const base = process.argv[2] ?? 'http://127.0.0.1:8787';
const t0 = Date.now();
const log = (...a) => console.log(((Date.now() - t0) / 1000).toFixed(1).padStart(5), ...a);
const post = async (path, body, token) => {
  const r = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const j = await r.json();
  return { status: r.status, ...j };
};
const trip = await post('/api/trips', { name: 'Lisbon', limit: 6000, suggested: 10000 });
assert.ok(trip.code, JSON.stringify(trip));
log('trip', trip.code, trip.engine, trip.chain);
const phones = [];
for (const name of ['Mia', 'Jonas', 'Ravi', 'Lou']) {
  const j = await post(`/api/trips/${trip.code}/join`, { name });
  const phone = { ...j, name, view: null, updates: 0 };
  phone.ws = new WebSocket(`${base.replace('http', 'ws')}/api/trips/${trip.code}/live`);
  phone.ws.onmessage = (m) => { if (m.data !== 'pong') { phone.view = JSON.parse(m.data); phone.updates++; } };
  phones.push(phone);
}
const act = async (i, action) => { const r = await post(`/api/trips/${trip.code}/act`, action, phones[i].token); if (r.error) throw new Error(`${action.do}: ${r.error.code} ${r.error.message}`); };
const until = async (what, ok, ms = 60_000) => {
  const end = Date.now() + ms;
  while (!phones.every((p) => p.view && ok(p.view))) { if (Date.now() > end) throw new Error(`timeout: ${what} ${JSON.stringify(phones[0].view)}`); await new Promise((r) => setTimeout(r, 40)); }
  log(what);
};
try {
  await until('four phones see four people', (v) => v.members.length === 4);
  await Promise.all([12000, 12000, 10000, 6000].map((cents, i) => act(i, { do: 'pay', cents })));
  await until('everyone paid', (v) => v.members.every((m) => m.paid > 0));
  await until('card is on', (v) => v.card.status === 'active' && v.card.balance === 6000);
  assert.equal(phones[0].view.pot, 31810);
  await act(2, { do: 'shop', merchant: 'Tasca Azul', cents: 4820 });
  await until('all see the purchase', (v) => v.purchases.length === 1 && v.card.balance === 1180);
  await act(2, { do: 'claim', purchase: phones[0].view.purchases[0].id, scope: 'everyone' });
  await until('card refilled', (v) => v.card.balance === 6000);
  await act(3, { do: 'freeze', on: true });
  await act(0, { do: 'shop', merchant: 'Unknown shop', cents: 2500 });
  await until('frozen card declines', (v) => v.purchases[1]?.reason === 'frozen');
  await act(3, { do: 'freeze', on: false });
  await act(0, { do: 'settle' });
  await until('settled', (v) => v.settled && !v.settling);
  const v = phones[1].view;
  assert.equal(v.members.reduce((s, m) => s + m.back, 0), v.back);
  assert.equal(v.back + v.fees + 4820 + v.onCardAtEnd, 40000);
  assert.equal((await post(`/api/trips/${trip.code}/act`, { do: 'settle' }, 'wrong')).status, 403);
  log('back', v.members.map((m) => `${m.name} ${(m.back / 100).toFixed(2)}`).join(', '), '| on card', v.onCardAtEnd / 100);
  for (const r of v.receipts) log('receipt', r.kind, r.state, r.signature ?? '');
  log('OK');
} finally { phones.forEach((p) => p.ws.close()); }
