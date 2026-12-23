/**
 * Times one attention head on the CPU off the main thread, posting each context length's best
 * time as soon as it has one.
 */

import { enoughRepeats, type Timing } from "../scale/chip";
import { HEAD, attend, randomRows } from "../language/context-cost";

export interface ContextRequest {
  id: number;
  lengths: readonly number[];
  /** Context whose output is posted back, for checking the GPU against. */
  checkLength: number;
}

export type ContextReply =
  | { id: number; timing: Timing }
  | { id: number; check: Float32Array }
  | { id: number; done: true };

function run(length: number, out: Float32Array): void {
  attend(randomRows(length, 1), randomRows(length, 2), randomRows(length, 3), length, out);
}

self.onmessage = (event: MessageEvent<ContextRequest>) => {
  const { id, lengths, checkLength } = event.data;
  const check = new Float32Array(checkLength * HEAD);
  run(checkLength, check);
  self.postMessage({ id, check } satisfies ContextReply);
  for (const length of lengths) {
    const q = randomRows(length, 1);
    const k = randomRows(length, 2);
    const v = randomRows(length, 3);
    const out = new Float32Array(length * HEAD);
    attend(q, k, v, length, out);
    let best = Infinity;
    let elapsed = 0;
    let repeats = 0;
    while (!enoughRepeats(elapsed, repeats, 0.15, length >= 1024 ? 1 : 3)) {
      const start = performance.now();
      attend(q, k, v, length, out);
      const seconds = (performance.now() - start) / 1000;
      best = Math.min(best, seconds);
      elapsed += seconds;
      repeats += 1;
    }
    self.postMessage({
      id,
      timing: { size: length, seconds: Math.max(best, 1e-9) },
    } satisfies ContextReply);
    // The next length takes four times as long; stop before the page feels stuck.
    if (best > 1.5) break;
  }
  self.postMessage({ id, done: true } satisfies ContextReply);
};
