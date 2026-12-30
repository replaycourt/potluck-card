import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LiveModeError, validSignature, Vibed, VibedError } from '../src/worker/vibed.ts';
import { Devnet } from '../src/worker/solana.ts';

const answer = (body: unknown, status = 200) => (async () => Response.json(body, { status })) as unknown as typeof fetch;

test('only a test key is accepted', () => {
  for (const key of ['vbd_live_abc', 'pk_term_abc', '', ' vbd_test_abc']) assert.throws(() => new Vibed(key), LiveModeError);
  assert.doesNotThrow(() => new Vibed('vbd_test_abc'));
});

test('an answer from the live system is refused, also when it is an error', async () => {
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ id: 'pp_1', livemode: true })).card('pp_1'), LiveModeError);
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ livemode: true, error: { code: 'NO' } }, 503)).card('pp_1'), LiveModeError);
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ livemode: false, data: [{ id: 't', livemode: true }] })).transactions('pp_1'), LiveModeError);
  assert.equal((await new Vibed('vbd_test_x', undefined, answer({ id: 'pp_test_1', livemode: false })).card('pp_test_1')).id, 'pp_test_1');
});

test('errors say whether another try makes sense', async () => {
  const code = async (status: number, c: string) => { try { await new Vibed('vbd_test_x', undefined, answer({ error: { code: c, message: 'm' } }, status)).card('x'); } catch (e) { assert.ok(e instanceof VibedError); return e.temporary; } };
  assert.equal(await code(503, 'PROVIDER_BUSY'), true);
  assert.equal(await code(409, 'CARD_NOT_ACTIVE'), true);
  assert.equal(await code(400, 'BAD_AMOUNT'), false);
  // An old copy of the card is no answer.
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ data: [], stale: true })).transactions('x'), (e) => e instanceof VibedError && e.temporary);
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ id: 'x', balance_as_of: '2026-01-01' })).card('x'), (e) => e instanceof VibedError && e.temporary);
});

test('the chain client only talks to devnet', () => {
  const key = JSON.stringify(Array.from({ length: 64 }, (_, i) => i));
  for (const url of ['https://api.mainnet-beta.solana.com', 'https://mainnet.notdevnet.example', 'https://api.devnet.solana.com.evil.example']) assert.throws(() => new Devnet(key, url), /Devnet only/);
  assert.doesNotThrow(() => new Devnet(key));
  assert.throws(() => new Devnet('[1,2,3]'), /Bad devnet key/);
});

test('webhook signatures', async () => {
  const good = createHmac('sha256', 's3cret').update('{"a":1}').digest('hex');
  assert.equal(await validSignature('s3cret', '{"a":1}', good), true);
  assert.equal(await validSignature('s3cret', '{"a":2}', good), false);
  assert.equal(await validSignature('other', '{"a":1}', good), false);
  for (const bad of [null, '', 'zz', good.slice(2)]) assert.equal(await validSignature('s3cret', '{"a":1}', bad), false);
});

test('no call to Solana waits without end', async () => {
  const silent = createServer(() => { /* never answers */ });
  await new Promise<void>((r) => silent.listen(0, '127.0.0.1', r));
  const key = JSON.stringify([...Array(64)].map((_, i) => i + 1));
  const chain = new Devnet(key, `http://127.0.0.1:${(silent.address() as AddressInfo).port}`, 150);
  const t0 = Date.now();
  const calls = [chain.prepare('T', [{ from: 'bank', to: 'pot', cents: 1 }], 'x', true), chain.send('AA=='), chain.status('5'.repeat(88)), chain.prepareCleanup('T', ['pot'])];
  for (const r of await Promise.allSettled(calls)) assert.equal(r.status, 'rejected');
  assert.ok(Date.now() - t0 < 3000);
  silent.closeAllConnections(); silent.close();
});

test('an answer that does not say what happened counts as lost', async () => {
  for (const body of [{}, { transaction: { id: 't' } }, { balance_usd: 1 }]) await assert.rejects(new Vibed('vbd_test_x', undefined, answer(body)).simulatePurchase('c', 100, 'X'), (e) => e instanceof VibedError && e.temporary);
  await assert.rejects(new Vibed('vbd_test_x', undefined, answer({ id: 'c' })).freeze('c', true, 'k'), (e) => e instanceof VibedError && e.temporary);
});

test('a network that is not devnet gets no transfer, whatever its address says', async () => {
  const asked: string[] = [];
  const other = createServer((req, res) => { let s = ''; req.on('data', (d) => { s += d; }).on('end', () => { const { id, method } = JSON.parse(s); asked.push(method); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id, result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d' })); }); });
  await new Promise<void>((r) => other.listen(0, '127.0.0.1', r));
  const chain = new Devnet(JSON.stringify([...Array(64)].map((_, i) => i + 1)), `http://127.0.0.1:${(other.address() as AddressInfo).port}`, 1000);
  await assert.rejects(chain.prepare('T', [{ from: 'bank', to: 'pot', cents: 1 }], 'x', false), /not devnet/);
  assert.deepEqual(asked, ['getGenesisHash']);
  other.closeAllConnections(); other.close();
});
