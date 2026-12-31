// The class photo at the top of the start page: 24 families' coins fly into the pot, the teacher pays from it,
// everyone cheers. It plays once, then it rests. Only transform and opacity change, so nothing is laid out or painted anew.
import { EACH, FAMILIES, HOTEL } from '../../../src/core/example.ts';
import layers from './layers.json';

const files = import.meta.glob('./**/*.webp', { eager: true, query: '?url', import: 'default' });
export type SceneName = keyof typeof layers;
interface Place { x: number; y: number; w: number; h: number; z: number }
interface Part { el: HTMLElement; at: Place }

const { min, max, sin, cos, exp, abs, sqrt, acos, floor, PI } = Math;
const unit = (x: number) => min(1, max(0, x)), smooth = (a: number, b: number, x: number) => { const u = unit((x - a) / (b - a)); return u * u * (3 - 2 * u); };
/** Comes up and swings into place. */
const spring = (t: number) => (t <= 0 ? 0 : t > 1.1 ? 1 : 1 - exp(-11 * t) * cos(17 * t));
/** A push that dies away. */
const kick = (t: number, speed = 26, damping = 9) => (t <= 0 || t > 0.9 ? 0 : exp(-damping * t) * sin(speed * t));
/** Always the same chance for the same coin. */
const chance = (i: number, k: number) => { const x = sin(i * 127.1 + k * 311.7) * 43758.5453; return x - floor(x); };

// The clock of the picture, in seconds: when each one comes up, jumps, and when the card touches the terminal.
const TAP = 3.5, END = 5.5;
const UP: Record<SceneName, Record<string, number>> = {
  page: { row3: 0.1, row2: 0.27, row1: 0.44, 'teacher-left': 0.6, pot: 0.66, terminal: 0.76, weber: 0.88 },
  phone: { row4: 0.1, row3: 0.23, row2: 0.36, row1: 0.49, 'teacher-left': 0.62, pot: 0.68, terminal: 0.78, weber: 0.9 },
};
const JUMP: Record<string, number> = { row1: 3.8, row2: 3.88, row3: 3.96, row4: 4.04, 'teacher-left': 3.86 };
const COINS = Array.from({ length: FAMILIES }, (_, i) => {
  const x = i / (FAMILIES - 1), side = i % 3;
  return {
    land: 1.72 + 1.58 * (1 - (1 - x) ** 1.4), fly: 0.8 - 0.22 * x, off: (chance(i, 2) - 0.5) * 1.1, turn: chance(i, 3) * 6, spin: (2.2 + 2 * chance(i, 4)) * PI, tilt: (chance(i, 5) - 0.5) * 70, near: 1.5 + 0.7 * chance(i, 6), high: 0.08 * chance(i, 7),
    from: side === 0 ? [-0.08, -0.05 + 0.5 * chance(i, 1)] as const : side === 1 ? [1.08, -0.1 + 0.45 * chance(i, 1)] as const : [0.12 + 0.76 * chance(i, 1), -0.42] as const,
  };
});

