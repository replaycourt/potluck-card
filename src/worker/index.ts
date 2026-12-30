// The API behind the page. One Durable Object per trip holds the money and all open phones.
import { DurableObject } from 'cloudflare:workers';
import { RuleError } from '../core/ledger.ts';
import type { Action, Status, TripView } from '../core/protocol.ts';
import { Driver } from './driver.ts';
import { Engine, type TripState } from './engine.ts';
import { emptyFake, FakeVibed, type FakeState } from './fake-vibed.ts';
import { Devnet, type Party } from './solana.ts';
import { hasRoom, Line, passOn, QUIET, tidyUp } from './line.ts';
import { validSignature, Vibed, VibedError } from './vibed.ts';

export interface Env {
  TRIP: DurableObjectNamespace<Trip>;
  DOOR: DurableObjectNamespace<Door>;
  QUEUE: DurableObjectNamespace<Queue>;
  VIBED_TEST_KEY?: string;
  VIBED_WEBHOOK_SECRET?: string;
  POTLUCK_DEVNET_KEY?: string;
}

const HOUR = 3_600_000;
const CODE = /^[A-HJ-NP-Z2-9]{8}$/;

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const fail = (status: number, code: string, message: string) => json({ error: { code, message } }, status);
const answer = async (work: () => Promise<unknown>): Promise<Response> => {
  try { return json(await work()); } catch (e) {
    if (e instanceof RuleError) return fail(e.code === 'NO_MEMBER' ? 403 : e.code === 'NO_TRIP' ? 404 : 409, e.code, e.message);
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
    const fake = env.VIBED_TEST_KEY && !(await ctx.storage.get('stand-in')) ? null : new FakeVibed((await ctx.storage.get<FakeState>('fake')) ?? emptyFake());
    return {
      vibed: fake ?? new Vibed(env.VIBED_TEST_KEY!, undefined, (url, init) => env.QUEUE.get(env.QUEUE.idFromName('vibed')).fetch(new Request(url as string, init))),
      engine: fake ? ('local' as const) : ('sandbox' as const),
      chain: env.POTLUCK_DEVNET_KEY ? new Devnet(env.POTLUCK_DEVNET_KEY) : null,
      save: async (s: TripState) => { await ctx.storage.put(fake ? { trip: s, fake: fake.state } : { trip: s }); },
      changed: (view: TripView) => this.tell(view),
      now: () => Date.now(),
      log: (text: string) => console.log(text),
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
      log: (text) => console.error(text),
    }, () => this.remove(engine));
    this.work();
  }
  private work() { if (this.driver) this.ctx.waitUntil(this.driver.wake()); }
  override async alarm() { await this.driver?.wake(); }

  private async remove(e: Engine) {
    await this.sweep(e);
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'This trip has ended.');
    await this.ctx.storage.deleteAll();
    await this.ctx.storage.deleteAlarm();
    // Only now: had deleting failed, the next alarm would still find the trip and try again.
    this.engine = this.driver = null;
  }

  /** Brings the test money of a finished trip home, a few accounts at a time. */
  private async sweep(e: Engine) {
    if (!this.env.POTLUCK_DEVNET_KEY) return;
    const chain = new Devnet(this.env.POTLUCK_DEVNET_KEY);
    const parties: Party[] = ['pot', ...e.s.ledger.members.map((m): Party => `member:${m.id}`)];
    for (let i = 0; i < parties.length; i += 4) {
      try {
        const tx = await chain.prepareCleanup(e.s.code, parties.slice(i, i + 4));
        if (tx) await chain.send(tx.wire);
      } catch (err) { console.error('sweep', err instanceof Error ? err.message : err); }
    }
  }

  async create(code: string, input: Record<string, unknown>) {
    return answer(async () => {
      if (this.engine) throw new RuleError('TAKEN', 'Try again.');
      // The sandbox is full: this trip gets the stand-in, and the page says so.
      if (this.env.VIBED_TEST_KEY && !(await this.env.QUEUE.get(this.env.QUEUE.idFromName('vibed')).room())) await this.ctx.storage.put('stand-in', true);
      this.start(await Engine.create(code, input, await this.deps()));
      return this.engine!.view();
    });
  }
  private need(): Engine { if (!this.engine) throw new RuleError('NO_TRIP', 'This trip does not exist or has ended.'); return this.engine; }
  async view() { return answer(async () => this.need().view()); }
  async join(name: unknown) { return answer(() => this.need().join(name)); }
  async act(token: string | null, action: Action) {
    return answer(async () => {
      const e = this.need();
      const member = await e.who(token);
      // Whatever comes of it, the background work goes on: a failed action may have left a question.
      try { await e.act(member, action); } finally { this.work(); }
      return { ok: true };
    });
  }

  /** The card service says something happened on this trip's card. */
  async sync(data: unknown): Promise<void> { try { await this.engine?.sync(data); } finally { this.work(); } }

  override async fetch(_request: Request): Promise<Response> {
    if (!this.engine) return fail(404, 'NO_TRIP', 'This trip does not exist or has ended.');
    if (this.ctx.getWebSockets().length >= 60) return fail(429, 'FULL', 'Too many open screens on this trip.');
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
  override async fetch(request: Request): Promise<Response> {
    await this.ctx.storage.setAlarm(Date.now() + QUIET);
    return passOn(this.line, request, (...a) => fetch(...a));
  }
  private service() { return new Vibed(this.env.VIBED_TEST_KEY!, undefined, (url, init) => passOn(this.line, new Request(url as string, init), (...a) => fetch(...a))); }
  async room(): Promise<boolean> { return hasRoom(this.service()); }
  override async alarm() { if (this.env.VIBED_TEST_KEY) await tidyUp(this.service()); }
}

