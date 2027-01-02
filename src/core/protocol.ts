// What phones and server say to each other.
import { MAX_PAYMENTS, mayAct, memberOf, ownCard, type Card, type Entry, type Purchase } from './ledger.ts';
export type { Card, Entry, Purchase };

export interface PublicMember {
  id: string;
  name: string;
  seat: number;
  paid: number;
  /** A companion: goes along and pays the bills. */
  goes: boolean;
  /** An example family of the demo. The story says so above them, and once somebody real has joined, every list does beside their names. */
  example?: boolean;
  /** Their part of everything the group still has, in the pot and on the cards. After the trip: 0. */
  left: number;
  /** From the pot, if the trip ended now. After the trip: as it was paid out. The same goes for the next two. */
  back: number;
  /** What they have on their card. */
  keeps: number;
  /** Their part of what is lost with cards. */
  lost: number;
  /** What they pay in with USDC comes from a key of their own phone. Otherwise the demo keeps an address for them. */
  wallet?: boolean;
}

export interface PublicCard extends Omit<Card, 'at' | 'closedAt'> {
  /** Went to it and was not spent. Of a closed card: what is lost with it. */
  left: number;
  /** How much of that belongs to the others, if the trip ended now. */
  owes: number;
  /** What the money on it was fetched for, until something was paid. */
  plan?: { cents: number; what: string; without: string[] };
  /** An answer of the card service is missing. Until it is there, nobody can pay with this card. */
  checking: boolean;
  /** Something everyone should know about this card, such as money that did not get onto it. */
  notice: string | null;
  /** The stand-in answers for this card, because there is no Vibed key or no room for another card. */
  standIn: boolean;
  /** What the server would accept right now: load and shop from its holder, freeze and lose from every companion. */
  can: Record<'load' | 'shop' | 'freeze' | 'lose', boolean>;
}

/**
 * Only of a payment by bank card: `refused`, nothing was paid. `unclear`: the payment service did not answer in time. Should it have been paid, it goes back onto the card. `stuck`: it had been paid, and giving it back did not work.
 * Only of a bank transfer: `waiting`, the account is there and the money is not. `withdrawn`: given up, by who wanted to pay or because the pot was closed first. `played`: the way back to a bank account is only acted out. And `refused`: there was no account to transfer to.
 */
export type ReceiptState = 'sending' | 'confirmed' | 'offline' | 'refused' | 'unclear' | 'stuck' | 'waiting' | 'withdrawn' | 'played';
/**
 * Where to transfer the money, and how much of it has come. One rule for too little, too much, twice and too late: exactly
 * what was said counts, once, and only before the pot is closed. Whatever else comes goes back to the account it came from.
 */
export interface Transfer { bank: string; routing: string; account: string; reference: string; came: number; /** Playing the last arrival did not work. `full`: and will not today, since the payments of the day are used up. */ trouble?: 'again' | 'full' }
/** One transfer on Solana. `members`: whom it is for: one in a payment, up to ten in a refund, and all example families together in theirs. */
export interface Receipt {
  id: string; kind: 'pay' | 'load' | 'back'; /** By bank card or bank transfer, or back there. Nothing: in test USDC, or without the network in test money. */ by?: 'card' | 'transfer'; state: ReceiptState; cents: number; members?: string[]; card?: string; signature?: string;
  /** The phone of who pays has to sign this first: the bytes of the transaction, base64. */
  toSign?: string;
  /** That phone did sign it, with a key that never left it. */
  own?: boolean;
  /** Of a bank transfer, once there is an account for it. */
  transfer?: Transfer;
  /** When it was there: on the network, or back on a bank card. */
  at?: number;
  /** When the payment service had it. */
  bankAt?: number;
}

