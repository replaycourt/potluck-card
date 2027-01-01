// Paying in by bank transfer, as the phone of who pays shows it: where to send the money, what has come, and, as no bank takes part, the arrival to play.
import { useEffect, useState } from 'preact/hooks';
import type { Receipt } from '../../src/core/protocol.ts';
import { readAmount } from './amount.ts';
import { plain, t, usd } from './i18n.ts';

type Play = { busy: boolean; onArrive(cents: number): void };

function Copied({ what, value, copy = value }: { what: string; value: string; /** What goes into the clipboard, when that is something else. */ copy?: string }) {
  const [done, setDone] = useState(false);
  const tap = async () => { try { await navigator.clipboard.writeText(copy); setDone(true); setTimeout(() => setDone(false), 2000); } catch { prompt(what, copy); } };
  return <div><dt>{what}</dt><dd>{value}</dd><button type="button" class="copy" onClick={tap} aria-label={t('Copy: {what}', { what })}>{done ? t('Copied') : t('Copy')}</button></div>;
}

/** Stands for the bank: says how much arrives. */
export function PlayBank({ receipt, busy, onArrive }: { receipt: Receipt } & Play) {
  const { came, trouble } = receipt.transfer!, rest = Math.max(0, receipt.cents - came) || receipt.cents, [text, setText] = useState(plain(rest)), cents = readAmount(text), ok = cents !== null && cents > 0 && cents <= 100_000;
  useEffect(() => { setText(plain(rest)); }, [came]);
  return <div class="playbank">
    <h3>{t('Here you play the bank')}</h3>
    <p class="note">{t('With real money the page would notice by itself when it arrives.')}</p>
    <label class="field money" for="arrives"><span>{t('This much arrives')}</span><span class="in"><input id="arrives" value={text} inputMode="decimal" autocomplete="off" maxLength={10} onInput={(e) => setText(e.currentTarget.value)} /><i>$</i></span></label>
    <button type="button" class="btn big" disabled={busy || !ok} onClick={() => onArrive(cents!)}>{ok ? t('Let {amount} arrive', { amount: usd(cents!) }) : t('Let it arrive')}</button>
    {trouble && <p class="note" role="status">{trouble === 'full' ? t('The test payments of this day are used up, so nothing more can arrive today. Please pay another way.') : t('Playing that did not work. Try again in a moment.')}</p>}
  </div>;
}

/** What goes back to the bank it came from. */
export const GoesBack = ({ over, late }: { /** More than was announced. */ over: number; late: number }) => <>{late > 0 && <p class="news" role="status">{t('{amount} has arrived that does not count any more. It goes back to the account it came from. In this test that is only acted out.', { amount: usd(late) })}</p>}{over > 0 && <p class="news" role="status">{t('{amount} more has arrived than was announced. It goes back to the account it came from. In this test that is only acted out.', { amount: usd(over) })}</p>}</>;

/** The account is there, the money is not. */
export function Waiting({ receipt, onWithdraw, ...play }: { receipt: Receipt; onWithdraw(): void } & Play) {
  const { bank, routing, account, reference, came } = receipt.transfer!, amount = usd(receipt.cents), rest = receipt.cents - came;
  return <div class="bankcard wire">
    <h2>{came ? t('Transfer {rest} more', { rest: usd(rest) }) : t('Transfer {amount}', { amount })}</h2>
    <p class="note">{t('Type this into your online banking. A real transfer usually takes one to three working days. It counts as soon as all of it is there.')}</p>
    <dl>
      <Copied what={t('Recipient')} value="Potluck Card" /><Copied what={t('Amount')} value={usd(rest)} copy={plain(rest)} />
      <Copied what={t('Account number')} value={account} /><Copied what={t('Routing number')} value={routing} />
      <div><dt>{t('Bank')}</dt><dd>{bank}</dd></div><Copied what={t('Reference')} value={reference} />
    </dl>
    <p class="news">{t('This is a test account in the United States, since everything here is in dollars. Please do not send real money there.')}</p>
    {came > 0 && <p class="news fresh" role="status">{t('{came} has arrived, {rest} is still missing.', { came: usd(came), rest: usd(rest) })}</p>}
    <details class="rule"><summary>{t('What if it is too little or too much?')}</summary><p>{t('Exactly {amount} counts, once, and only before the pot is closed. If less comes, we wait for the rest. If the rest never comes, or more than that, it goes back to the account it came from.', { amount })}</p></details>
    <PlayBank receipt={receipt} {...play} />
    <button type="button" class="btn line" disabled={play.busy} onClick={onWithdraw}>{t('Pay another way instead')}</button>
    <p class="note">{t('For experts: Stripe, in test mode.')}</p>
  </div>;
}
