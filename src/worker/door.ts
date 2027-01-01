/** One more within this time, or several at once, all of them or none: who came when is in `hits`. Without `take` nobody comes, it is only asked whether somebody could. */
export function admit(hits: number[], now: number, limit: number, windowMs: number, take = true, places = 1): { ok: boolean; hits: number[] } {
  const recent = hits.filter((t) => t > now - windowMs), ok = recent.length + places <= limit;
  return { ok, hits: ok && take ? [...recent, ...Array<number>(places).fill(now)] : recent };
}

/** What counts as one address. With IPv6 a whole network of them (/64) belongs to one connection, so only that part is looked at. */
export function household(ip: string): string {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.toLowerCase().split('::'), a = head ? head.split(':') : [], b = tail ? tail.split(':') : [], all = tail === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':');
}

/**
 * Through two doors, the own one and the one for everybody. Who is refused at the second has used up no place at the first,
 * unless somebody else took the last place in just that moment. Who has no place at the own one troubles nobody else's.
 */
export async function through(take: boolean, own: (take: boolean) => Promise<boolean>, all: (take: boolean) => Promise<boolean>): Promise<'in' | 'own' | 'all'> {
  if (!await own(false)) return 'own';
  if (!await all(false)) return 'all';
  if (!take) return 'in';
  if (!await own(true)) return 'own';
  return await all(true) ? 'in' : 'all';
}