/** The same for every phone. Nothing in it opens more than a payer may do. */
export interface TripView {
  code: string;
  name: string;
  suggested: number;
  /** Friends instead of a class: whoever pays in may do what companions do. */
  everyonePays: boolean;
  /** The trip of the demo: its companions may bring example families. */
  demo: boolean;
  members: PublicMember[];
  pot: number;
  fees: number;
  cards: PublicCard[];
  purchases: Purchase[];
  /** Everything that changed the pot, in order, each with its fee. Adds up to the pot. */
  entries: Entry[];
  receipts: Receipt[];
  settled: boolean;
  settling: boolean;
  /** Something everyone should know about the whole trip. */
  notice: string | null;
  /** What the server would accept right now from somebody who may do it: see `mayAct`. */
  can: Record<'pay' | 'take' | 'settle' | 'seed', boolean>;
  needed: number; // still missing in the pot before somebody can take a card
  back: number;
  /** People can pay in by bank card and by bank transfer here. */
  bank: boolean;
  potAddress: string | null;
  engine: 'sandbox' | 'local'; // local: the stand-in answers for at least one card
  chain: 'devnet' | 'off';
}

/** How the code of a trip looks: no letters or digits that are easily mixed up. */
export const CODE_LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const TRIP_CODE = new RegExp(`^[${CODE_LETTERS}]{8}$`);

export type Action =
  | { do: 'sign'; receipt: string; signature: string } // one's own payment, with the key on one's own phone
  | { do: 'pay'; cents: number; /** With a test bank card or by bank transfer, instead of test money from the demo. */ by?: 'card' | 'transfer' }
  | { do: 'arrive'; receipt: string; cents: number } // one's own bank transfer: plays that this much arrives at the bank
  | { do: 'withdraw'; receipt: string } // one's own bank transfer: it will not come
  // All of these only for companions, or on a trip where everyone pays for whoever has paid in.
  | { do: 'take' } // a card of one's own
  | { do: 'load'; cents: number; /** What it is for, and who is not part of it: known again when the page is opened anew before paying. */ what?: string; without?: string[] } // the bill: what is missing for it goes from the pot to one's own card
  | { do: 'shop'; merchant: string; cents: number; /** Who is not part of this bill. */ without?: string[] } // with one's own card
  | { do: 'freeze'; card: string; on: boolean }
  | { do: 'lose'; card: string } // for good
  | { do: 'settle' }
  | { do: 'seed'; families: number; cents: number }; // the demo, once: example families, each of them has paid in `cents`

/** Somebody else froze it because this phone was gone: whoever holds it now cannot undo that. */
export const mayUnfreeze = (c: { holder: string; frozen: boolean; frozenBy?: string }, id: string) => !c.frozen || c.holder !== id || !c.frozenBy || c.frozenBy === id;

/**
 * What this person can do right now: exactly what the server accepts from them, up to the amount.
 * load, shop, freeze and lose are about their own card; for the card of somebody else see its `can`.
 */
export function offered(v: TripView, id: string): Record<Exclude<Action['do'], 'sign' | 'arrive' | 'withdraw'>, boolean> {
  const me = memberOf(v, id), may = mayAct(v, me), own = ownCard(v, id), mine = v.receipts.filter((r) => r.kind === 'pay' && r.members?.[0] === id);
  const card = (what: keyof PublicCard['can']) => !!own?.can[what]; // whoever has one may
  return {
    pay: v.can.pay && mine.length < MAX_PAYMENTS && !mine.some((r) => r.state === 'sending' || r.state === 'waiting'),
    take: may && v.can.take && !own,
    load: card('load'), shop: card('shop'), freeze: card('freeze') && mayUnfreeze(own!, id), lose: card('lose'),
    settle: may && v.can.settle, seed: may && v.can.seed,
  };
}

/** What this server is connected to, so the page never claims more than is true. */
export interface Status { engine: TripView['engine']; chain: TripView['chain']; bank: 'test' | 'off' }
/** `key` makes whoever joins with it a companion. Only who starts the trip and the companions get to see it. */
export interface Created { code: string; key: string }
export interface Joined { code: string; member: string; token: string; goes: boolean; key?: string }
export interface ApiError { error: { code: string; message: string } }

export const NAME_MAX = 16;
export const TRIP_MAX = 28;
/** Letters, digits, spaces and light punctuation only; collapses white space. */
export const cleanName = (raw: unknown, max: number): string =>
  typeof raw === 'string' ? raw.normalize('NFC').replace(/[^\p{L}\p{N}\p{M} .,'’&-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';
