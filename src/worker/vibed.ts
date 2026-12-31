// Client for the Vibed Cards API. Sandbox only: it refuses any key that is not a test key.
import { TRIP_CODE } from '../core/protocol.ts';

export interface VibedCard { id: string; status: string; last4?: string; balance_usd?: number; frozen?: boolean; activation_pending?: boolean; livemode?: boolean }
export interface VibedPayment { id: string; status: string; card_id?: string | null; amount_usd: number; price_usd?: number; pay_amount?: number; pay_address?: string; error?: string }
export interface VibedTx { id: string; description: string; amount_usd: number; type: string; status: string; decline_reason?: string | null; date?: string }

/** What card.transaction carries. It names no id of the payment, and its amount has no sign. */
export interface News { card_id: string; client_ref: string; amount_usd: number; currency: string; is_credit: boolean; status: string; decline_reason: string | null; merchant: string }
/** Anything not declined holds money on the card, also while it is pending. */
export const went = (status: string) => !['declined', 'failed', 'reversed'].includes(status);

export class VibedError extends Error {
  status: number; code: string; retryAfter: number;
  constructor(status: number, code: string, message: string, retryAfter = 0) { super(message); this.status = status; this.code = code; this.retryAfter = retryAfter; }
  /** Worth another try with the same Idempotency-Key. */
  get temporary() { return this.status === 429 || this.status >= 500 || this.status === 0 || this.code === 'CARD_NOT_ACTIVE'; }
  /** No room for another card. The API has no code for it, so this sentence is the only sign. */
  get full() { return this.status === 400 && /holds up to \d+ open cards/i.test(this.message); }
}

/** Something answered as if this were real money. Never retried. */
export class LiveModeError extends Error {}

const usd = (cents: number) => cents / 100;
export const cents = (dollars: number) => Math.round(dollars * 100);

export class Vibed {
  private key: string; private base: string; private fetcher: typeof fetch;
  constructor(key: string, base = 'https://vibed.cards/api/v1', fetcher: typeof fetch = (...a) => fetch(...a)) {
    if (!key.startsWith('vbd_test_')) throw new LiveModeError('Only a vbd_test_ key may be used here.');
    this.key = key; this.base = base; this.fetcher = fetcher;
  }

  private async call<T>(method: string, path: string, body?: unknown, idempotencyKey?: string): Promise<T> {
    let res: Response;
    try {
      res = await this.fetcher(this.base + path, {
        method,
        headers: { Authorization: `Bearer ${this.key}`, ...(body ? { 'Content-Type': 'application/json' } : {}), ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch (e) { throw new VibedError(0, 'NETWORK', String(e)); }
    const text = await res.text().catch(() => '');
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* not JSON: handled as an error below */ }
    if (/"livemode"\s*:\s*true/.test(text)) throw new LiveModeError('Got a live answer. This app is for the sandbox only.');
    if (!res.ok) throw new VibedError(res.status, json?.error?.code ?? 'HTTP_' + res.status, json?.error?.message ?? 'Request failed', Number(res.headers.get('Retry-After')) || 0);
    if (json === null) throw new VibedError(502, 'BAD_ANSWER', 'The answer could not be read');
    return json as T;
  }

  /** A payment link for a new card with its first load. It pays for itself, no prepaid balance needed. */
  payForCard(amount: number, ref: string, label: string, phone: string, key: string) {
    return this.call<VibedPayment>('POST', '/payments', { type: 'card', card_type: 'standard', amount_usd: usd(amount), client_ref: ref, name: label.slice(0, 50), phone }, key);
  }
  payForLoad(cardId: string, amount: number, ref: string, key: string) {
    return this.call<VibedPayment>('POST', '/payments', { type: 'topup', card_id: cardId, amount_usd: usd(amount), client_ref: ref }, key);
  }
  payment(id: string) { return this.call<VibedPayment>('GET', `/payments/${encodeURIComponent(id)}`); }
  /** An old copy is no answer: while the card system is busy it may send its last known state. */
  async card(id: string) {
    const card = await this.call<VibedCard & { balance_as_of?: string }>('GET', `/cards/${encodeURIComponent(id)}`);
    if (card.balance_as_of) throw new VibedError(503, 'STALE', 'Only an old balance is available');
    return card as VibedCard;
  }
  async transactions(id: string) {
    const list = await this.call<{ data: VibedTx[]; stale?: boolean }>('GET', `/cards/${encodeURIComponent(id)}/transactions`);
    if (list.stale) throw new VibedError(503, 'STALE', 'Only an old list is available');
    return list.data;
  }
  async freeze(id: string, on: boolean, key: string) {
    const answer = await this.call<{ id: string; status: string }>('POST', `/cards/${encodeURIComponent(id)}/${on ? 'freeze' : 'unfreeze'}`, undefined, key);
    if (answer.status !== 'frozen' && answer.status !== 'active') throw new VibedError(502, 'BAD_ANSWER', 'The answer does not say what happened');
    return answer;
  }

  // Sandbox only: what the outside world would do.
  simulatePaid(id: string, key: string) { return this.call<VibedPayment>('POST', `/sandbox/payments/${encodeURIComponent(id)}/pay`, undefined, key); }
  simulateActivate(id: string, key: string) { return this.call<VibedCard>('POST', `/sandbox/cards/${encodeURIComponent(id)}/activate`, undefined, key); }
  /**
   * Someone pays with the card. Whether it goes through is up to the sandbox: it declines a
   * frozen card and a purchase above the balance. It does not honour an Idempotency-Key here,
   * so after a lost answer look at transactions() instead of asking again.
   */
  async simulatePurchase(id: string, amount: number, merchant: string) {
    const answer = await this.call<{ transaction: VibedTx; balance_usd: number }>('POST', `/sandbox/cards/${encodeURIComponent(id)}/transactions`, { amount_usd: usd(amount), merchant, outcome: 'approved' });
    if (!answer.transaction?.id || typeof answer.balance_usd !== 'number') throw new VibedError(502, 'BAD_ANSWER', 'The answer does not say what happened');
    return answer;
  }
}

/** Checks X-Vibed-Signature: hex HMAC-SHA256 of the raw body. */
export async function validSignature(secret: string, raw: string, signature: string | null): Promise<boolean> {
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const bytes = Uint8Array.from(signature.match(/../g)!, (h) => parseInt(h, 16));
  return crypto.subtle.verify('HMAC', key, bytes, new TextEncoder().encode(raw));
}
/**
 * News from Vibed, checked and passed on to its trip. Returns the status to answer with, and never
 * waits for the trip: Vibed holds a purchase back until its news is answered, and the trip takes the
 * news only when that purchase is through. Each would wait for the other until one of them gives up.
 * News that does not get through is lost, and only logged: Vibed has its answer by then. The trip
 * knows its own purchases without it, and looks at the card before it says anything about it.
 */
export async function takeNews(secret: string | undefined, raw: string, signature: string | null, tell: (code: string, data: unknown) => Promise<unknown>, later: (work: Promise<unknown>) => void, log: (text: string) => void = () => {}): Promise<200 | 400 | 401> {
  if (!secret || !(await validSignature(secret, raw, signature))) return 401;
  let event: any;
  try { event = JSON.parse(raw); } catch { return 400; }
  const code = String(event?.data?.client_ref ?? '');
  if (event?.livemode === false && event?.type === 'card.transaction' && TRIP_CODE.test(code)) later(tell(code, event.data).catch((e) => log(`news was lost: ${e instanceof Error ? e.message : e}`)));
  return 200;
}
