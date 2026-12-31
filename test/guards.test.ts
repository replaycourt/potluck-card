import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { LiveModeError, takeNews, validSignature, Vibed, VibedError } from '../src/worker/vibed.ts';
import { Devnet, USDC, walletAddress, masked } from '../src/worker/solana.ts';
import { base58, paysIn, Signing } from '../web/src/signing.ts';
import { getAddressEncoder } from '@solana/kit';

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

test('webhook signatures', async () => {
  const good = createHmac('sha256', 's3cret').update('{"a":1}').digest('hex');
  assert.equal(await validSignature('s3cret', '{"a":1}', good), true);
  assert.equal(await validSignature('s3cret', '{"a":2}', good), false);
  assert.equal(await validSignature('other', '{"a":1}', good), false);
  for (const bad of [null, '', 'zz', good.slice(2)]) assert.equal(await validSignature('s3cret', '{"a":1}', bad), false);
});

test('news from Vibed is answered at once, however long its trip takes: the purchase it is about waits for that answer', async () => {
  const told: [string, unknown][] = [], work: Promise<unknown>[] = [], sign = (raw: string) => createHmac('sha256', 's').update(raw).digest('hex');
  let through = () => {};
  const purchase = new Promise<void>((r) => { through = r; });
  const news = (event: unknown, signature?: string, tell = async (code: string, data: unknown) => { await purchase; told.push([code, data]); }) => { const raw = typeof event === 'string' ? event : JSON.stringify(event); return takeNews('s', raw, signature ?? sign(raw), tell, (w) => { work.push(w); }); };
  const event = { type: 'card.transaction', livemode: false, data: { client_ref: 'ABCDEFGH', id: 'tx' } };
  const first = await Promise.race([news(event), new Promise((r) => setTimeout(r, 500, 'waited'))]);
  assert.deepEqual([first, told.length, work.length], [200, 0, 1], 'answered before the trip was through');
  through(); await Promise.all(work);
  assert.deepEqual(told, [['ABCDEFGH', event.data]]);
  for (const other of [{ ...event, livemode: true }, { ...event, livemode: undefined }, { ...event, type: 'card.issued' }, { ...event, data: { client_ref: '../x' } }, 5, null]) assert.equal(await news(other), 200);
  assert.deepEqual([await news('{nope'), await news(event, '00'), await takeNews(undefined, '{}', sign('{}'), async () => {}, () => {})], [400, 401, 401]);
  assert.equal(work.length, 1, 'none of these reached a trip');
  const logs: string[] = [], raw = JSON.stringify(event); // a trip that fails breaks nothing, and that is not kept quiet
  assert.equal(await takeNews('s', raw, sign(raw), async () => { throw new Error('gone'); }, (w) => { work.push(w); }, (x) => logs.push(x)), 200); await Promise.all(work);
  assert.deepEqual(logs, ['news was lost: gone'], 'without the code: it opens the trip');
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

// ---- Solana: the network itself says which one it is

const DEVNET = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG', MAINNET = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const KEY = JSON.stringify([...Array(64)].map((_, i) => i + 1));
const move = (chain: Devnet) => chain.prepare('T', [{ from: 'bank', to: 'pot', cents: 1 }], 'x', false);

/** An entry to a network whose first block is `genesis()`; null means it has no answer right now. */
async function network(genesis: () => string | null, refusal?: () => unknown, bank: [string, number] = ['9000000', 300_000_000]) {
  const asked: string[] = [];
  const server = createServer((req, res) => {
    let s = '';
    req.on('data', (d) => { s += d; }).on('end', () => {
      const { id, method } = JSON.parse(s) as { id: string; method: string };
      asked.push(method);
      const result = method === 'getGenesisHash' ? genesis() : method === 'getTokenAccountBalance' ? { context: { slot: 1 }, value: { amount: bank[0], decimals: 6, uiAmountString: '9' } } : method === 'getBalance' ? { context: { slot: 1 }, value: bank[1] } : { context: { slot: 1 }, value: { blockhash: DEVNET, lastValidBlockHeight: 100 } };
      res.statusCode = result === null ? 503 : 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, ...(method === 'sendTransaction' && refusal ? { error: { code: -32002, message: 'Transaction simulation failed', data: { err: refusal(), logs: [], unitsConsumed: 1 } } } : { result }) }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { asked, chain: new Devnet(KEY, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, 1000), close: () => { server.closeAllConnections(); server.close(); } };
}

test('a network that is not devnet gets no transfer', async () => {
  const { asked, chain, close } = await network(() => MAINNET);
  await assert.rejects(move(chain), /not devnet/);
  await assert.rejects(move(chain), /not devnet/);
  assert.deepEqual(asked, ['getGenesisHash', 'getGenesisHash'], 'nothing was prepared, let alone sent');
  close();
});

test('devnet gets its transfers and is asked only once', async () => {
  const { asked, chain, close } = await network(() => DEVNET);
  assert.ok((await move(chain)).signature);
  assert.ok((await move(chain)).signature);
  assert.deepEqual(asked, ['getGenesisHash', 'getLatestBlockhash', 'getLatestBlockhash']);
  close();
});

test('a refund for ten people fits into one transfer, with room to spare', async () => {
  const { chain, close } = await network(() => DEVNET);
  const size = async (people: number) => Buffer.from((await chain.prepare('TRIPCODE', Array.from({ length: people }, (_, i) => ({ from: 'pot' as const, to: `member:m${i + 10}` as const, cents: 50_000 })), `Potluck Card 0123abcd/r199: $5000.00 back to ${people}`, false)).wire, 'base64').length;
  const [ten, most] = [await size(10), await size(16)];
  close();
  assert.ok(ten <= 1000 && most <= 1232, `${ten} and ${most} of 1232 bytes`);
});

test('a transfer of more test money than there is: said as such, and nothing else is', async () => {
  let why: unknown;
  const { chain, close } = await network(() => DEVNET, () => why), { wire } = await move(chain);
  const empty = async (err: unknown) => { why = err; return chain.send(wire).then(() => assert.fail(), (e) => (e as { empty?: boolean }).empty === true); };
  assert.equal(await empty({ InstructionError: [2, { Custom: 1 }] }), true);
  for (const other of [{ InstructionError: [2, { Custom: 4 }] }, { InstructionError: [0, 'InvalidAccountData'] }, 'BlockhashNotFound', 'AlreadyProcessed']) assert.equal(await empty(other), false, JSON.stringify(other));
  close();
});

test('a network that did not say which one it is gets asked again', async () => {
  let up = false;
  const { asked, chain, close } = await network(() => (up ? DEVNET : null));
  await assert.rejects(move(chain));
  up = true;
  assert.ok((await move(chain)).signature);
  assert.deepEqual(asked, ['getGenesisHash', 'getGenesisHash', 'getLatestBlockhash']);
  close();
});

test('a wrong address does not bring its key into the log', async () => {
  const secret = '1f2e3d4c-aaaa-bbbb-cccc-1234567890ab';
  for (const url of [`no-scheme.example/?api-key=${secret}`, `https://nothing.invalid/v2/${secret}`]) {
    const e = await move(new Devnet(KEY, url, 1000)).then(() => assert.fail(), (x) => x as Error);
    assert.ok(!masked(`${e} ${e.message} ${e.cause}`).includes(secret), url);
  }
  assert.equal(masked('chain pay r3: HTTP error (429): Too Many Requests'), 'chain pay r3: HTTP error (429): Too Many Requests');
});

test('a wrong key is refused, a wrong address is a network that does not answer', async () => {
  assert.throws(() => new Devnet('[1,2,3]'), /Bad devnet key/);
  for (const url of ['https://nothing.invalid', 'not an address']) await assert.rejects(move(new Devnet(KEY, url, 1000)));
});

// ---- a key of one's own: what the phone checks before it signs

/** A phone with a key of its own, and a trip that knows its address. `bank`: what the demo still has, in units and lamports. */
async function phoneAndTrip(bank: [string, number] = ['9000000', 300_000_000]) {
  const net = await network(() => DEVNET, undefined, bank), phone = await crypto.subtle.generateKey({ name: 'Ed25519' }, false, ['sign', 'verify']) as CryptoKeyPair;
  const me = walletAddress(Buffer.from(await crypto.subtle.exportKey('raw', phone.publicKey)).toString('base64'))!, wallets = { 'member:m1': me } as const, pot = await net.chain.addressOf('T', 'pot');
  return { ...net, me, pot, wallets, make: (moves: Parameters<Devnet['prepare']>[1], memo = 'chip in') => net.chain.prepare('T', moves, memo, true, wallets), sign: async (m: Uint8Array<ArrayBuffer>) => Buffer.from(await crypto.subtle.sign({ name: 'Ed25519' }, phone.privateKey, m)).toString('base64') };
}
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const chipIn = (cents: number, to: 'pot' | 'member:m2' = 'pot') => [{ from: 'bank', to: 'member:m1', cents }, { from: 'member:m1', to, cents }] as const;

test('a phone signs only what takes from it what was tapped, into the pot of its trip', async () => {
  const { me, pot, make, close } = await phoneAndTrip(), good = await make([...chipIn(15000)]), message = bytes(good.toSign!);
  assert.equal(base58(bytes(Buffer.from(message.subarray(5, 37)).toString('base64'))).length > 30, true); assert.equal(paysIn(message, me, 15000, pot), true);
  assert.equal(paysIn(message, me, 14999, pot), false, 'another amount'); assert.equal(paysIn(message, pot, 15000, pot), false, 'somebody else'); assert.equal(paysIn(message, me, 15000, me), false, 'another pot');
  assert.equal(paysIn(message.subarray(0, message.length - 1), me, 15000, pot), false, 'cut off'); assert.equal(paysIn(new Uint8Array(0), me, 15000, pot), false); assert.equal(paysIn(new Uint8Array([...message, 0]), me, 15000, pot), false, 'something behind it');
  assert.equal(paysIn(bytes((await make([...chipIn(15000, 'member:m2')])).toSign!), me, 15000, pot), false, 'into another account');
  assert.equal(paysIn(bytes((await make([{ from: 'bank', to: 'member:m1', cents: 30000 }, { from: 'member:m1', to: 'pot', cents: 15000 }, { from: 'member:m1', to: 'pot', cents: 15000 }])).toSign!), me, 15000, pot), false, 'taken twice');
  // Other money than test USDC: the same message with another mint in it.
  const at = Buffer.from(message).indexOf(Buffer.from(getAddressEncoder().encode(USDC))), other = new Uint8Array(message); assert.ok(at > 0); other[at] ^= 1; assert.equal(paysIn(other, me, 15000, pot), false, 'another kind of money');
  close();
});

test('a signature fits one transaction and one key', async () => {
  const { chain, me, wallets, make, sign, close } = await phoneAndTrip(), good = await make([...chipIn(15000)]), other = await make([...chipIn(100)]);
  assert.notEqual(await chain.complete(good.wire, me, await sign(bytes(good.toSign!))), good.wire);
  await assert.rejects(chain.complete(good.wire, me, await sign(bytes(other.toSign!)))); await assert.rejects(chain.complete(other.wire, me, await sign(bytes(good.toSign!)))); await assert.rejects(chain.complete(good.wire, me, 'AAAA'));
  assert.equal((await chain.prepare('T', [{ from: 'pot', to: 'member:m1', cents: 5 }], 'back', true, wallets)).toSign, undefined, 'to get something back nobody has to sign');
  close();
});

test('when the demo runs low nobody pays in with a key of their own, and everybody else still does', async () => {
  for (const bank of [['4999999', 300_000_000], ['9000000', 99_999_999]] as [string, number][]) { const { chain, make, close } = await phoneAndTrip(bank); await assert.rejects(make([...chipIn(100)]), (e) => (e as { noRoom?: boolean }).noRoom === true); assert.ok((await chain.prepare('T', [...chipIn(100)], 'x', true)).wire); close(); }
});

/** A phone in front of a server that asks. `net`: what became of each try to send. */
async function asked(net: ('done' | 'again')[] = []) {
  const p = await phoneAndTrip(), sent: string[] = [], pauses: number[] = [], s = new Signing(async () => p.me, async (m) => p.sign(m), async (ms) => { pauses.push(ms); });
  const pay = async (cents: number, id = 'r1') => ({ id, kind: 'pay', state: 'sending', cents, members: ['m1'], toSign: (await p.make([...chipIn(cents)], `Potluck Card x/${id}: chip in`)).toSign });
  const look = (...receipts: Record<string, unknown>[]) => s.look({ code: 'T', potAddress: p.pot, receipts: receipts as never }, 'm1', async (id) => { sent.push(id); return net.shift() ?? 'done'; });
  return { ...p, s, sent, pauses, pay, look };
}

test('a phone signs for a tap, once, and for nothing the server makes up', async () => {
  const { s, sent, pay, look, close } = await asked(), r = await pay(15000);
  await look(r); assert.deepEqual(sent, [], 'nobody has tapped'); s.tap('T', 15000); await look(r); assert.deepEqual(sent, [], 'and what was refused once stays so');
  await look(await pay(20000, 'r2')); assert.deepEqual(sent, [], 'another amount'); const r3 = await pay(15000, 'r3'); await look(r3); await look(r3); assert.deepEqual(sent, ['r3']); await look(await pay(15000, 'r4')); assert.deepEqual(sent, ['r3'], 'one tap, one signature');
  s.tap('U', 100); await look(await pay(100, 'r5')); assert.deepEqual(sent, ['r3'], 'tapped on another trip'); s.tap('T', 100); assert.equal(s.untap('T', 100), true, 'the server said no'); await look(await pay(100, 'r6')); assert.deepEqual(sent, ['r3']);
  s.tap('T', 700); await look({ ...await pay(700, 'r7'), members: ['m2'] }); assert.deepEqual(sent, ['r3'], 'somebody else pays'); close();
});

test('a tap is used up when its payment went through without this phone', async () => {
  const { s, sent, pay, look, close } = await asked(); await look({ id: 'r0', kind: 'pay', state: 'confirmed', cents: 500, members: ['m1'] }); s.tap('T', 500);
  await look({ id: 'r0', kind: 'pay', state: 'confirmed', cents: 500, members: ['m1'] }); assert.equal(s.untap('T', 500), true, 'an older payment uses up nothing'); s.tap('T', 500);
  await look({ id: 'r1', kind: 'pay', state: 'confirmed', cents: 500, members: ['m1'] }); await look(await pay(500, 'r2')); assert.deepEqual(sent, []); close();
});

test('without a connection the same signature is sent again', async () => {
  const { s, sent, pauses, pay, look, close } = await asked(['again', 'again', 'done']); s.tap('T', 900); await look(await pay(900)); assert.deepEqual([sent, pauses], [['r1', 'r1', 'r1'], [1200, 1200]]); close();
});

test('what is no public key is no address', () => {
  for (const odd of [undefined, null, 7, '', 'AAAA', 'x'.repeat(44), {}]) assert.equal(walletAddress(odd), null);
  assert.equal(walletAddress(Buffer.alloc(32).toString('base64')), '11111111111111111111111111111111'); assert.equal(base58(new Uint8Array(32)), '11111111111111111111111111111111'); assert.equal(base58(getAddressEncoder().encode(USDC)), USDC);
});
