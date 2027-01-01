// The API behind the page. One Durable Object per trip holds the money and all open phones.
import { DurableObject } from 'cloudflare:workers';
import { RuleError } from '../core/ledger.ts';
import { CODE_LETTERS, TRIP_CODE, type Action, type Status, type TripView } from '../core/protocol.ts';
import { Stripe } from './bank.ts';
import { admit, household, through } from './door.ts';
import { Driver } from './driver.ts';
import { Engine, type TripState } from './engine.ts';
import { Devnet, masked, walletAddress, type Party } from './solana.ts';
import { Line, passOn } from './line.ts';
import { takeNews, Vibed, VibedError } from './vibed.ts';

export interface Env {
  TRIP: DurableObjectNamespace<Trip>;
  DOOR: DurableObjectNamespace<Door>;
  QUEUE: DurableObjectNamespace<Queue>;
  VIBED_TEST_KEY?: string;
  VIBED_WEBHOOK_SECRET?: string;
  POTLUCK_DEVNET_KEY?: string;
  /** A test key of Stripe. Without it nobody can pay in by bank card. */
  STRIPE_TEST_SECRET_KEY?: string;
  /** An own entry to devnet, with its key in it. Without it the public one is used, which refuses Workers. Any other network gets no transfer. */
  POTLUCK_SOLANA_RPC?: string;
}

const HOUR = 3_600_000;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const answer = async (work: () => Promise<unknown>): Promise<Response> => {
  try { return json(await work()); } catch (e) {
    if (e instanceof RuleError) return fail(['NO_MEMBER', 'NOT_COMPANION', 'BAD_KEY'].includes(e.code) ? 403 : e.code === 'NO_TRIP' ? 404 : 409, e.code, e.message);
    if (e instanceof VibedError) { console.error('vibed', e.status, e.code); return fail(502, 'CARD_SERVICE', 'The card service refused that. Try again.'); }
    console.error(e);
    return fail(500, 'INTERNAL', 'Something went wrong. Try again.');
  }
};

export class Trip extends DurableObject<Env> {
  private engine: Engine | null = null;
  private driver: Driver | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const state = await ctx.storage.get<TripState>('trip');
      if (state) this.start(new Engine(state, await this.deps()));
    });
  }

  private async deps() {
    const { env, ctx } = this;
    return {
      vibed: !env.VIBED_TEST_KEY ? null : new Vibed(env.VIBED_TEST_KEY, undefined, (url, init) => env.QUEUE.get(env.QUEUE.idFromName('vibed')).fetch(new Request(url as string, init))),
      chain: env.POTLUCK_DEVNET_KEY ? new Devnet(env.POTLUCK_DEVNET_KEY, env.POTLUCK_SOLANA_RPC || undefined) : null,
      bank: env.STRIPE_TEST_SECRET_KEY ? new Stripe(env.STRIPE_TEST_SECRET_KEY) : null,
      // A sandbox of the payment service takes 1,000 questions in three days. A payment by card takes one place for its two
      // questions. A transfer takes two for its four: opening the account are two, the first arrival and closing it one each.
      // So that nobody uses up all of them, only some are for the trips somebody starts from one address.
      bankRoom: async (take: boolean, places: number) => {
        const from = await ctx.storage.get<string>('from') ?? 'unknown', door = (name: string, limit: number) => (count: boolean) => env.DOOR.get(env.DOOR.idFromName(name)).pass(limit, 24 * HOUR, count);
        const room = async (taking: boolean, kept: number) => await through(taking, door(`bank ${from}`, 40 - kept), door('bank', 120 - kept)) === 'in';
        if (!take || places > 1) { const free = await room(false, places - 1); if (!take || !free) return free; } // all of them or none
        for (let i = 0; i < places; i++) if (!await room(true, 0)) return false;
        return true;
      },
      wake: () => this.work(),
      save: async (s: TripState) => { await ctx.storage.put('trip', s); },
      changed: (view: TripView) => this.tell(view),
      now: () => Date.now(),
      log: (text: string) => console.log(masked(text)),
    };
  }

  private tell(view: TripView) {
    const text = JSON.stringify(view);
    for (const ws of this.ctx.getWebSockets()) { try { ws.send(text); } catch { /* a phone that just left */ } }
  }

  private start(engine: Engine) {
    this.engine = engine;
    this.driver = new Driver(engine, {
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      alarm: (at) => this.ctx.storage.setAlarm(at),
      log: (text) => console.error(masked(text)),
    }, () => this.remove(engine));
    this.work();
  }
  private work() { if (this.driver) this.ctx.waitUntil(this.driver.wake()); }
  override async alarm() { await this.driver?.wake(); }

  private async remove(e: Engine) {
    await this.sweep(e);
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'This pot is gone.');
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    // Only now: had deleting failed, the next alarm would still find the trip and try again.
    this.engine = this.driver = null;
  }

  /** Brings the test money of a finished trip home, a few accounts at a time. */
  private async sweep(e: Engine) {
    if (!this.env.POTLUCK_DEVNET_KEY) return;
    const chain = new Devnet(this.env.POTLUCK_DEVNET_KEY, this.env.POTLUCK_SOLANA_RPC || undefined);
    const parties: Party[] = ['pot', ...e.s.ledger.members.filter((m) => !m.example).map((m): Party => `member:${m.id}`)];
    for (let i = 0; i < parties.length; i += 4) {
      try {
        const tx = await chain.prepareCleanup(e.s.code, parties.slice(i, i + 4));
        if (tx) await chain.send(tx.wire);
      } catch (err) { console.error('sweep', masked(String(err))); }
    }
  }

  async create(code: string, input: Record<string, unknown>, /** A hash of the address it is started from. */ from: string) {
    return answer(async () => {
      if (this.engine) throw new RuleError('TAKEN', 'Try again.');
      const { engine, created } = await Engine.create(code, input, await this.deps());
      await this.ctx.storage.put('from', from);
      this.start(engine);
      return created; // the only time that the server names the key by itself
    });
  }
  private need(): Engine { if (!this.engine) throw new RuleError('NO_TRIP', 'This pot does not exist any more.'); return this.engine; }
  async view() { return answer(async () => this.need().view()); }
  async join(name: unknown, key: unknown, wallet: unknown) { return answer(() => this.need().join(name, key, walletAddress(wallet))); }
  async act(token: string | null, action: Action) {
    return answer(async () => {
      const e = this.need();
      const member = await e.who(token);
      // Whatever comes of it, the background work goes on: a failed action may have left a question.
      try { await e.act(member, action); } finally { this.work(); }
      return { ok: true };
    });
  }

  /** The card service says something happened on a card of this trip. */
  async sync(data: unknown): Promise<void> {
    if (!this.engine) { console.log('news for a trip that is gone'); return; }
    try { await this.engine.sync(data); } finally { this.work(); }
  }

  override async fetch(_request: Request): Promise<Response> {
    if (!this.engine) return fail(404, 'NO_TRIP', 'This pot does not exist any more.');
    if (this.ctx.getWebSockets().length >= 100) return fail(429, 'FULL', 'Too many open screens on this pot.');
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.send(JSON.stringify(this.engine.view()));
    return new Response(null, { status: 101, webSocket: client });
  }
  override async webSocketMessage() { /* phones only listen; 'ping' is answered without waking us */ }
  override async webSocketClose(ws: WebSocket, code: number) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* already closed */ } }
}

