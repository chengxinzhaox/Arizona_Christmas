import { randomInt } from 'node:crypto';

/** Returns an integer in [0, max). */
export type RandomInt = (max: number) => number;

export const secureRandomInt: RandomInt = (max) => randomInt(max);

/** Small deterministic generator for tests and repeatable demo data. */
export function seededRandomInt(seed: number): RandomInt {
  let state = seed >>> 0;
  return (max) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

export function shuffled<T>(items: readonly T[], random: RandomInt = secureRandomInt): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = random(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}

export function randomSeed(random: RandomInt = secureRandomInt): number {
  return random(0x7fffffff);
}

/**
 * Pairs everyone as one closed ring: each id guards the next one.
 * A single ring means nobody guards themselves and, from three people up,
 * no two people guard each other.
 */
export function guardianRing(ids: readonly number[], random: RandomInt = secureRandomInt): Map<number, number> {
  if (ids.length < 2) throw new Error('At least two people are needed');
  if (new Set(ids).size !== ids.length) throw new Error('Duplicate participant');
  const order = shuffled(ids, random);
  const pairs = new Map<number, number>();
  order.forEach((angel, index) => {
    pairs.set(angel, order[(index + 1) % order.length]!);
  });
  return pairs;
}

/**
 * Orders ballots for the on-screen count so the outcome stays open as long as possible:
 * a winner may only draw level with the best of the rest until the rest have run out,
 * so the deciding votes always land last.
 */
export function suspenseOrder(ballots: readonly number[], random: RandomInt = secureRandomInt): number[] {
  const remaining = new Map<number, number>();
  for (const candidate of ballots) remaining.set(candidate, (remaining.get(candidate) ?? 0) + 1);
  const top = Math.max(0, ...remaining.values());
  const winners = new Set([...remaining].filter(([, count]) => count === top).map(([candidate]) => candidate));
  const shown = new Map<number, number>();
  const sequence: number[] = [];

  while (sequence.length < ballots.length) {
    const others = [...remaining].filter(([candidate, left]) => left > 0 && !winners.has(candidate));
    const bestOther = Math.max(0, ...[...shown].filter(([candidate]) => !winners.has(candidate)).map(([, n]) => n));
    const pool = [...others];
    for (const winner of winners) {
      const left = remaining.get(winner) ?? 0;
      if (left === 0) continue;
      if (others.length === 0 || (shown.get(winner) ?? 0) < bestOther) pool.push([winner, left]);
    }
    // Weight by ballots left so nobody's count finishes long before the others.
    const weight = pool.reduce((sum, [, left]) => sum + left, 0);
    let pick = random(weight);
    let chosen = pool[0]![0];
    for (const [candidate, left] of pool) {
      if (pick < left) {
        chosen = candidate;
        break;
      }
      pick -= left;
    }
    remaining.set(chosen, remaining.get(chosen)! - 1);
    shown.set(chosen, (shown.get(chosen) ?? 0) + 1);
    sequence.push(chosen);
  }
  return sequence;
}

export function tally(ballots: readonly number[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const candidate of ballots) counts.set(candidate, (counts.get(candidate) ?? 0) + 1);
  return counts;
}

export function leaders(counts: Map<number, number>): number[] {
  const top = Math.max(0, ...counts.values());
  if (top === 0) return [];
  return [...counts].filter(([, count]) => count === top).map(([candidate]) => candidate);
}
