// Real transfers of test USDC on Solana devnet. One trip has one pot address; every
// address is derived from the demo seed, so no key is ever stored.
import {
  address, appendTransactionMessageInstructions, createKeyPairSignerFromPrivateKeyBytes, createSolanaRpc, createTransactionMessage, devnet,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  createNoopSigner, getAddressDecoder, getAddressEncoder, getTransactionDecoder, partiallySignTransactionMessageWithSigners,
  type Address, type Instruction, type KeyPairSigner, type Signature, type SignatureBytes, type TransactionSigner,
  isSolanaError, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
} from '@solana/kit';
import { findAssociatedTokenPda, getCloseAccountInstruction, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { getAddMemoInstruction } from '@solana-program/memo';

export const USDC: Address = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'); // Circle's test USDC
const DECIMALS = 6;
/** Below this nobody pays in with a key of their own: 5 test USDC, about fourteen class trips at once, and 0.1 SOL for accounts and fees. */
const KEEP_USDC = 5_000_000n, KEEP_SOL = 100_000_000n;
/**
 * $1 in the demo moves 0.0001 test USDC: one demo cent is the smallest unit there is. A class
 * trip holds $3,600 of it for as long as it is open, and all trips live on what the demo has.
 */
export const UNITS_PER_CENT = 1n;

/** The first block names the network: no other one has it, whatever the address of the entry says. */
const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';

/** The address of an entry carries its key, and an error may carry the address: nothing that looks like a key gets into a log. */
export const masked = (text: string) => text.replace(/[\w-]{20,}/g, '…');

export type Party = 'bank' | 'pot' | `member:${string}`;
export interface Move { from: Party; to: Party; cents: number }
/** `toSign`: somebody who keeps their own key still has to sign this. Until then nothing can be sent. */
export interface Prepared { signature: string; wire: string; toSign?: string }
/** People who pay from an address whose key only their phone has. */
export type Wallets = Partial<Record<Party, string>>;

const toBytes = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), toBase64 = (bytes: ArrayLike<number>) => btoa(String.fromCharCode(...Array.from(bytes)));
/** The address that belongs to a public key a phone has sent, or null when that is none. */
export function walletAddress(raw: unknown): string | null {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(raw)) return null;
  return getAddressDecoder().decode(toBytes(raw));
}

export class Devnet {
  private seed: Uint8Array;
  private rpc: ReturnType<typeof createSolanaRpc>;
  private patience: number;
  private checked: Promise<void> | undefined;
  private signers = new Map<string, Promise<KeyPairSigner>>();

  /** `secret` is the JSON array of a 64-byte keypair file. The public entry refuses calls from Cloudflare Workers: there the server needs one of its own. */
  constructor(secret: string, url = 'https://api.devnet.solana.com', patience = 12_000) {
    this.patience = patience;
    const bytes = JSON.parse(secret) as number[];
    if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error('Bad devnet key.');
    this.seed = Uint8Array.from(bytes.slice(0, 32));
    this.rpc = createSolanaRpc(devnet(url));
  }

  /** Every call ends, with an answer or without. */
  private limit() { return { abortSignal: AbortSignal.timeout(this.patience) }; }

