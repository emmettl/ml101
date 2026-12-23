/**
 * Lesson 15's engine: a model that may write its working before it answers, and learns when to
 * from nothing but a check on the final answer. No browser globals.
 *
 * The "model" is a deliberately small caricature of a language model, with two honest limits:
 * - Answering at once, it can only recall. It has seen every sum of numbers up to two digits,
 *   and a fixed number of longer ones; any other sum it answers with a plausible-looking guess.
 * - Writing working, it does one column of the sum per line, which is within what one step can
 *   do, but each line has a small chance of a slip, so long working can go wrong.
 *
 * What it learns is one knob per length of sum: how likely it is to write working. Each attempt is
 * marked only on its final answer, right or wrong, minus an optional charge per line of working.
 * Attempts that beat the average for their length make their choice more likely; that is the
 * policy-gradient rule (REINFORCE) behind training on checkable problems.
 */

import { seededRandom, type Random } from "../shared/random";

export const LENGTHS = [1, 2, 3, 4, 5, 6] as const;
/** Longer sums the model happened to see during "pretraining", for each length. */
export const SEEN_PER_LENGTH = 10_000;
/** Chance that one line of working goes wrong. */
export const SLIP = 0.02;

export interface Settings {
  /** Deducted from the reward for each line of working written. */
  charge: number;
  /** Chance that one line of working goes wrong. */
  slip: number;
  /** Longer sums seen in pretraining, for each length. */
  seen: number;
  /** Whether working is allowed at all. */
  working: boolean;
  attempts: number;
  learningRate: number;
  seed: number;
}

export const DEFAULTS: Settings = {
  charge: 0.02,
  slip: SLIP,
  seen: SEEN_PER_LENGTH,
  working: true,
  attempts: 6000,
  learningRate: 0.5,
  seed: 20261223,
};

export interface Attempt {
  a: number;
  b: number;
  wroteWorking: boolean;
  lines: string[];
  answer: number;
  correct: boolean;
}

export function smallest(length: number): number {
  return length === 1 ? 0 : 10 ** (length - 1);
}

export function problem(length: number, random: Random): [number, number] {
  const low = smallest(length);
  const span = 10 ** length - low;
  return [low + Math.floor(random() * span), low + Math.floor(random() * span)];
}

/** Share of all sums of this length the model has seen, and so can recall. */
export function recallShare(length: number, seen = SEEN_PER_LENGTH): number {
  if (length <= 2) return 1;
  const pairs = (10 ** length - smallest(length)) ** 2;
  return Math.min(1, seen / pairs);
}

function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x632be5ab, 0xc2b2ae35);
  h ^= h >>> 15;
  h = Math.imul(h, 0x27d4eb2f);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

/** Whether this exact sum was among those seen in pretraining. Fixed for a given pair. */
export function recalls(a: number, b: number, length: number, seen = SEEN_PER_LENGTH): boolean {
  return hash(a, b) < recallShare(length, seen);
}

/** Answer at once: recall if it can, otherwise keep the first two digits and invent the rest. */
export function answerAtOnce(
  a: number,
  b: number,
  length: number,
  random: Random,
  seen = SEEN_PER_LENGTH,
): number {
  const sum = a + b;
  if (recalls(a, b, length, seen)) return sum;
  const digits = String(sum).split("");
  for (let index = 2; index < digits.length; index += 1)
    digits[index] = String(Math.floor(random() * 10));
  const guess = Number(digits.join(""));
  return guess === sum ? sum + 10 : guess;
}

/** Write the working, one column per line, right to left. Each line may slip by one. */
export function answerWithWorking(
  a: number,
  b: number,
  random: Random,
  slip = SLIP,
): Omit<Attempt, "wroteWorking"> {
  const lines: string[] = [];
  const width = Math.max(String(a).length, String(b).length);
  let carry = 0;
  let answer = 0;
  for (let column = 0; column < width; column += 1) {
    const x = Math.floor(a / 10 ** column) % 10;
    const y = Math.floor(b / 10 ** column) % 10;
    let total = x + y + carry;
    if (random() < slip) total += random() < 0.5 ? 1 : -1;
    total = Math.max(0, total);
    const digit = total % 10;
    const plus = carry ? ` + ${carry} carried` : "";
    carry = total >= 10 ? 1 : 0;
    answer += digit * 10 ** column;
    lines.push(`${x} + ${y}${plus} = ${total}: write ${digit}${carry ? ", carry 1" : ""}`);
  }
  answer += carry * 10 ** width;
  return { a, b, lines, answer, correct: answer === a + b };
}

