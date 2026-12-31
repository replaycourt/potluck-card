import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { EACH, FAMILIES, HOTEL } from '../src/core/example.ts';
import { JUMP, TAP, UP, type SceneName } from '../web/src/photo/clock.ts';

const at = new URL('../web/src/photo/', import.meta.url), scenes: Record<SceneName, { layers: { name: string; file: string; de?: string }[]; coin: { views: { file: string; de?: string }[] } }> = JSON.parse(readFileSync(new URL('layers.json', at), 'utf8'));

test('the class photo has every picture it names, and no other', () => {
  for (const name of ['page', 'phone'] as const) {
    const named = [...scenes[name].layers, ...scenes[name].coin.views].flatMap((p) => [p.file, ...(p.de ? [p.de] : [])]);
    assert.deepEqual(named.filter((f) => !existsSync(new URL(f, at))), []);
    assert.deepEqual(readdirSync(new URL(`${name}/`, at)).map((f) => `${name}/${f}`).sort(), [...named].sort());
    assert.equal(scenes[name].coin.views.length, 4);
  }
});

test('everybody in the class photo has a time to come up, and a time to jump', () => {
  for (const name of ['page', 'phone'] as const) {
    const there = scenes[name].layers.map((l) => l.name), up = UP[name];
    for (const who of ['back', 'steps', 'cloud-1', 'cloud-2', 'shadow', 'shadow-front', 'terminal', 'terminal-paid', 'teacher-right-a', 'teacher-right-b', 'pot-back', 'green', 'green-top', 'pot-coins', 'pot-front']) assert.ok(there.includes(who), `${name}: ${who}`);
    for (const who of there.filter((n) => /^row|^teacher-left/.test(n))) assert.ok(up[who]! < TAP && JUMP[who]! > TAP, `${name}: ${who}`);
    for (const who of ['pot', 'terminal', 'weber']) assert.ok(up[who]! < TAP, `${name}: ${who}`);
  }
});

test('the amounts drawn into the class photo are those of the example', () => {
  assert.deepEqual([FAMILIES, EACH, HOTEL.cents], [24, 15000, 228000], 'the pictures in web/src/photo have to be drawn anew');
});
