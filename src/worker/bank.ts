// Paying in by bank card and by bank transfer, through the test mode of Stripe. No card number ever comes near us or the phone: each payment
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

/** An account that belongs to one transfer only. `who`: the customer it was made for, `payment`: what it is meant to pay. */
export interface Account { who: string; payment: string; bank: string; routing: string; account: string; reference: string }

export interface Bank {
  /** The payment that was made, or null: the card was refused, and that is final. Everything else throws. */
  pay(name: string, cents: number, turn: number): Promise<string | null>;
  /** The payment that was made under this name since then, or null: there is none by now. */
  find(name: string, cents: number, since: number): Promise<string | null>;
  /** Back onto the card, once. Done when it returns. */
  refund(name: string, payment: string, cents: number, turn: number, /** An earlier try may have worked. */ maybe: boolean): Promise<void>;
  /** An account to transfer this much to. Nothing is paid by that. */
  open(name: string, cents: number, turn: number): Promise<Account>;
  /** Test mode only: this much arrives there, once for each name and turn. */
  arrive(name: string, who: string, cents: number, turn: number): Promise<void>;
  /** What has arrived there in all. */
  came(who: string): Promise<number>;
  /** Nobody waits for that transfer any more. */
  close(payment: string): Promise<void>;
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
interface Opened { id?: string; livemode?: boolean; next_action?: { display_bank_transfer_instructions?: { reference?: string; financial_addresses?: { type?: string; aba?: { bank_name?: string; routing_number?: string; account_number?: string } }[] } } | null }
interface Cash { type?: string; net_amount?: number; currency?: string; livemode?: boolean }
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

  async open(name: string, cents: number, turn: number): Promise<Account> {
    // Nobody is asked who they are, so who sends a test transfer is an example.
    const who = (await this.call<{ id?: string }>('customers', { name: 'Example person', 'metadata[ref]': name }, `${under(name, turn)}-who`)).id;
    if (!who) throw new BankError(0, 'NO_CUSTOMER');
    const way = 'payment_method_options[customer_balance]', p = await this.call<Opened>('payment_intents', { amount: String(cents), currency: 'usd', customer: who, 'payment_method_types[]': 'customer_balance', 'payment_method_data[type]': 'customer_balance', [`${way}[funding_type]`]: 'bank_transfer', [`${way}[bank_transfer][type]`]: 'us_bank_transfer', confirm: 'true', description: 'Potluck Card, test money', 'metadata[ref]': name }, under(name, turn));
    const to = p.next_action?.display_bank_transfer_instructions, aba = to?.financial_addresses?.find((a) => a.type === 'aba')?.aba;
    if (!p.id || p.livemode !== false || !to?.reference || !aba?.account_number || !aba.routing_number) throw new BankError(0, 'NO_ACCOUNT');
    return { who, payment: p.id, bank: aba.bank_name ?? '', routing: aba.routing_number, account: aba.account_number, reference: to.reference };
  }

  async arrive(name: string, who: string, cents: number, turn: number): Promise<void> {
    const c = await this.call<Cash>(`test_helpers/customers/${encodeURIComponent(who)}/fund_cash_balance`, { amount: String(cents), currency: 'usd' }, under(name, turn));
    if (c.type !== 'funded' || c.net_amount !== cents || c.currency !== 'usd' || c.livemode !== false) throw new BankError(0, 'NOT_THAT');
  }

  async came(who: string): Promise<number> {
    const { data = [], has_more } = await this.call<Listed<Cash>>(`customers/${encodeURIComponent(who)}/cash_balance_transactions?limit=100`);
    if (has_more) throw new BankError(0, 'TOO_MANY');
    return data.reduce((sum, c) => sum + (c.type === 'funded' && c.currency === 'usd' && c.livemode === false ? c.net_amount ?? 0 : 0), 0);
  }

  async close(payment: string): Promise<void> { await this.call(`payment_intents/${encodeURIComponent(payment)}/cancel`, {}); }
}
