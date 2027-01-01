// Paying in by bank card, through the test mode of Stripe. No card number ever comes near us or the phone: each payment
// uses one of Stripe's own test cards. Only test keys are accepted, and an answer about real money is never believed.
//
// Each payment has a name, and `turn` counts how often that name was answered with a fault of the service. Whatever is asked
// under the same name and turn happens once, however often it is asked. A new turn is only for what was looked for and not found.

/** `maybe`: it may have worked all the same. `temporary`: worth another try soon. `kept`: a fault of the service that it will repeat under the same name and turn for good. `failed`: it is certain that it did not work, whatever was asked before. */
export class BankError extends Error {
  status: number; code: string; kept: boolean;
  constructor(status: number, code: string, kept = false) { super(`${status} ${code}`); this.status = status; this.code = code; this.kept = kept; }
  get maybe() { return this.status === 0 || this.status >= 500; }
  get failed() { return this.code === 'FAILED'; }
  get temporary() { return this.maybe || this.status === 409 || this.status === 429; }
}

export interface Bank {
  /** The payment that was made, or null: the card was refused, and that is final. Everything else throws. */
  pay(name: string, cents: number, turn: number): Promise<string | null>;
  /** The payment that was made under this name since then, or null: there is none by now. */
  find(name: string, cents: number, since: number): Promise<string | null>;
  /** Back onto the card, once. Done when it returns. */
  refund(name: string, payment: string, cents: number, turn: number, /** An earlier try may have worked. */ maybe: boolean): Promise<void>;
}
const under = (name: string, turn: number) => (turn ? `${name}-${turn}` : name);

/** Stripe's test card that always pays: 4242 4242 4242 4242. */
const TEST_CARD = 'pm_card_visa';
/** In this version a payment names the way it can be paid. Later ones only know what is set in the dashboard, which a sandbox without an account does not have. */
const VERSION = '2025-09-30.clover';
/** Longer than this nobody waits: it is asked again. */
const PATIENCE = 6000;

interface Payment { id?: string; status?: string; livemode?: boolean; currency?: string; amount_received?: number; metadata?: { ref?: string } }
interface Refund { status?: string; amount?: number; currency?: string; metadata?: { ref?: string } }
interface Listed<T> { data?: T[]; has_more?: boolean }

export class Stripe implements Bank {
  private key: string; private fetcher: typeof fetch;
  constructor(key: string, fetcher: typeof fetch = (...a) => fetch(...a)) {
    if (!/^(sk|rk|rkcs)_test_/.test(key)) throw new BankError(400, 'LIVE');
    this.key = key; this.fetcher = fetcher;
  }

  private async call<T>(path: string, fields?: Record<string, string>, name?: string): Promise<T> {
    let res: Response, json: (T & { livemode?: boolean; error?: { code?: string; type?: string } }) | null;
    try {
      res = await this.fetcher(`https://api.stripe.com/v1/${path}`, {
        method: fields ? 'POST' : 'GET', signal: AbortSignal.timeout(PATIENCE), body: fields && new URLSearchParams(fields).toString(),
        headers: { Authorization: `Bearer ${this.key}`, 'Stripe-Version': VERSION, ...(fields ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}), ...(name ? { 'Idempotency-Key': name } : {}) },
      });
      json = await res.json().catch(() => null) as typeof json;
    } catch { throw new BankError(0, 'NO_ANSWER'); }
    if (json?.livemode === true) throw new BankError(400, 'LIVE');
    if (!res.ok) throw new BankError(res.status, json?.error?.code ?? json?.error?.type ?? 'HTTP', !!name && res.status >= 500);
    if (!json) throw new BankError(0, 'NO_ANSWER');
    return json;
  }

  /** Paid, with test money, and exactly that much. */
  private made(p: Payment, cents: number): string {
    if (p.id && p.status === 'succeeded' && p.livemode === false && p.currency === 'usd' && p.amount_received === cents) return p.id;
    throw new BankError(0, `STATUS_${p.status}`);
  }

  async pay(name: string, cents: number, turn: number): Promise<string | null> {
    try {
      return this.made(await this.call<Payment>('payment_intents', { amount: String(cents), currency: 'usd', 'payment_method_types[]': 'card', payment_method: TEST_CARD, confirm: 'true', description: 'Potluck Card, test money', 'metadata[ref]': name }, under(name, turn)), cents);
    } catch (e) { if (e instanceof BankError && e.status === 402) return null; throw e; }
  }

  async find(name: string, cents: number, since: number): Promise<string | null> {
    const { data = [], has_more } = await this.call<Listed<Payment>>(`payment_intents?limit=100&created[gte]=${Math.floor(since / 1000) - 60}`), mine = data.find((p) => p.metadata?.ref === name);
    if (!mine && has_more) throw new BankError(0, 'TOO_MANY');
    return !mine || mine.status === 'requires_payment_method' || mine.status === 'canceled' ? null : this.made(mine, cents);
  }

  async refund(name: string, payment: string, cents: number, turn: number, maybe: boolean): Promise<void> {
    const before = maybe ? (await this.call<Listed<Refund>>(`refunds?payment_intent=${encodeURIComponent(payment)}&limit=20`)).data?.find((r) => r.metadata?.ref === name) : undefined;
    const is = before ?? await this.call<Refund>('refunds', { payment_intent: payment, amount: String(cents), 'metadata[ref]': name }, under(name, turn));
    if (is.status === 'succeeded' && is.amount === cents && is.currency === 'usd') return;
    throw new BankError(0, is.status === 'failed' || is.status === 'canceled' ? 'FAILED' : `STATUS_${is.status}`);
  }
}
