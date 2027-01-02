// Looking a payment up in the public ledger: what counts as found, and that an answer is never made more of than it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookUp, read } from '../web/src/lookup.ts';

const MINT = '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU', balance = (owner: string, amount: string, accountIndex = 1, mint = MINT) => ({ accountIndex, mint, owner, uiTokenAmount: { amount } }), memo = (parsed: unknown) => ({ instructions: [{ program: 'spl-token', parsed: {} }, { program: 'spl-memo', parsed }] });
const entry = (o: object = {}) => ({ blockTime: 1_800_000_000, meta: { err: null, preTokenBalances: [balance('bank', '9000000', 2), balance('pot', '5000')], postTokenBalances: [balance('bank', '8640000', 2), balance('pot', '365000')] }, transaction: { message: memo('Potluck Card d5d5b7cf/r27: 24 example families chip in $3600.00') }, ...o });
/** An entry to the network that answers from a list, by commitment. */
const door = (answers: Record<string, unknown>, asked: string[] = []) => (async (url: string, o: { body: string }) => { const { method, params } = JSON.parse(o.body), host = new URL(url).host, a = answers[`${host} ${params[1].commitment}`] ?? answers[params[1].commitment]; asked.push(`${host} ${params[1].commitment} ${method}`); if (a instanceof Error) throw a; return a instanceof Response ? a.clone() : Response.json({ result: a === undefined ? null : a }); }) as unknown as typeof fetch;

test('what moved is read from the balance of the pot, with its sign, its note and its time', () => {
  assert.deepEqual(read(entry(), 'pot', true), { moved: 360000, note: '24 example families chip in $3600.00', at: 1_800_000_000_000, final: true });
  const out = { err: null, preTokenBalances: [balance('pot', '365000')], postTokenBalances: [balance('pot', '128150'), balance('bank', '1', 2)] }; assert.equal(read(entry({ meta: out }), 'pot', true)!.moved, -236850); assert.equal(read(entry({ meta: { err: null, postTokenBalances: [balance('pot', '100')] } }), 'pot', false)!.moved, 100, 'the first one: there was nothing before');
  assert.equal(read(entry({ blockTime: null, transaction: { message: memo({ strange: 1 }) } }), 'pot', true)!.note, ''); assert.equal(read(entry({ blockTime: null }), 'pot', true)!.at, null);
});

test('an entry that failed, is not about this pot, or cannot be read is none', () => {
  for (const x of [null, entry({ meta: null }), entry({ meta: { ...entry().meta, err: { InstructionError: [0, 'x'] } } }), entry({ meta: { err: null } }), entry({ meta: { err: null, preTokenBalances: [balance('pot', '5')], postTokenBalances: [balance('pot', '5')] } }), entry({ meta: { err: null, preTokenBalances: [balance('pot', '5')], postTokenBalances: [{ accountIndex: 1, owner: 'pot', mint: MINT }] } }), entry({ meta: { err: null, postTokenBalances: [balance('pot', '360000', 1, 'a coin of somebody')] } })]) assert.equal(read(x as never, 'pot', true), null); assert.equal(read(entry(), 'another pot', true), null);
});

test('for good only when it is, missing only when somebody has answered, and the second door is tried', async () => {
  const look = (answers: Record<string, unknown>, asked?: string[]) => lookUp('sig', 'pot', door(answers, asked)); assert.equal((await look({ finalized: entry() }) as { final: boolean }).final, true); assert.equal((await look({ confirmed: entry() }) as { final: boolean }).final, false); assert.equal(await look({}), 'missing');
  for (const broken of [new Error('offline'), new Response('no', { status: 429 }), new Response('<html>'), Response.json({ error: { code: -32005 } })]) { assert.equal(await look({ finalized: broken, confirmed: broken }), 'away'); const asked: string[] = []; const x = await look({ 'api.devnet.solana.com finalized': broken, 'rpc.magicblock.app finalized': entry() }, asked); assert.equal((x as { moved: number }).moved, 360000); assert.deepEqual(asked, ['api.devnet.solana.com finalized getTransaction', 'rpc.magicblock.app finalized getTransaction']); }
});