/** Counts new trips, so nobody uses up the sandbox for everybody else. Keeps counters only. */
export class Door extends DurableObject<Env> {
  async pass(limit: number, windowMs: number): Promise<boolean> {
    const now = Date.now();
    const hits = ((await this.ctx.storage.get<number[]>('hits')) ?? []).filter((t) => t > now - windowMs);
    if (hits.length >= limit) return false;
    hits.push(now);
    await this.ctx.storage.put('hits', hits);
    await this.ctx.storage.setAlarm(now + windowMs);
    return true;
  }
  override async alarm() { await this.ctx.storage.deleteAll(); }
}

const newCode = () => Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
const hash = async (text: string) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('');

async function body(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text();
  if (text.length > 4000) return null;
  try { const v = JSON.parse(text || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch { return null; }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname.split('/').filter(Boolean); // api / trips / CODE / verb
    if (path[0] !== 'api') return fail(404, 'NOT_FOUND', 'Not found.');
    const post = request.method === 'POST';

    if (path[1] === 'vibed' && path[2] === 'webhook' && post) {
      const raw = await request.text();
      if (!env.VIBED_WEBHOOK_SECRET || !(await validSignature(env.VIBED_WEBHOOK_SECRET, raw, request.headers.get('x-vibed-signature')))) return fail(401, 'BAD_SIGNATURE', 'Bad signature.');
      let event: any; try { event = JSON.parse(raw); } catch { return fail(400, 'BAD_JSON', 'Bad body.'); }
      const code = String(event?.data?.client_ref ?? '');
      if (event?.livemode === false && event?.type === 'card.transaction' && CODE.test(code)) await env.TRIP.get(env.TRIP.idFromName(code)).sync(event.data);
      return json({ ok: true });
    }

    if (path[1] === 'status' && request.method === 'GET') return json({ engine: env.VIBED_TEST_KEY ? 'sandbox' : 'local', chain: env.POTLUCK_DEVNET_KEY ? 'devnet' : 'off' } satisfies Status);

    if (path[1] !== 'trips') return fail(404, 'NOT_FOUND', 'Not found.');
    if (path.length === 2 && post) {
      const input = await body(request);
      if (!input) return fail(400, 'BAD_JSON', 'Bad body.');
      const ip = await hash(`${request.headers.get('cf-connecting-ip') ?? 'local'}`);
      const mine = await env.DOOR.get(env.DOOR.idFromName(ip)).pass(20, HOUR);
      const all = mine && await env.DOOR.get(env.DOOR.idFromName('everyone')).pass(45, 10 * 60_000);
      if (!all) return fail(429, 'BUSY', 'A lot of trips are starting right now. Try again in a few minutes.');
      const code = newCode();
      return env.TRIP.get(env.TRIP.idFromName(code)).create(code, input);
    }

    const code = (path[2] ?? '').toUpperCase();
    if (!CODE.test(code)) return fail(404, 'NO_TRIP', 'This trip does not exist or has ended.');
    const trip = env.TRIP.get(env.TRIP.idFromName(code));
    const verb = path[3];
    if (!verb && request.method === 'GET') return trip.view();
    if (verb === 'live') return request.headers.get('upgrade') === 'websocket' ? trip.fetch(request) : fail(426, 'UPGRADE', 'WebSocket only.');
    if (post && (verb === 'join' || verb === 'act')) {
      const input = await body(request);
      if (!input) return fail(400, 'BAD_JSON', 'Bad body.');
      if (verb === 'join') return trip.join(input.name);
      const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? null;
      return trip.act(token, input as unknown as Action);
    }
    return fail(404, 'NOT_FOUND', 'Not found.');
  },
} satisfies ExportedHandler<Env>;
