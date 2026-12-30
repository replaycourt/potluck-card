// What phones and server say to each other.
import type { Card, Purchase, Scope } from './ledger.ts';
export type { Card, Purchase, Scope };

export interface PublicMember { id: string; name: string; seat: number; paid: number; /** From the pot, if the trip ended now. */ back: number; /** Their part of everything the group still has, pot and card. After the trip: of what stayed on the card. */ left: number }
export type ReceiptState = 'sending' | 'confirmed' | 'offline';
export interface Receipt { id: string; kind: 'pay' | 'load' | 'back'; state: ReceiptState; cents: number; member?: string; signature?: string }

export interface TripView {
  code: string;
  name: string;
  limit: number;
  suggested: number;
  members: PublicMember[];
  pot: number;
  fees: number;
  card: Card;
  purchases: Purchase[];
  receipts: Receipt[];
  lastDay: boolean;
  settled: boolean;
  settling: boolean;
  /** Something everyone should know, such as a card that could not be made. */
  notice: string | null;
  /** The card is lost, and what was on it with it. The pot is not. */
  cardGone: boolean;
  /** An answer of the card service is missing. Until it is there, nobody can pay. */
  checking: boolean;
  /** What the server would accept right now. The page offers exactly this. */
  can: Record<Action['do'], boolean>;
  needed: number; // still missing before the card can be made
  missing: number; // what the last purchase needs on top of what is on the card, if the pot has it
  onCardAtEnd: number;
  back: number;
  potAddress: string | null;
  engine: 'sandbox' | 'local'; // local: the stand-in answers, because there is no Vibed key or no room for another card
  chain: 'devnet' | 'off';
}

export type Action =
  | { do: 'pay'; cents: number }
  | { do: 'shop'; merchant: string; cents: number }
  | { do: 'claim'; purchase: string; scope: Scope }
  | { do: 'load'; purchase: string } // what was missing on the card for this one
  | { do: 'freeze'; on: boolean }
  | { do: 'lastday'; on: boolean }
  | { do: 'settle' };

/** What this server is connected to, so the page never claims more than is true. */
export interface Status { engine: TripView['engine']; chain: TripView['chain'] }
export interface Joined { code: string; member: string; token: string }
export interface ApiError { error: { code: string; message: string } }

export const NAME_MAX = 16;
export const TRIP_MAX = 28;
/** Letters, digits, spaces and light punctuation only; collapses white space. */
export const cleanName = (raw: unknown, max: number): string =>
  typeof raw === 'string' ? raw.normalize('NFC').replace(/[^\p{L}\p{N}\p{M} .,'’&-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, max).trim() : '';
