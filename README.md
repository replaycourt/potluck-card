# Potluck Card

One virtual card for the whole trip. Everyone chips in from their own phone, everyone sees every purchase, and what is left goes back with one tap.

**This is a demo with test money.** Cards come from the [Vibed Cards API](https://vibed.cards/developers) sandbox, payments are test USDC on Solana devnet. There is no real card and no real money, and nobody is asked for a real name, phone number or email.

> **Being reworked (December 30, 2026).** People who tried it found the shared card with automatic refills too complicated. In the next version whoever has to pay takes a card of their own, fetches the money for each bill from the pot, and everyone who paid in sees it. What follows describes the version in this repository.

## How a trip works

1. Someone starts a trip and shares a link. The others open it, pick a nickname and chip in. No app, no sign-up.
2. When the pot covers the card ($20.10) and its first load (plus 3%), the pot becomes a virtual card.
3. Every purchase shows up on all phones at once, and all of them ask: *Who paid?*
4. Only after someone answers does the card refill from the pot. If something costs more than is on the card, one tap loads exactly what is missing.
5. Anyone can freeze the card.
6. At the end, one tap sends everyone what they paid in minus their share, in a single Solana transaction.

What is shared, the costs of the card included, is split evenly between everyone who has paid in. A purchase "just for me" is taken from that person alone. Whoever runs out of money gives what they have, and the others bear the rest: nobody ever owes anything. Whoever pays in for the first time later on also shares what was bought before; the phone says how much that is.

## Why the money stays in the pot

The Cards API has no limit per purchase and no way to take money back off a card. So the card is only filled up to the amount the group chose, and the balance is the limit. It carries more only when someone loads what a declined purchase was missing. Until someone says who paid, nothing goes onto the card at all.

What this costs: a live refill usually takes a few minutes, and whatever is still on the card at the end stays there. The "Last day" switch stops the automatic refills, so the group can spend it down first.

## How it is built

| Part | Where |
|---|---|
| Money rules, whole cents, no network | `src/core/ledger.ts` |
| One trip: actions, and what is due next, all of it saved | `src/worker/engine.ts` |
| The only loop, and the only place that ends a trip | `src/worker/driver.ts` |
| All calls to Vibed, one at a time for the whole server | `src/worker/line.ts` |
| Vibed Cards API client, refuses live keys and live answers | `src/worker/vibed.ts` |
| Solana devnet transfers, refuses any other network | `src/worker/solana.ts` |
| API, one Durable Object per trip, WebSockets | `src/worker/index.ts` |
| The page: four phones on one stage, or your own | `web/` |

**Vibed calls used:** payments for a new card and for refills, payment status, card, transactions, freeze and unfreeze, signed webhooks, and the sandbox endpoints that stand in for the outside world (customer pays, card switches on, someone buys something). The sandbox decides whether a purchase goes through.

**When an answer gets lost:** balance, purchases and whether the card is frozen are only ever taken from the Cards API, never worked out on our side. The answer to a command says what happened. Is it lost, the server looks, and until it could look, nobody can pay. Money that may have reached the card service comes back into the pot only when the service reports that it failed.

**One call at a time:** the sandbox keeps the state of a test key in one piece, and two calls at the same moment overwrite each other. With four trips at once, three lost data. So every call goes through one queue (`line.ts`); never call Vibed directly, always go through the queue.

**On Solana devnet:** each trip has its own pot address. Chipping in, loading the card and paying back are real devnet transactions in Circle's test USDC, at one thousandth of the amount shown ($1 on the page moves 0.001 test USDC). If devnet does not answer, the trip goes on, and the page says that nothing was really sent. Before the first transfer the server asks the network for its genesis hash and stops unless it is devnet.

## Two languages

English is written in the code, German comes from `web/src/de.ts` through `t()` in `web/src/i18n.ts`. The page starts in English, and in German where the browser is German. `test/texts.test.ts` checks that no text is missing. The numbers of the example come from the real rules (`src/core/example.ts`).

## Known limits

- The sandbox holds 50 open cards per key, and the API has no way to close a single one. When it is full, a new trip goes on with the stand-in, and its pages say so. Room is made by hand (`POST /sandbox/reset`), never by this server, because a reset takes the cards of all trips.
- A purchase the card service reports only after a trip was settled is not shared out any more.
- Twelve people, $500 each and 100 purchases per trip. Trips are deleted after 48 hours, or 6 hours after settling.
- A payment waits for a call to the card that is already running. With very many visitors at once it stays on "sending" a little longer; nothing gets lost.
- One visitor can start 20 trips per hour.

## Run it

```sh
npm ci
npm test            # money rules, engine, guards, and the real worker locally
npm run check       # types
npm run build && npm run local   # http://127.0.0.1:8787
```

Without keys a stand-in answers instead of the sandbox, nothing goes on chain, and the page says so. For the real thing put these into `.dev.vars` (never commit it):

```
VIBED_TEST_KEY=vbd_test_...
POTLUCK_DEVNET_KEY=[...]   # 64-byte devnet keypair as a JSON array, see scripts/new-wallet.mjs
POTLUCK_SOLANA_RPC=https://...   # your own devnet entry; needed on Cloudflare, where the public one refuses Workers
```

`node scripts/walk.mjs` walks a whole trip through the running API and checks that four phones see the same. `node scripts/play.mjs http://127.0.0.1:8787 out desktop` does it in a browser.
