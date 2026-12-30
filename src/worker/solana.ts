// Real transfers of test USDC on Solana devnet. One trip has one pot address; every
// address is derived from the demo seed, so no key is ever stored.
import {
  address, appendTransactionMessageInstructions, createKeyPairSignerFromPrivateKeyBytes, createSolanaRpc, createTransactionMessage, devnet,
  getBase64EncodedWireTransaction, getSignatureFromTransaction, pipe, setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash, signTransactionMessageWithSigners,
  type Address, type Instruction, type KeyPairSigner, type Signature,
} from '@solana/kit';
import { findAssociatedTokenPda, getCloseAccountInstruction, getCreateAssociatedTokenIdempotentInstruction, getTransferCheckedInstruction, TOKEN_PROGRAM_ADDRESS } from '@solana-program/token';
import { getAddMemoInstruction } from '@solana-program/memo';

export const USDC: Address = address('4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU'); // Circle's test USDC
const DECIMALS = 6;
/** $1 in the demo moves 0.01 test USDC: one demo cent is 100 base units. */
export const UNITS_PER_CENT = 100n;

export type Party = 'bank' | 'pot' | `member:${string}`;
export interface Move { from: Party; to: Party; cents: number }

export class Devnet {
  private seed: Uint8Array;
  private rpc: ReturnType<typeof createSolanaRpc>;
  private signers = new Map<string, Promise<KeyPairSigner>>();

  /** `secret` is the JSON array of a 64-byte keypair file. */
  constructor(secret: string, url = 'https://api.devnet.solana.com') {
    if (!/devnet|localhost|127\.0\.0\.1/.test(new URL(url).hostname)) throw new Error('Devnet only.');
    const bytes = JSON.parse(secret) as number[];
    if (!Array.isArray(bytes) || bytes.length !== 64) throw new Error('Bad devnet key.');
    this.seed = Uint8Array.from(bytes.slice(0, 32));
    this.rpc = createSolanaRpc(devnet(url));
  }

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
  async prepare(trip: string, moves: Move[], memo: string, create: boolean): Promise<{ signature: string; wire: string; lastValidBlockHeight: string }> {
    const bank = await this.signer(trip, 'bank');
    const ix: Instruction[] = [];
    const made = new Set<string>();
    for (const m of moves) {
      const from = await this.signer(trip, m.from);
      const to = await this.signer(trip, m.to);
      const [source, destination] = await Promise.all([this.ata(from.address), this.ata(to.address)]);
      if (create && m.to !== 'bank' && !made.has(m.to)) {
        made.add(m.to);
        ix.push(getCreateAssociatedTokenIdempotentInstruction({ payer: bank, ata: destination, owner: to.address, mint: USDC }));
      }
      ix.push(getTransferCheckedInstruction({ source, mint: USDC, destination, authority: from, amount: BigInt(m.cents) * UNITS_PER_CENT, decimals: DECIMALS }));
    }
    ix.push(getAddMemoInstruction({ memo }));
    return this.sign(bank, ix);
  }

  /** After the trip: brings the test money home and closes the accounts, so the rent comes back too. */
  async prepareCleanup(trip: string, parties: Party[]) {
    const bank = await this.signer(trip, 'bank');
    const home = await this.ata(bank.address);
    const ix: Instruction[] = [];
    for (const party of parties) {
      const owner = await this.signer(trip, party);
      const account = await this.ata(owner.address);
      const { value } = await this.rpc.getAccountInfo(account, { encoding: 'jsonParsed', commitment: 'confirmed' }).send();
      if (!value) continue;
      const amount = BigInt((value.data as any).parsed.info.tokenAmount.amount);
      if (amount > 0n) ix.push(getTransferCheckedInstruction({ source: account, mint: USDC, destination: home, authority: owner, amount, decimals: DECIMALS }));
      ix.push(getCloseAccountInstruction({ account, destination: bank.address, owner }));
    }
    return ix.length ? this.sign(bank, ix) : null;
  }

  private async sign(payer: KeyPairSigner, ix: Instruction[]) {
    const { value: blockhash } = await this.rpc.getLatestBlockhash({ commitment: 'confirmed' }).send();
    const tx = await signTransactionMessageWithSigners(pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(payer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(ix, m),
    ));
    return { signature: getSignatureFromTransaction(tx) as string, wire: getBase64EncodedWireTransaction(tx) as string, lastValidBlockHeight: String(blockhash.lastValidBlockHeight) };
  }

  async send(wire: string): Promise<void> {
    await this.rpc.sendTransaction(wire as any, { encoding: 'base64', preflightCommitment: 'confirmed', maxRetries: 3n }).send();
  }

  /** 'expired' means it can never land any more, so a new one may be signed. */
  async status(signature: string, lastValidBlockHeight: string): Promise<'confirmed' | 'failed' | 'expired' | 'waiting'> {
    const { value: [s] } = await this.rpc.getSignatureStatuses([signature as Signature], { searchTransactionHistory: true }).send();
    if (s?.err) return 'failed';
    if (s?.confirmationStatus === 'confirmed' || s?.confirmationStatus === 'finalized') return 'confirmed';
    if (s) return 'waiting';
    const height = await this.rpc.getBlockHeight({ commitment: 'finalized' }).send();
    return height > BigInt(lastValidBlockHeight) ? 'expired' : 'waiting';
  }

  async bankBalance(): Promise<{ sol: number; usdc: number }> {
    const bank = await this.signer('', 'bank');
    const ata = await this.ata(bank.address);
    const [sol, tok] = await Promise.all([
      this.rpc.getBalance(bank.address).send(),
      this.rpc.getAccountInfo(ata, { encoding: 'jsonParsed' }).send(),
    ]);
    return { sol: Number(sol.value) / 1e9, usdc: tok.value ? Number((tok.value.data as any).parsed.info.tokenAmount.amount) / 1e6 : 0 };
  }
}

export const explorer = (signature: string) => `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
