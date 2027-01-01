/** One more within this time, or not: who came when is in `hits`. Without `take` nobody comes, it is only asked whether somebody could. */
export function admit(hits: number[], now: number, limit: number, windowMs: number, take = true): { ok: boolean; hits: number[] } {
  const recent = hits.filter((t) => t > now - windowMs), ok = recent.length < limit;
  return { ok, hits: ok && take ? [...recent, now] : recent };
}