  private signer(trip: string, party: Party): Promise<KeyPairSigner> {
    const id = party === 'bank' ? 'bank' : `${trip}/${party}`;
    let s = this.signers.get(id);
    if (!s) {
      s = (async () => {
        if (party === 'bank') return createKeyPairSignerFromPrivateKeyBytes(this.seed as Uint8Array<ArrayBuffer>);
        const key = await crypto.subtle.importKey('raw', this.seed as Uint8Array<ArrayBuffer>, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
        return createKeyPairSignerFromPrivateKeyBytes(new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`potluck-card/v1/${id}`))));
      })();
      this.signers.set(id, s);
    }
    return s;
  }

  async addressOf(trip: string, party: Party): Promise<string> { return (await this.signer(trip, party)).address; }

  private async ata(owner: Address) { return (await findAssociatedTokenPda({ owner, mint: USDC, tokenProgram: TOKEN_PROGRAM_ADDRESS }))[0]; }

  /**
   * Signs all moves as one transaction. Nothing is sent yet, so the signature can be saved first.
   * `create` also opens the token accounts; without it twelve people still fit into one refund.
   */
  async prepare(trip: string, moves: Move[], memo: string, create: boolean, wallets: Wallets = {}): Promise<Prepared> {
    const bank = await this.signer(trip, 'bank');
    const who = async (p: Party): Promise<TransactionSigner> => (wallets[p] ? createNoopSigner(address(wallets[p])) : this.signer(trip, p));
    // What goes to an address of somebody's own does not come home after the trip. The demo keeps enough for all the others.
    if (moves.some((m) => m.from !== 'bank' && wallets[m.from]) && !await this.room(bank.address)) throw Object.assign(new Error('The demo keeps the rest of its test money for payments that come back.'), { noRoom: true });
    const ix: Instruction[] = [];
    const made = new Set<string>();
    for (const m of moves) {
      const from = await who(m.from), to = await who(m.to);
      const [source, destination] = await Promise.all([this.ata(from.address), this.ata(to.address)]);
      if (create && m.to !== 'bank' && !made.has(m.to)) {
        made.add(m.to);
        ix.push(getCreateAssociatedTokenIdempotentInstruction({ payer: bank, ata: destination, owner: to.address, mint: USDC }));
      }
      ix.push(getTransferCheckedInstruction({ source, mint: USDC, destination, authority: from, amount: BigInt(m.cents) * UNITS_PER_CENT, decimals: DECIMALS }));
    }
    ix.push(getAddMemoInstruction({ memo }));
    return this.sign(bank, ix, moves.some((m) => wallets[m.from]));
  }

  private roomSeen: { at: number; there: boolean } | undefined;
  /** Is there enough in the bank to give some away for good? Asked once a minute. */
  private async room(bank: Address): Promise<boolean> {
    if (this.roomSeen && Date.now() - this.roomSeen.at < 60_000) return this.roomSeen.there;
    const [{ value: money }, { value: sol }] = await Promise.all([this.rpc.getTokenAccountBalance(await this.ata(bank), { commitment: 'confirmed' }).send(this.limit()), this.rpc.getBalance(bank, { commitment: 'confirmed' }).send(this.limit())]);
    this.roomSeen = { at: Date.now(), there: BigInt(money.amount) >= KEEP_USDC && sol >= KEEP_SOL };
    return this.roomSeen.there;
  }

  /** Puts the signature of a phone where it belongs. Throws when it is not one for exactly this transaction. */
  async complete(wire: string, owner: string, signature: string): Promise<string> {
    const tx = getTransactionDecoder().decode(toBytes(wire)), bytes = toBytes(signature);
    const key = await crypto.subtle.importKey('raw', getAddressEncoder().encode(address(owner)) as Uint8Array<ArrayBuffer>, { name: 'Ed25519' }, false, ['verify']);
    if (!(owner in tx.signatures) || bytes.length !== 64 || !await crypto.subtle.verify({ name: 'Ed25519' }, key, bytes, tx.messageBytes as unknown as Uint8Array<ArrayBuffer>)) throw new Error('This signature does not fit.');
    return getBase64EncodedWireTransaction({ ...tx, signatures: { ...tx.signatures, [owner]: bytes as SignatureBytes } });
  }

  /** After the trip: brings the test money home and closes the accounts, so the rent comes back too. */
  async prepareCleanup(trip: string, parties: Party[]) {
    const bank = await this.signer(trip, 'bank');
    const home = await this.ata(bank.address);
    const ix: Instruction[] = [];
    for (const party of parties) {
      const owner = await this.signer(trip, party);
      const account = await this.ata(owner.address);
      const { value } = await this.rpc.getAccountInfo(account, { encoding: 'jsonParsed', commitment: 'confirmed' }).send(this.limit());
      if (!value) continue;
      const amount = BigInt((value.data as any).parsed.info.tokenAmount.amount);
      if (amount > 0n) ix.push(getTransferCheckedInstruction({ source: account, mint: USDC, destination: home, authority: owner, amount, decimals: DECIMALS }));
      ix.push(getCloseAccountInstruction({ account, destination: bank.address, owner }));
    }
    return ix.length ? this.sign(bank, ix) : null;
  }

  /** `open`: a signature is still missing afterwards. The first one, of who pays the fee, names the transaction all the same. */
  private async sign(payer: KeyPairSigner, ix: Instruction[], open = false): Promise<Prepared> {
    await this.onlyDevnet();
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send(this.limit());
    const message = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(ix, m),
    );
    const tx = open ? await partiallySignTransactionMessageWithSigners(message) : await signTransactionMessageWithSigners(message);
    return { signature: getSignatureFromTransaction(tx) as string, wire: getBase64EncodedWireTransaction(tx) as string, ...(open ? { toSign: toBase64(tx.messageBytes as unknown as Uint8Array) } : {}) };
  }

  async send(wire: string): Promise<void> {
    try { await this.rpc.sendTransaction(wire as any, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3n }).send(this.limit()); } catch (e) {
      // The network has tried it out: a transfer of more than the sender has, as far as this node knows. Nothing was sent.
      const why = (e as Error).cause;
      if (isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE) && isSolanaError(why, SOLANA_ERROR__INSTRUCTION_ERROR__CUSTOM) && why.context.code === 1) throw Object.assign(new Error('The sender does not have that much test money.'), { empty: true, refused: true });
      // Tried out and found wrong: it was not passed on, unlike when an answer is missing.
      if (isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE)) throw Object.assign(e as Error, { refused: true });
      throw e;
    }
  }

  async status(signature: string): Promise<'confirmed' | 'failed' | 'waiting'> {
    const { value: [s] } = await this.rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: true }).send(this.limit());
    if (s?.err) return 'failed';
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return 'confirmed';
    return 'waiting';
  }

  /** Asks the network itself, once, before anything is signed. */
  private async onlyDevnet(): Promise<void> {
    this.checked ??= this.rpc.getGenesisHash().send(this.limit()).then((hash) => { if (hash !== DEVNET_GENESIS) throw new Error('This is not devnet.'); });
    try { await this.checked; } catch (e) { this.checked = undefined; throw e; }
  }
}
