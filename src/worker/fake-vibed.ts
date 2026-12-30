// A stand-in for the sandbox: same shapes, in memory of the trip. Used by the tests and
// when no test key is set; the page then says so.
import { VibedError, type Vibed, type VibedCard, type VibedPayment } from './vibed.ts';

export interface FakeState { n: number; payments: Record<string, VibedPayment & { kind: 'card' | 'topup' }>; cards: Record<string, VibedCard & { balance_usd: number; frozen: boolean }>; seen: Record<string, unknown> }
export const emptyFake = (): FakeState => ({ n: 0, payments: {}, cards: {}, seen: {} });

type Surface = Pick<Vibed, 'payForCard' | 'payForLoad' | 'payment' | 'card' | 'freeze' | 'simulatePaid' | 'simulateActivate' | 'simulatePurchase'>;

export class FakeVibed implements Surface {
  state: FakeState;
  constructor(state: FakeState) { this.state = state; }
  private once<T>(key: string, make: () => T): T {
    if (!(key in this.state.seen)) this.state.seen[key] = make();
    return structuredClone(this.state.seen[key]) as T;
  }
  private need(id: string) { const c = this.state.cards[id]; if (!c) throw new VibedError(404, 'CARD_NOT_FOUND', 'No such card'); return c; }
  private newPayment(kind: 'card' | 'topup', cents: number, card: string | null): VibedPayment {
    const id = `local_pay_${++this.state.n}`;
    this.state.payments[id] = { id, kind, status: 'waiting', amount_usd: cents / 100, card_id: card };
    return { ...this.state.payments[id] };
  }
  async payForCard(cents: number, _ref: string, _label: string, _phone: string, key: string) { return this.once(key, () => this.newPayment('card', cents, null)); }
  async payForLoad(card: string, cents: number, _ref: string, key: string) { this.need(card); return this.once(key, () => this.newPayment('topup', cents, card)); }
  async payment(id: string) { const p = this.state.payments[id]; if (!p) throw new VibedError(404, 'PAYMENT_NOT_FOUND', 'No such payment'); return { ...p }; }
  async simulatePaid(id: string, _key: string) {
    const p = this.state.payments[id];
    if (!p) throw new VibedError(404, 'PAYMENT_NOT_FOUND', 'No such payment');
    if (p.status === 'waiting') {
      p.status = 'completed';
      if (p.kind === 'card') {
        const card = `local_card_${++this.state.n}`;
        this.state.cards[card] = { id: card, status: 'active', last4: '4242', balance_usd: p.amount_usd, frozen: false, activation_pending: true };
        p.card_id = card;
      } else this.need(p.card_id!).balance_usd += p.amount_usd;
    }
    return { ...p };
  }
  async simulateActivate(id: string, _key: string) { this.need(id).activation_pending = false; return {}; }
  async card(id: string) { return { ...this.need(id) }; }
  async freeze(id: string, on: boolean, _key: string) { this.need(id).frozen = on; return { id, status: on ? 'frozen' : 'active' }; }
  async simulatePurchase(id: string, cents: number, merchant: string, approved: boolean, key: string) {
    const c = this.need(id);
    return this.once(key, () => {
      if (approved) c.balance_usd = Math.round(c.balance_usd * 100 - cents) / 100;
      return { transaction: { id: `local_tx_${++this.state.n}`, description: merchant, amount_usd: -cents / 100, status: approved ? 'success' : 'failed' } };
    });
  }
}
