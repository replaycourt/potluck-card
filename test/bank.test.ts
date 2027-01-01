import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BankError, Stripe } from '../src/worker/bank.ts';

const KEY = 'sk_test_x', good = (more = {}) => ({ id: 'pi_1', status: 'succeeded', livemode: false, currency: 'usd', amount_received: 3000, metadata: { ref: 'n1' }, ...more });
/** Answers in order; what was asked is kept. */
function stripe(...answers: ([number, unknown] | 'silence')[]) {
  const asked: { url: string; method: string; name?: string; body: Record<string, string> }[] = [];
  const s = new Stripe(KEY, (async (url: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>; asked.push({ url: url.replace('https://api.stripe.com/v1/', ''), method: init.method!, name: headers['Idempotency-Key'], body: Object.fromEntries(new URLSearchParams(init.body as string)) });
    const a = answers.shift()!; if (a === 'silence') throw new Error('timeout'); return new Response(JSON.stringify(a[1]), { status: a[0] });
  }) as typeof fetch);
  return { s, asked };
}
const thrown = async (work: Promise<unknown>) => { try { await work; } catch (e) { assert.ok(e instanceof BankError); return [e.status, e.maybe, e.temporary]; } return 'nothing'; };

test('only test keys, and an answer about real money is never believed', async () => {
  for (const key of ['sk_live_x', 'rk_live_x', 'pk_test_x', '']) assert.throws(() => new Stripe(key), /LIVE/);
  for (const live of [good({ livemode: true }), { livemode: true, error: { code: 'x' } }]) assert.deepEqual(await thrown(stripe([200, live]).s.pay('n1', 3000, 0)), [400, false, false]);
});

test('a payment uses the test card of the payment service and its own name, and counts only when exactly that much was paid', async () => {
  const { s, asked } = stripe([200, good()]); assert.equal(await s.pay('n1', 3000, 0), 'pi_1');
  assert.deepEqual([asked[0].method, asked[0].url, asked[0].name, asked[0].body.payment_method, asked[0].body.amount, asked[0].body.currency, asked[0].body.confirm, asked[0].body['metadata[ref]']], ['POST', 'payment_intents', 'n1', 'pm_card_visa', '3000', 'usd', 'true', 'n1']);
  for (const other of [{ amount_received: 2999 }, { currency: 'eur' }, { status: 'processing' }, { livemode: undefined }]) assert.deepEqual(await thrown(stripe([200, good(other)]).s.pay('n1', 3000, 0)), [0, true, true], JSON.stringify(other));
});

test('only a refused card is a clear no. What may have worked says so', async () => {
  assert.equal(await stripe([402, { error: { code: 'card_declined' } }]).s.pay('n1', 3000, 0), null);
  for (const [status, maybe, temporary] of [[401, false, false], [400, false, false], [409, false, true], [429, false, true], [500, true, true], [503, true, true]] as const) assert.deepEqual(await thrown(stripe([status, { error: {} }]).s.pay('n1', 3000, 0)), [status, maybe, temporary]);
  assert.deepEqual(await thrown(stripe('silence').s.pay('n1', 3000, 0)), [0, true, true]);
});

test('a payment is found again by its name', async () => {
  const other = good({ id: 'pi_2', metadata: { ref: 'n2' } }), find = (...a: [number, unknown][]) => stripe(...a).s.find('n1', 3000, 120_000);
  assert.equal(await find([200, { data: [other, good()], has_more: true }]), 'pi_1'); assert.equal(await find([200, { data: [other] }]), null); assert.equal(await find([200, { data: [good({ status: 'requires_payment_method', amount_received: 0 })] }]), null);
  assert.deepEqual(await thrown(find([200, { data: [other], has_more: true }])), [0, true, true], 'not seen everything'); assert.deepEqual(await thrown(find([200, { data: [good({ status: 'processing' })] }])), [0, true, true]);
  const { s, asked } = stripe([200, { data: [] }]); await s.find('n1', 3000, 120_000); assert.deepEqual([asked[0].method, asked[0].url], ['GET', 'payment_intents?limit=100&created[gte]=60']);
});

const gone = (more = {}) => ({ status: 'succeeded', amount: 1185, currency: 'usd', metadata: { ref: 'b1' }, ...more });
test('money goes back once: after a lost answer it looks first', async () => {
  const first = stripe([200, gone()]); await first.s.refund('b1', 'pi_1', 1185, 0, false); assert.deepEqual(first.asked.map((a) => [a.method, a.url, a.name, a.body.amount]), [['POST', 'refunds', 'b1', '1185']]);
  const there = stripe([200, { data: [gone()] }]); await there.s.refund('b1', 'pi_1', 1185, 0, true); assert.equal(there.asked.length, 1, 'it was there already');
  const not = stripe([200, { data: [gone({ metadata: { ref: 'b0' } })] }], [200, gone()]); await not.s.refund('b1', 'pi_1', 1185, 2, true); assert.deepEqual(not.asked.map((a) => [a.method, a.name]), [['GET', undefined], ['POST', 'b1-2']]);
});

