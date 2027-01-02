# Potluck Card

One pot for every group whose expenses are handled centrally: a class trip, a club, a holiday with friends, a wedding. Everyone pays in first. A few pay from the pot for all of them, each with a card on their own phone, and everybody sees every payment. What is left goes back to everyone. The example in the demo is a class trip.

**This is a demo with test money.** Cards come from the [Vibed Cards API](https://vibed.cards/developers) sandbox, payments by bank card go through [Stripe](https://docs.stripe.com/testing) in test mode, and the pot is test USDC on Solana devnet. There is no real card and no real money, and nobody is asked for a real name, phone number or email.

## How a pot works

1. Someone who pays for the group starts a pot and gets **two links**, each with a QR code: one for paying in, one for others who are to pay the bills.
2. All the others scan or open the first one, pick a nickname and pay in by bank card: a test card that is filled in already, so nobody types in their own by mistake. Or by bank transfer: to a test account made for this one payment, and they say themselves how much arrives there. Or with USDC, digital dollars, from a test wallet that their phone keeps. No app, no account. With only one device: "Try paying in yourself" below the link opens the same pot in a new tab as somebody else.
3. Whoever pays the bills takes a card of their own. It costs $20.10 once, from the pot.
4. They type in what the bill is and fetch exactly that from the pot onto their card. The card service takes 3%, also from the pot. They pay, and the card is empty again.
   Before a bill is paid they can tap who is not part of it, say because a child on the class trip is ill and stays behind. The others then share that bill and its fee. Nobody is asked for a reason, and once it is paid that stays as it is.
5. Every phone sees every amount at once: what was paid in, each card, each payment and each fee. The list always adds up to what is in the pot.
6. When everything is paid, one tap closes the pot and pays the rest back, in even parts.

The example on the start page is a class trip: 24 families pay in $150 each. Ms Weber pays $2,280 for the accommodation, Mr Klein $900 for the bus. Every family gets $11.85 back; $132.50 went to the trip and $5.65 to two cards and to loading them. These numbers are worked out with the real rules (`src/core/example.ts`).

Among friends everyone may be allowed to pay: with the switch "Everyone who pays in may also pay" there is only one link, and whoever has paid in can take a card.

## Who may do what

| | Who pays in | Who pays the bills |
|---|---|---|
| Pay in, see every payment, get back their part | yes | yes |
| Take a card, fetch money, pay | no | yes |
| Freeze a card, report it as lost, close the pot | no | yes |

- The link for those who pay the bills carries a key behind the `#`, a part that browsers do not send to the server. The page sends the key once, when somebody joins, and then takes it out of the address. The server keeps only a hash of it. It is never part of what the phone of somebody who only pays in gets to see.
- The server checks every action itself. Somebody who only pays in and calls it directly gets a 403 for everything except paying in.
- The page asks the same rules what somebody can do right now (`offered()` in `src/core/protocol.ts`), so it does not offer what the server would refuse.

**A phone is gone?** Anyone else who pays the bills can freeze its card, and unfreeze it when the phone turns up. If it stays gone, they report the card as lost. That closes it for good. Everybody sees who did it and how much was on it, and that amount is lost for all of them.

**Money left on a card** cannot go back into the pot: the Cards API has no way to take it off again. At the end the page says how much it is and whose it is.

## Costs

$20.10 for each card and 3% on whatever is fetched. The server fetches only what is missing for a bill, but at least $10 the first time and $9 after that; the page says so before it happens. With a real card the bank behind it takes small fees from the card as well (0.2% when paying with the phone, $0.30 under $50, 1 to 2% abroad, $0.40 in another currency), so a little more than the bill has to be on it; the sandbox takes none. The costs are borne in even parts by all who paid in.

## How it is built

In the code a pot is called a `trip`, and those who pay the bills are the `companions`: it began with the class trip.

| Part | Where |
|---|---|
| Money rules, whole cents, no network | `src/core/ledger.ts` |
| One trip: actions, and what is due next, all of it saved | `src/worker/engine.ts` |
| The only loop, and the only place that ends a trip | `src/worker/driver.ts` |
| All calls to Vibed, one at a time for the whole server | `src/worker/line.ts` |
| Vibed Cards API client, refuses live keys and live answers | `src/worker/vibed.ts` |
| Stripe client: one payment under one name, refuses live keys and live answers | `src/worker/bank.ts` |
| Solana devnet transfers, refuses any other network | `src/worker/solana.ts` |
| The receipt beside every payment, and the browser's own look at Solana | `web/src/check.tsx`, `web/src/lookup.ts` |
| API, one Durable Object per trip, WebSockets | `src/worker/index.ts` |
| The start page, all its amounts worked out with the rules | `web/src/home.tsx` |
| The story and free play, at `/how` | `web/src/stage.tsx` |
| What is real and what is acted out, costs, questions, at `/real` | `web/src/real.tsx` |
| The phone in its two roles | `web/src/phone.tsx` |
| The payment card, as it is drawn everywhere | `web/src/card.tsx` |
| The key of a phone, and what it checks before it signs | `web/src/wallet.ts`, `web/src/signing.ts` |
| The film, two minutes | `web/public/film/` |

The story at `/how` is not a film. Every tap acts on a trip of its own on the server, and the next step begins when that trip has got there. Before the first tap the page asks the server for nothing. The 24 families of the example are marked as example families, with made-up first names: nobody is behind them. If somebody who joins has one of these names, the example family takes another one.

**Vibed calls used:** payments for a new card and for loading it, payment status, card, transactions, freeze and unfreeze, signed webhooks, and the sandbox endpoints that stand in for the outside world (customer pays, card switches on, someone buys something). The sandbox decides whether a purchase goes through.

**When an answer gets lost:** balance, purchases and whether a card is frozen are only ever taken from the Cards API, never worked out on our side. The answer to a command says what happened. If it is lost, the server looks, and until it could look, nobody can pay with that card. Money that may have reached the card service comes back into the pot only when the service reports that it failed.

**One call at a time:** the sandbox keeps the state of a test key in one piece, and two calls at the same moment overwrite each other. With four trips at once, three lost data. So all trips share one queue (`line.ts`). Never call Vibed directly, always go through the queue. With many visitors at once, a step waits for its turn.

**Paying in by bank card:** the server makes the payment at Stripe with one of Stripe's own test cards (`pm_card_visa`), so no card number ever comes near the page or the server. Each payment has a name, sent as its idempotency key: whatever is asked under that name happens once, however often it is asked. An answer that is missing is never taken for a no. The server asks again, and looks for the payment by its name, until there is a clear yes or no. If that takes longer than 30 seconds, the trip goes on without this payment, and should it turn out to be paid after all, all of it goes back onto the card. What is left at the end goes back onto the card first. Between Stripe and the pot nothing is really changed into USDC: the demo puts the same amount of test USDC into the pot, and takes it back from there at the end.

**Paying in by bank transfer:** the server has Stripe open a test account for this one payment (`customer_balance`, a US account with a reference). Nothing is in the pot by that: everybody sees "on its way", and the pot does not count it. As no bank takes part, whoever pays says how much arrives; the server plays that with Stripe's test helper, each arrival once under a name of its own. One rule covers too little, too much, twice and too late: exactly what was announced counts, once, as soon as all of it is there and only before the pot is closed. Everything else goes back to the account it came from. That way back is only acted out, since in test mode a bank sends nothing, and the page says so.

**Paying in with USDC:** the page makes a test wallet on the phone and shows only the two ends of its address. It never shows the address of a pot either, or a code to pay to it; only the links to the explorer of the test network lead there. The same addresses exist in the real Solana network, and money sent there by mistake would be lost. The demo fills the wallet and the phone passes it on in one transaction (see below). Where the test network does not answer, this way is not offered, and test money without a transfer takes its place.

**Check it yourself:** beside every payment a tap opens a receipt in plain words (`web/src/check.tsx`). For what moved into the pot or out of it, the browser asks two public entries to Solana devnet itself (`web/src/lookup.ts`), not our server, and says what it has found there: the amount, the note, the time, and whether it is final. It shows both numbers, the one of the demo and the ten-thousandth that really moved. What is only reported to us, a payment at the till by Vibed or one by bank card by Stripe, stands apart and says so, and so does a transfer that never went out because the network was not there.

**On Solana devnet:** each trip has its own pot address. Paying in, loading a card and paying back are real devnet transactions in Circle's test USDC, at one ten-thousandth of the amount shown ($1 on the page moves 0.0001 test USDC). Whoever joins on a phone of their own pays in with a key of their own: the browser makes it (Ed25519, not extractable, kept in IndexedDB), the server prepares the transaction and pays the network fee, and the phone signs only when it takes exactly what was tapped there, once, in test USDC, into the pot of that trip (`web/src/signing.ts`). The rest of the pot comes back to that address. A phone that cannot sign, or does not within 15 seconds, or a key with which something is wrong, holds nothing up: then the demo pays from an address it keeps for that person, as it does for the companions in the story. Refunds go out in packets of up to ten people. Each packet stands for itself, with its own receipt, so one that fails does not hold up the others. All example families together are one transfer in and one out. If devnet does not answer, the trip goes on, and the page says that nothing was really sent. Before the first transfer the server asks the network for its genesis hash and stops unless it is devnet.

## Two languages

English is written in the code, German comes from `web/src/de.ts` through `t()` in `web/src/i18n.ts`. The page starts in English for everybody; the link at the top changes it, and links that are sent from the German page open in German. `test/texts.test.ts` checks that no text is missing and none is left over.

## Pictures

The scenes in `web/src/pictures/` and the picture on the card are painted with [Z-Image-Turbo](https://huggingface.co/Tongyi-MAI/Z-Image-Turbo), an open image model (Apache 2.0), with small repairs afterwards. The QR code on the letter is a real one and leads to the demo. Nobody in them exists.

## Known limits

- Up to 40 people, three cards and 100 payments per trip, $500 per person and $5,000 per bill. Trips are deleted after 48 hours, those of the story after 4, and all of them 6 hours after they were settled. Then their test money goes back to the demo.
- The card terminal is acted out: a tap on "Pay now" stands for it. In the sandbox fetched money arrives within seconds; with a real card usually about a minute, now and then up to an hour, and the card service checks loads of $800 and more by hand first.
- A card that somebody else froze cannot be unfrozen from its own phone. But whoever holds an unlocked phone with the link for those who pay the bills could join once more under another name. So against a phone that stays gone, only reporting the card as lost helps.
- Someone who joined to pay in cannot turn into someone who pays the bills. They join once more with the other link.
- The sandbox holds 50 open cards per key, and the API has no way to close a single one. When it is full, our own stand-in plays the new cards, and the page says so. Room is made by hand (`POST /sandbox/reset`), never by this server, because a reset takes the cards of all trips.
- A purchase the card service reports only after a trip was settled is not shared out any more.
- Six people per trip can pay in with a key of their own. What goes back to such an address stays there, and its token account stays open: only its phone could change that. So once the demo has less than 5 test USDC or 0.1 SOL, everybody pays in without a key of their own until there is more.
- Ten payments by bank card or bank transfer per trip, 40 a day for the trips started from one address, and 120 a day on the whole server, because a Stripe sandbox takes only so many calls. For the limits of a day a bank transfer counts twice, and every arrival after the first once more. After that people pay with USDC, or with test money where the network is off. When a trip is deleted that nobody has settled, what was paid by test card stays at Stripe.
- 40 trips per hour can be started from one address, 90 in ten minutes from all together.

## Run it

```sh
npm ci
npm test            # money rules, engine, guards, texts, and the real worker locally
npm run check       # types
npm run build && npm run local   # http://127.0.0.1:8787
```

Without keys a stand-in answers instead of the sandbox, nothing goes on chain, and the page says so. For the real thing put these into `.dev.vars` (never commit it):

```
VIBED_TEST_KEY=vbd_test_...
STRIPE_TEST_SECRET_KEY=sk_test_...   # without it nobody is offered a bank card
POTLUCK_DEVNET_KEY=[...]   # 64-byte devnet keypair as a JSON array, see scripts/new-wallet.mjs
POTLUCK_SOLANA_RPC=https://...   # your own devnet entry; needed on Cloudflare, where the public one refuses Workers
```

`node scripts/walk.mjs http://127.0.0.1:8787 38` walks a whole trip with 38 families through the running API and checks that all phones see the same. `node scripts/play.mjs http://127.0.0.1:8787 out phone de` plays the story in a browser and takes pictures.

## Typefaces

[Besley](https://github.com/indestructibletype/Besley) and [Instrument Sans](https://github.com/Instrument/instrument-sans), both under the SIL Open Font License 1.1. The files there hold only the letters this page needs, in one width each; the licences are beside them, in `web/public/fonts/`.