/** Puts the photo into `root` and plays it, or shows it at rest at once. Returns what stops it. */
export function playPhoto(root: HTMLElement, name: SceneName, still: boolean): () => void {
  const scene = layers[name], up = UP[name], phone = name === 'phone', parts: Record<string, Part> = {};
  const place = (at: Place, file?: string): Part => {
    const el = document.createElement('div'); Object.assign(el.style, { left: `${at.x * 100}%`, top: `${at.y * 100}%`, width: `${at.w * 100}%`, height: `${at.h * 100}%`, zIndex: String(at.z) });
    if (file) el.append(picture(file)); return { el, at };
  };
  const picture = (file: string) => { const i = new Image(); i.alt = ''; i.decoding = 'async'; i.src = files[`./${file}`]!; return i; };

  for (const l of scene.layers) {
    let part: Part;
    if (l.name === 'green') { // sinks and rises behind a window as wide as the pot, so it never hangs out below
      const y = scene.level.full, h = l.y + l.h - y; part = place({ ...l, y, h }, l.file); part.el.style.overflow = 'hidden';
      Object.assign((part.el.firstChild as HTMLElement).style, { position: 'absolute', left: '0', top: `${((l.y - y) / h) * 100}%`, height: `${(l.h / h) * 100}%` });
    } else part = place(l, l.file);
    part.el.className = l.name; parts[l.name] = part;
  }
  const coins = COINS.map(() => { const { el } = place({ x: 0, y: 0, w: scene.coin.w, h: scene.coin.h, z: scene.coin.z }); el.className = 'coin'; el.append(...scene.coin.views.map((v) => picture(v.file))); return el; });
  const rings = [0, 1].map(() => { const w = phone ? 2.2 : 1.15, h = (w * scene.width) / scene.height, { el } = place({ x: scene.tap.x - w / 2, y: scene.tap.y - h / 2, w, h, z: parts.terminal!.at.z }); el.className = 'ring'; return el; });
  const shown = Object.values(parts).map((p) => p.el); shown.splice(shown.indexOf(parts.terminal!.el), 0, ...rings); root.replaceChildren(...shown, ...coins);

  let W = 0, H = 0;
  /** Moves a part about a point of the photo. */
  const about = ({ el, at }: Part, x: number, y: number, transform: string, opacity: number) => { el.style.transformOrigin = `${(x - at.x) * W}px ${(y - at.y) * H}px`; el.style.transform = transform; el.style.opacity = String(opacity); };
  const rise = (t: number) => { const s = spring(t); return [1 + (1 - s) * 0.16, s] as const; };

  function pose(T: number) {
    W = root.clientWidth; H = (W * scene.height) / scene.width;
    parts.shadow!.el.style.opacity = String(smooth(0.12, 0.75, T)); parts['shadow-front']!.el.style.opacity = String(smooth(0.7, 1.15, T));
    for (const [who, at] of Object.entries(JUMP)) {
      const part = parts[who]; if (!part) continue;
      const a = part.at, [sx, sy] = rise(T - up[who]!), air = 0.4, j = T - at, u = j / air, high = (who === 'teacher-left' ? 0.018 : 0.03) * (phone ? 0.8 : 1.1);
      const y = u > 0 && u < 1 ? 4 * u * (1 - u) * high : 0, squash = (j < 0 && j > -0.12 ? sin(((j + 0.12) / 0.12) * PI) * 0.045 : 0) + (j >= air ? kick(j - air, 24, 10) * 0.05 : 0);
      about(part, a.x + a.w / 2, a.y + a.h, `translateY(${-y * H}px) scale(${sx * (1 + squash * 0.5)},${sy * (1 - squash)})`, T > up[who]! ? 1 : 0);
    }

    // The pot fills with every coin that lands, and gives way a little each time. What the card pays goes out of it.
    let landed = 0, bump = 0, sway = 0;
    for (const c of COINS) { const t = T - c.land - 0.09; landed += smooth(0, 0.2, t); bump += kick(t) * 0.022; sway += kick(t, 22, 8) * c.off * 0.5; }
    bump = max(-0.04, min(0.04, bump));
    const { land, level, potBase: { x: bx, y: by } } = scene, [px, py] = rise(T - up.pot!), there = T > up.pot! ? 1 : 0;
    const spent = smooth(TAP + 0.2, TAP + 1.2, T) * (HOTEL.cents / (EACH * FAMILIES)), full = 0.05 + 0.95 * (landed / FAMILIES) * (1 - spent), drop = (1 - full) * (level.empty - level.full) * H + kick(T - 3.4, 20, 6) * 0.004 * H, round = full * 0.735, wide = (round < 0.21 ? 0.355 + sqrt(0.0441 - (0.21 - round) ** 2) : 0.565) / 0.565;
    const pot = `rotate(${sway}deg) scale(${px * (1 + bump * 0.6)},${py * (1 - bump)})`, middle = (level.full - by) * H, top = `${pot} translateY(${drop + middle}px) scale(${wide}) translateY(${-middle}px)`;
    about(parts['pot-back']!, bx, by, pot, there); about(parts['pot-front']!, bx, by, pot, there);
    about(parts.green!, bx, by, `${pot} translateY(${drop}px)`, there); (parts.green!.el.firstChild as HTMLElement).style.transform = `translateY(${-drop}px)`;
    about(parts['green-top']!, bx, by, top, there); about(parts['pot-coins']!, bx, by, top, smooth(2.5, 5, landed) * (1 - smooth(TAP + 0.2, TAP + 0.7, T)));

    // The coins: on a curve into the pot, turning, with the drawing that fits the turn.
    COINS.forEach((c, i) => {
      const el = coins[i]!, u = (T - (c.land - c.fly)) / c.fly; if (u <= 0 || T > c.land + 0.13) { el.style.opacity = '0'; return; }
      const goal = land.x + c.off * scene.rim.halfWidth; let x = goal, y = land.y, s = 1;
      if (u < 1) { const k = u ** 1.18, q = 1 - k, mx = goal + (c.from[0] - goal) * 0.34, my = land.y - (phone ? 0.5 : 0.66) - c.high; x = q * q * c.from[0] + 2 * q * k * mx + k * k * goal; y = q * q * c.from[1] + 2 * q * k * my + k * k * land.y; s = c.near + (1 - c.near) * min(1, k * 1.15); }
      else y += (level.full + drop / H - land.y) * min(1, (T - c.land) / 0.1);
      const w = abs(cos(c.turn + c.spin * u)), view = w > 0.93 ? 0 : w > 0.68 ? 1 : w > 0.26 ? 2 : 3, squeeze = (w * 0.98 + 0.13 * sin(acos(min(1, w)))) / [1, 0.95, 0.62, 0.2][view]!;
      [...el.children].forEach((v, k) => { (v as HTMLElement).style.opacity = k === view ? '1' : '0'; });
      el.style.opacity = '1'; el.style.transform = `translate(${(x - scene.coin.w / 2) * W}px,${(y - scene.coin.h / 2) * H}px) rotate(${c.tilt * (0.4 + 0.6 * u)}deg) scale(${s * max(0.55, min(1.35, squeeze))},${s})`;
    });

    // Ms Weber holds the card to the terminal, and it says: paid.
    const before = parts['teacher-right-a']!, after = parts['teacher-right-b']!, [wx, wy] = rise(T - up.weber!), fx = after.at.x + 0.12 * after.at.w, fy = after.at.y + after.at.h, w = T - TAP, hit = w >= 0, hop = (T - JUMP.row1! - 0.3) / 0.36;
    about(before, fx, fy, `rotate(${-1.6 * smooth(3.2, 3.38, T) * (1 - smooth(3.4, TAP, T)) + 1.5 * smooth(3.4, TAP, T)}deg) scale(${wx},${wy})`, T > up.weber! && !hit ? 1 : 0);
    about(after, fx, fy, `translateY(${-(hop > 0 && hop < 1 ? 4 * hop * (1 - hop) * 0.012 : 0) * H}px) rotate(${-1.6 * exp(-14 * max(0, w)) * cos(22 * max(0, w))}deg)`, hit ? 1 : 0);
    const [tx, ty] = rise(T - up.terminal!), push = kick(w, 24, 8), t = parts.terminal!.at, terminal = `rotate(${push * 1.6}deg) scale(${tx * (1 + push * 0.03)},${ty * (1 - push * 0.05)})`;
    about(parts.terminal!, t.x + t.w / 2, t.y + t.h, terminal, T > up.terminal! ? 1 : 0); about(parts['terminal-paid']!, t.x + t.w / 2, t.y + t.h, terminal, w > 0.06 ? 1 : 0);
    rings.forEach((el, i) => { const u = (w - 0.04 - i * 0.16) / 0.85; el.style.opacity = String(u > 0 && u < 1 ? (1 - u) ** 1.3 * (i ? 0.55 : 0.95) : 0); el.style.transform = `scale(${max(0.001, 0.12 + 0.88 * (1 - (1 - unit(u)) ** 2.2))})`; });
  }

  let frame = 0, start = 0, over = false; const rest = () => { over = true; cancelAnimationFrame(frame); root.classList.remove('moves'); pose(END); };
  const loop = (now: number) => { start ||= now; const T = (now - start) / 1000; if (T >= END) return rest(); pose(T); frame = requestAnimationFrame(loop); };
  const resized = () => { if (over) pose(END); }; addEventListener('resize', resized);
  let gone = false; pose(still ? END : 0);
  // It begins when every picture is there: a class without faces would be worse than a moment of sky.
  void Promise.all([...root.querySelectorAll('img')].map((i) => i.decode().catch(() => {}))).then(() => { if (gone) return; root.classList.add('there'); if (still) return rest(); root.classList.add('moves'); frame = requestAnimationFrame(loop); });
  return () => { gone = true; cancelAnimationFrame(frame); removeEventListener('resize', resized); };
}