test('money is only back when the payment service says so', async () => {
  const back = (...a: [number, unknown][]) => stripe(...a).s.refund('b1', 'pi_1', 1185, 0, a.length > 1 || 'data' in (a[0][1] as object)), failed = async (work: Promise<void>) => { try { await work; } catch (e) { return (e as BankError).failed; } return 'nothing'; };
  for (const other of [{ status: 'pending' }, { amount: 1184 }, { currency: 'eur' }, { status: undefined }]) assert.deepEqual(await thrown(back([200, gone(other)])), [0, true, true], JSON.stringify(other));
  for (const status of ['failed', 'canceled']) { assert.equal(await failed(back([200, gone({ status })])), true); assert.equal(await failed(back([200, { data: [gone({ status })] }])), true, 'also when it is found later'); }
});

test('a fault of the service is repeated under the same name: only a question of our own gets another turn', async () => {
  const kept = async (work: Promise<unknown>) => { try { await work; } catch (e) { return (e as BankError).kept; } return 'nothing'; };
  assert.equal(await kept(stripe([500, {}]).s.pay('n1', 3000, 0)), true); assert.equal(await kept(stripe([500, {}]).s.refund('b1', 'pi_1', 1185, 0, false)), true);
  assert.equal(await kept(stripe([500, {}]).s.find('n1', 3000, 0)), false, 'looking says nothing about the payment'); assert.equal(await kept(stripe([500, {}]).s.refund('b1', 'pi_1', 1185, 0, true)), false); assert.equal(await kept(stripe('silence').s.pay('n1', 3000, 0)), false);
  const { s, asked } = stripe([200, good()]); await s.pay('n1', 3000, 3); assert.deepEqual([asked[0].name, asked[0].body['metadata[ref]']], ['n1-3', 'n1'], 'found by the same name all the same');
});

const aba = (more = {}) => ({ type: 'aba', aba: { bank_name: 'US Test Bank', routing_number: '999999999', account_number: '111', ...more } }), opened = (more = {}, to = {}) => ({ id: 'pi_1', status: 'requires_action', livemode: false, next_action: { display_bank_transfer_instructions: { reference: 'REF1', financial_addresses: [{ type: 'swift' }, aba()], ...to } }, ...more });

test('an account for a transfer: one customer and one payment for each name, and nobody is asked who they are', async () => {
  const { s, asked } = stripe([200, { id: 'cus_1', livemode: false }], [200, opened()]); assert.deepEqual(await s.open('n1', 3000, 0), { who: 'cus_1', payment: 'pi_1', bank: 'US Test Bank', routing: '999999999', account: '111', reference: 'REF1' });
  assert.deepEqual(asked.map((a) => [a.method, a.url, a.name]), [['POST', 'customers', 'n1-who'], ['POST', 'payment_intents', 'n1']]); assert.deepEqual([asked[0].body.name, asked[0].body.email, asked[1].body.customer, asked[1].body.amount, asked[1].body['payment_method_types[]'], asked[1].body.payment_method], ['Example person', undefined, 'cus_1', '3000', 'customer_balance', undefined]);
  const again = stripe([200, { id: 'cus_2' }], [200, opened()]); await again.s.open('n1', 3000, 2); assert.deepEqual(again.asked.map((a) => a.name), ['n1-2-who', 'n1-2'], 'a new turn is a new account');
  for (const no of [opened({}, { reference: undefined }), opened({}, { financial_addresses: [{ type: 'swift' }] }), opened({}, { financial_addresses: [aba({ account_number: undefined })] }), opened({ livemode: undefined }), opened({ next_action: null })]) assert.deepEqual(await thrown(stripe([200, { id: 'cus_1' }], [200, no]).s.open('n1', 3000, 0)), [0, true, true], JSON.stringify(no));
  assert.deepEqual(await thrown(stripe([200, { livemode: false }]).s.open('n1', 3000, 0)), [0, true, true]); assert.deepEqual(await thrown(stripe([400, { error: { code: 'payment_method_unactivated' } }]).s.open('n1', 3000, 0)), [400, false, false]);
});

test('what arrives on such an account: played once for each name, and counted only when it is test money in dollars', async () => {
  const cash = (more = {}) => ({ type: 'funded', net_amount: 1000, currency: 'usd', livemode: false, ...more }), { s, asked } = stripe([200, cash()]); await s.arrive('n1-in-1', 'cus_1', 1000, 0); assert.deepEqual([asked[0].method, asked[0].url, asked[0].name, asked[0].body.amount], ['POST', 'test_helpers/customers/cus_1/fund_cash_balance', 'n1-in-1', '1000']);
  for (const other of [{ net_amount: 900 }, { currency: 'eur' }, { type: 'adjusted_for_overdraft' }, { livemode: undefined }]) assert.deepEqual(await thrown(stripe([200, cash(other)]).s.arrive('n', 'c', 1000, 0)), [0, true, true], JSON.stringify(other));
  const all = stripe([200, { data: [cash(), cash({ net_amount: 500 }), cash({ type: 'applied_to_payment', net_amount: -1500 }), cash({ currency: 'eur' }), cash({ livemode: undefined })] }]); assert.equal(await all.s.came('cus_1'), 1500); assert.deepEqual([all.asked[0].method, all.asked[0].url], ['GET', 'customers/cus_1/cash_balance_transactions?limit=100']);
  assert.deepEqual(await thrown(stripe([200, { data: [], has_more: true }]).s.came('c')), [0, true, true]); const off = stripe([200, { id: 'pi_1', status: 'canceled' }]); await off.s.close('pi_1'); assert.deepEqual([off.asked[0].method, off.asked[0].url], ['POST', 'payment_intents/pi_1/cancel']);
});