export function attempt(
  a: number,
  b: number,
  length: number,
  writeWorking: boolean,
  random: Random,
  limits: { slip?: number; seen?: number } = {},
): Attempt {
  if (writeWorking) return { ...answerWithWorking(a, b, random, limits.slip), wroteWorking: true };
  const answer = answerAtOnce(a, b, length, random, limits.seen);
  return { a, b, lines: [], answer, correct: answer === a + b, wroteWorking: false };
}

const sigmoid = (value: number) => 1 / (1 + Math.exp(-value));

export interface Outcome {
  /** For each length, the trained chance of writing working. */
  thinks: number[];
  /** For each length, the share of fresh sums answered correctly. */
  accuracy: number[];
  /** For each length, the average lines of working written on fresh sums. */
  lines: number[];
  /** Share of fresh sums answered correctly, all lengths together. */
  overall: number;
  /** One fresh attempt at each length, to show. */
  examples: Attempt[];
}

export interface Snapshot {
  /** Attempts made so far. */
  attempt: number;
  /** Chance of writing working, for each length, at this point. */
  thinks: number[];
  /** Average reward over the attempts since the last snapshot. */
  reward: number;
}

export interface Learning {
  thinks: number[];
  history: Snapshot[];
}

// peek:start reasoning
/** Train the one-knob-per-length policy, marking only the final answer. */
export function learn(settings: Settings, snapshots = 40): Learning {
  const random = seededRandom(settings.seed);
  const knobs = LENGTHS.map(() => 0);
  const baseline = LENGTHS.map(() => 0);
  const chances = () => knobs.map((knob) => (settings.working ? sigmoid(knob) : 0));
  const history: Snapshot[] = [{ attempt: 0, thinks: chances(), reward: 0 }];
  const every = Math.max(1, Math.round(settings.attempts / snapshots));
  let earned = 0;
  for (let step = 0; step < settings.attempts; step += 1) {
    const index = Math.floor(random() * LENGTHS.length);
    const length = LENGTHS[index];
    const [a, b] = problem(length, random);
    const chance = settings.working ? sigmoid(knobs[index]) : 0;
    const think = random() < chance;
    const result = attempt(a, b, length, think, random, settings);
    // The only feedback: was the final answer right? Less a charge per line of working.
    const reward = (result.correct ? 1 : 0) - settings.charge * result.lines.length;
    // Better than usual for this length? Make that choice more likely. Worse? Less likely.
    if (settings.working)
      knobs[index] +=
        settings.learningRate * (reward - baseline[index]) * ((think ? 1 : 0) - chance);
    baseline[index] += 0.05 * (reward - baseline[index]);
    earned += reward;
    if ((step + 1) % every === 0 || step + 1 === settings.attempts) {
      const since = step + 1 - history[history.length - 1].attempt;
      history.push({ attempt: step + 1, thinks: chances(), reward: earned / since });
      earned = 0;
    }
  }
  return { thinks: chances(), history };
}
// peek:end

export function train(settings: Settings): number[] {
  return learn(settings).thinks;
}

export function evaluate(
  thinks: readonly number[],
  seed: number,
  perLength = 400,
  limits: { slip?: number; seen?: number } = {},
): Outcome {
  const random = seededRandom(seed ^ 0x5bd1e995);
  const accuracy: number[] = [];
  const lines: number[] = [];
  const examples: Attempt[] = [];
  LENGTHS.forEach((length, index) => {
    let right = 0;
    let written = 0;
    for (let trial = 0; trial < perLength; trial += 1) {
      const [a, b] = problem(length, random);
      const result = attempt(a, b, length, random() < thinks[index], random, limits);
      if (trial === 0) examples.push(result);
      right += result.correct ? 1 : 0;
      written += result.lines.length;
    }
    accuracy.push(right / perLength);
    lines.push(written / perLength);
  });
  const overall = accuracy.reduce((sum, value) => sum + value, 0) / accuracy.length;
  return { thinks: [...thinks], accuracy, lines, overall, examples };
}

export function run(settings: Settings): Outcome {
  return evaluate(train(settings), settings.seed, 400, settings);
}
