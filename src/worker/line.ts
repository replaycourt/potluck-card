// One call at a time. The Vibed sandbox keeps the whole state of a test key in one piece: two
// calls at the same moment overwrite each other, and cards, payments or purchases of other
// trips vanish. Measured on 30 December 2026: four trips at once lost three, in a line none.
export class Line {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = 0;
  private now: () => number; private longest: number; private places: number;
  constructor(now: () => number, longest = MAX_WAIT, places = 60) { this.now = now; this.longest = longest; this.places = places; }

  /** Runs `work` when it is its turn. Null: the wait was too long, and it was never started. */
  run<T>(work: () => Promise<T>): Promise<T | null> {
    if (this.waiting >= this.places) return Promise.resolve(null);
    const came = this.now();
    this.waiting++;
    const turn = this.tail.then(async () => {
      this.waiting--;
      return this.now() - came > this.longest ? null : work();
    });
    this.tail = turn.catch(() => {});
    return turn;
  }
}
export const MAX_WAIT = 30_000;
export const MAX_CALL = 12_000;

/** Passes a call on when it is its turn. 503 without an answer from outside means: never sent. */
export async function passOn(line: Line, request: Request, out: typeof fetch, longest = MAX_CALL): Promise<Response> {
  const body = request.body ? await request.text() : undefined;
  const answer = await line.run(async () => {
    const r = await out(request.url, { method: request.method, headers: request.headers, body, signal: AbortSignal.timeout(longest) });
    const again = r.headers.get('Retry-After');
    return new Response(await r.text(), { status: r.status, headers: again ? { 'Retry-After': again } : {} });
  });
  return answer ?? Response.json({ error: { code: 'LINE_FULL', message: 'Too many calls are waiting.' } }, { status: 503 });
}

const HOLDS = 50; // cards in one sandbox
const SPARE = 2; // two trips may ask at the same moment
const WORTH_IT = 20;
/** So long without a single call: nobody is in the middle of a trip any more. */
export const QUIET = 30 * 60_000;

/** Is there a card left for a new trip? When we cannot find out, we try. */
export async function hasRoom(service: { openCards(): Promise<number> }): Promise<boolean> {
  try { return await service.openCards() < HOLDS - SPARE; } catch { return true; }
}
/** After a quiet time: throws the old cards away, so that the next visitors get new ones. */
export async function tidyUp(service: { openCards(): Promise<number>; reset(): Promise<unknown> }): Promise<boolean> {
  if (await service.openCards() < WORTH_IT) return false;
  await service.reset();
  return true;
}
