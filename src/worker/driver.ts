// Drives one trip: calls step(), waits as long as the trip says, and ends it when its time is
// up. This is the only loop of the server and the only place where a trip is deleted. It keeps
// nothing worth keeping: after a restart the alarm simply starts it again.
export interface Driven { readonly endsAt: number; step(): Promise<number>; end(): void }
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
  /** Calls wake() at this time, also when this object was put to sleep or moved meanwhile. */
  alarm(at: number): Promise<void> | void;
  log?(text: string): void;
}

const SHORTEST = 50; // between two steps: whatever a trip says, this never spins
const STAY_AWAKE = 3000; // longer pauses are left to the alarm
const AFTER_FAILURE = 20_000;

export class Driver {
  private running = false;
  private hurry = () => {};
  private trip: Driven; private clock: Clock; private remove: () => Promise<void>;
  constructor(trip: Driven, clock: Clock, remove: () => Promise<void>) { this.trip = trip; this.clock = clock; this.remove = remove; }

  /** There may be something to do. Returns when the next thing to do is far away. */
  async wake(): Promise<void> {
    if (this.running) {
      this.hurry();
      // An alarm that rings during a long step is used up: set the next one, in case we do not survive it.
      await this.clock.alarm(this.clock.now() + AFTER_FAILURE);
      return;
    }
    this.running = true;
    const { trip, clock } = this;
    try {
      for (;;) {
        if (clock.now() >= trip.endsAt) {
          trip.end();
          await clock.alarm(clock.now() + AFTER_FAILURE); // should removing fail, it is tried again
          await this.remove();
          return;
        }
        // Armed before the step, so a crash in the middle of it is made up for.
        await clock.alarm(Math.min(clock.now() + AFTER_FAILURE, trip.endsAt));
        let hurried = false;
        const hurry = new Promise<void>((r) => { this.hurry = () => { hurried = true; r(); }; });
        const next = Math.min(await trip.step(), trip.endsAt);
        const pause = Math.max(next - clock.now(), SHORTEST);
        if (hurried) continue; // something new came in during the step
        if (pause > STAY_AWAKE) { await clock.alarm(next); if (!hurried) return; continue; }
        await Promise.race([clock.sleep(pause), hurry]);
      }
    } catch (e) {
      // The alarm from before the step is still set.
      clock.log?.(`trip stopped for now: ${e instanceof Error ? e.message : e}`);
    } finally { this.running = false; this.hurry = () => {}; }
  }
}
