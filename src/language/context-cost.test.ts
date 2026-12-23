import { describe, expect, it } from "vitest";
import {
  HEAD,
  LONG_CONTEXT,
  attend,
  attentionOperations,
  growth,
  randomRows,
} from "./context-cost";

/** The textbook way, for checking: every score, a softmax, then the blend. */
function plainAttention(q: Float32Array, k: Float32Array, v: Float32Array, length: number) {
  const out = new Float64Array(length * HEAD);
  for (let i = 0; i < length; i += 1) {
    const scores = Array.from({ length }, (_, j) => {
      let score = 0;
      for (let c = 0; c < HEAD; c += 1) score += q[i * HEAD + c] * k[j * HEAD + c];
      return score / Math.sqrt(HEAD);
    });
    const top = Math.max(...scores);
    const weights = scores.map((score) => Math.exp(score - top));
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    for (let j = 0; j < length; j += 1)
      for (let c = 0; c < HEAD; c += 1) out[i * HEAD + c] += (weights[j] / total) * v[j * HEAD + c];
  }
  return out;
}

describe("one attention head", () => {
  it("does four times the arithmetic when the context doubles", () => {
    expect(attentionOperations(2048) / attentionOperations(1024)).toBe(4);
    expect(attentionOperations(1024)).toBe(4 * 1024 * 1024 * 64);
  });

  it("gives the textbook answer with its running softmax", () => {
    const length = 48;
    const q = randomRows(length, 1);
    const k = randomRows(length, 2);
    const v = randomRows(length, 3);
    const out = new Float32Array(length * HEAD);
    attend(q, k, v, length, out);
    const expected = plainAttention(q, k, v, length);
    let worst = 0;
    for (let index = 0; index < out.length; index += 1)
      worst = Math.max(worst, Math.abs(out[index] - expected[index]));
    expect(worst).toBeLessThan(1e-5);
  });
});

describe("reading the timings", () => {
  it("finds a fourfold step per doubling once fixed costs stop mattering", () => {
    // Fixed cost of 0.1 ms plus a part that grows as n².
    const timings = [128, 256, 512, 1024, 2048].map((size) => ({
      size,
      seconds: 1e-4 + 1e-8 * size * size,
    }));
    const result = growth(timings);
    expect(result.perDoubling).toHaveLength(4);
    expect(result.perDoubling[0].ratio).toBeLessThan(3.5);
    expect(result.settled).toBeGreaterThan(3.7);
    expect(result.settled).toBeLessThan(4);
    expect(result.longContextSeconds).toBeCloseTo(
      (1e-4 + 1e-8 * 2048 ** 2) * (LONG_CONTEXT / 2048) ** 2,
    );
  });

  it("says nothing it cannot back with two lengths", () => {
    expect(growth([{ size: 128, seconds: 0.01 }]).settled).toBeUndefined();
    expect(growth([]).longContextSeconds).toBeUndefined();
  });
});