/** All calls to the card service, one after the other for the whole server. See line.ts. */
export class Queue extends DurableObject<Env> {
  private line = new Line(() => Date.now());
  override fetch(request: Request): Promise<Response> { return passOn(this.line, request, (...a) => fetch(...a)); }
}

/** Counts new trips, so nobody uses up the sandbox for everybody else. Keeps counters only. */
export class Door extends DurableObject<Env> {
  /** Without `count` it only says whether there is room. */
  async pass(limit: number, windowMs: number, count = true): Promise<boolean> {
    const now = Date.now(), before = (await this.ctx.storage.get<number[]>('hits')) ?? [], { ok, hits } = admit(before, now, limit, windowMs, count);
    if (ok && count) { await this.ctx.storage.put('hits', hits); await this.ctx.storage.setAlarm(now + windowMs); }
    return ok;
  }
  override async alarm() { await this.ctx.storage.deleteAll(); }
}

const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => CODE_LETTERS[b % 32]).join('');
const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');

async function body(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > 4000) return null;
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.split('/').filter(Boolean); // api / trips / CODE / verb
    if (path[0] !== 'api') return fail(404, 'NOT_FOUND', 'Not found.');
    const post = request.method === 'POST';

    if (path[1] === 'vibed' && path[2] === 'webhook' && post) {
      const status = await takeNews(env.VIBED_WEBHOOK_SECRET, await request.text(), request.headers.get('x-vibed-signature'), (code, data) => env.TRIP.get(env.TRIP.idFromName(code)).sync(data), (work) => ctx.waitUntil(work), (text) => console.log(masked(text)));
      if (status === 401) return fail(401, 'BAD_SIGNATURE', 'Bad signature.');
      if (status === 400) return fail(400, 'BAD_JSON', 'Bad body.');
      return json({ ok: true });
    }

    if (path[1] === 'status' && request.method === 'GET') return json({ engine: env.VIBED_TEST_KEY ? 'sandbox' : 'local', chain: env.POTLUCK_DEVNET_KEY ? 'devnet' : 'off', bank: env.STRIPE_TEST_SECRET_KEY ? 'test' : 'off' } satisfies Status);

    if (path[1] !== 'trips') return fail(404, 'NOT_FOUND', 'Not found.');
    if (path.length === 2 && post) {
      const input = await body(request);
      if (!input) return fail(400, 'BAD_JSON', 'Bad body.');
      const ip = await hash(household(request.headers.get('cf-connecting-ip') ?? 'local'));
      const door = (name: string, limit: number, windowMs: number) => (count: boolean) => env.DOOR.get(env.DOOR.idFromName(name)).pass(limit, windowMs, count), came = await through(true, door(ip, 40, HOUR), door('everyone', 90, 10 * 60_000));
      if (came === 'own') return fail(429, 'BUSY', 'A lot of pots were started from here in the last hour. Try again a little later.'); // a whole office or a mobile network may stand behind one address
      if (came === 'all') return fail(429, 'BUSY', 'A lot of pots are starting right now. Try again in a few minutes.');
      const code = newCode();
      return env.TRIP.get(env.TRIP.idFromName(code)).create(code, input, ip);
    }

    const code = (path[2] ?? '').toUpperCase();
    if (!TRIP_CODE.test(code)) return fail(404, 'NO_TRIP', 'This pot does not exist any more.');
    const trip = env.TRIP.get(env.TRIP.idFromName(code));
    const verb = path[3];
    if (!verb && request.method === 'GET') return trip.view();
    if (verb === 'live') return request.headers.get('upgrade') === 'websocket' ? trip.fetch(request) : fail(426, 'UPGRADE', 'WebSocket only.');
    if (post && (verb === 'join' || verb === 'act')) {
      const input = await body(request);
      if (!input) return fail(400, 'BAD_JSON', 'Bad body.');
      if (verb === 'join') return trip.join(input.name, input.key, input.wallet);
      const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
      return trip.act(token, input as unknown as Action);
    }
    return fail(404, 'NOT_FOUND', 'Not found.');
  },
} satisfies ExportedHandler<Env>;
