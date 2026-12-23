/**
 * The Attention Lab's "Your chip" panel: what one attention head costs as the context grows.
 * Every token's query is compared with every token's key, so n tokens make n × n comparisons and
 * doubling the context should roughly quadruple the work. The lab times that on this machine's
 * CPU and, where the browser offers WebGPU, its GPU. Pure arithmetic, no browser globals; the
 * timing lives in `context-cost-gpu.ts` and the lab's CPU worker.
 */

import { seededRandom } from "../shared/random";
import type { Timing } from "../scale/chip";

/** Numbers per query, key and value: a typical size for one head of a real model. */
export const HEAD = 64;
/** Context lengths timed on the CPU. A plain loop at 4,096 tokens takes several seconds. */
export const CPU_LENGTHS: readonly number[] = [128, 256, 512, 1024, 2048];
/** Context lengths timed on the GPU. Each is a multiple of the 64-worker teams the kernel uses. */
export const GPU_LENGTHS: readonly number[] = [128, 256, 512, 1024, 2048, 4096, 8192, 16384];
/** The context used to check that the GPU's answer agrees with the CPU's. */
export const CHECK_LENGTH = 256;
/** A context window of the size products advertise, for the extrapolation. */
export const LONG_CONTEXT = 1_000_000;

/** `length` rows of `HEAD` numbers between −1 and 1, the same every time for a given seed. */
export function randomRows(length: number, seed: number): Float32Array {
  const random = seededRandom(seed);
  const rows = new Float32Array(length * HEAD);
  for (let index = 0; index < rows.length; index += 1) rows[index] = random() * 2 - 1;
  return rows;
}

// peek:start context
/**
 * One head over n tokens: n × n query–key products of HEAD numbers each, then the same again to
 * blend the values. Two operations (a multiply and an add) per number.
 */
export function attentionOperations(length: number): number {
  return 4 * length * length * HEAD;
}

/**
 * The CPU way. For each token, walk every key, keep a running softmax (rescaling when a larger
 * score turns up) and a running blend of the values. `out` receives one blended row per token.
 */
export function attend(
  q: Float32Array,
  k: Float32Array,
  v: Float32Array,
  length: number,
  out: Float32Array,
): void {
  const scale = 1 / Math.sqrt(HEAD);
  const blend = new Float64Array(HEAD);
  for (let i = 0; i < length; i += 1) {
    blend.fill(0);
    let best = -Infinity;
    let total = 0;
    for (let j = 0; j < length; j += 1) {
      let score = 0;
      for (let c = 0; c < HEAD; c += 1) score += q[i * HEAD + c] * k[j * HEAD + c];
      score *= scale;
      const top = Math.max(best, score);
      const fade = Math.exp(best - top);
      const weight = Math.exp(score - top);
      total = total * fade + weight;
      for (let c = 0; c < HEAD; c += 1) blend[c] = blend[c] * fade + weight * v[j * HEAD + c];
      best = top;
    }
    for (let c = 0; c < HEAD; c += 1) out[i * HEAD + c] = blend[c] / total;
  }
}

/** The GPU way: one worker per token, all tokens at once, each doing exactly the loop above. */
export const ATTEND_WGSL = /* wgsl */ `
@group(0) @binding(0) var<storage, read> q: array<f32>;
@group(0) @binding(1) var<storage, read> k: array<f32>;
@group(0) @binding(2) var<storage, read> v: array<f32>;
@group(0) @binding(3) var<storage, read_write> out: array<f32>;
@group(0) @binding(4) var<uniform> tokens: u32;

const HEAD = ${HEAD}u;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) cell: vec3u) {
  let i = cell.x;
  if (i >= tokens) { return; }
  let scale = 1.0 / sqrt(f32(HEAD));
  var blend: array<f32, ${HEAD}>;
  var best = -1e30;
  var total = 0.0;
  for (var j = 0u; j < tokens; j += 1u) {
    var score = 0.0;
    for (var c = 0u; c < HEAD; c += 1u) {
      score += q[i * HEAD + c] * k[j * HEAD + c];
    }
    score *= scale;
    let top = max(best, score);
    let fade = exp(best - top);
    let weight = exp(score - top);
    total = total * fade + weight;
    for (var c = 0u; c < HEAD; c += 1u) {
      blend[c] = blend[c] * fade + weight * v[j * HEAD + c];
    }
    best = top;
  }
  for (var c = 0u; c < HEAD; c += 1u) {
    out[i * HEAD + c] = blend[c] / total;
  }
}
`;
// peek:end

export interface Growth {
  /** Time ratio for each doubling of the context, from the second length timed onwards. */
  perDoubling: { length: number; ratio: number }[];
  /** The ratio over the longest doublings timed, where fixed overheads matter least. */
  settled?: number;
  /** Seconds this chip would take for one head at `LONG_CONTEXT` tokens, growing as n². */
  longContextSeconds?: number;
}

/**
 * How time grew with context. Short contexts are dominated by fixed costs (starting a job, handing
 * it to the GPU), so the settled ratio averages only the last two doublings measured.
 */
export function growth(timings: readonly Timing[]): Growth {
  const sorted = [...timings].sort((a, b) => a.size - b.size);
  const perDoubling = sorted
    .slice(1)
    .map((timing, index) => ({
      length: timing.size,
      ratio: timing.seconds / sorted[index].seconds,
      doubled: timing.size === 2 * sorted[index].size,
    }))
    .filter((step) => step.doubled)
    .map(({ length, ratio }) => ({ length, ratio }));
  const last = perDoubling.slice(-2);
  const settled = last.length
    ? Math.exp(last.reduce((sum, step) => sum + Math.log(step.ratio), 0) / last.length)
    : undefined;
  const longest = sorted.at(-1);
  return {
    perDoubling,
    settled,
    longContextSeconds: longest ? longest.seconds * (LONG_CONTEXT / longest.size) ** 2 : undefined,
  };
}
