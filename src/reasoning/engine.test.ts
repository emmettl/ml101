import { describe, expect, it } from "vitest";
import { seededRandom } from "../shared/random";
import {
  DEFAULTS,
  LENGTHS,
  answerWithWorking,
  attempt,
  learn,
  problem,
  recallShare,
  run,
} from "./engine";

const at = (values: readonly number[], length: number) => values[LENGTHS.indexOf(length as 1)];

describe("the model's two ways to answer", () => {
  it("recalls every short sum, and almost no long ones", () => {
    expect(recallShare(1)).toBe(1);
    expect(recallShare(2)).toBe(1);
    expect(recallShare(3)).toBeLessThan(0.02);
    expect(recallShare(6)).toBeLessThan(1e-7);
  });

  it("writes one correct line per column when it does not slip", () => {
    const steady = () => 0.5;
    const result = answerWithWorking(31727, 13537, steady);
    expect(result.lines).toHaveLength(5);
    expect(result.answer).toBe(45264);
    expect(result.correct).toBe(true);
    expect(result.lines[0]).toBe("7 + 7 = 14: write 4, carry 1");
  });

  it("produces numbers of the right length, and is reproducible", () => {
    const random = seededRandom(7);
    for (const length of LENGTHS) {
      const [a, b] = problem(length, random);
      expect(String(a)).toHaveLength(length);
      expect(String(b)).toHaveLength(length);
    }
    const once = attempt(123456, 654321, 6, false, seededRandom(3));
    const again = attempt(123456, 654321, 6, false, seededRandom(3));
    expect(once).toEqual(again);
  });
});

describe("training on the final answer alone", () => {
  it("cannot do long sums at once", () => {
    const outcome = run({ ...DEFAULTS, working: false });
    expect(at(outcome.accuracy, 1)).toBe(1);
    expect(at(outcome.accuracy, 2)).toBe(1);
    for (const length of [3, 4, 5, 6]) expect(at(outcome.accuracy, length)).toBeLessThan(0.05);
  });

  it("learns to write working only on the sums that need it", () => {
    const outcome = run(DEFAULTS);
    expect(at(outcome.thinks, 1)).toBeLessThan(0.2);
    expect(at(outcome.thinks, 2)).toBeLessThan(0.2);
    for (const length of [3, 4, 5, 6]) {
      expect(at(outcome.thinks, length)).toBeGreaterThan(0.95);
      expect(at(outcome.accuracy, length)).toBeGreaterThan(0.85);
    }
    expect(outcome.overall).toBeGreaterThan(0.9);
  });

  it("gives up on the longest sums when working is charged heavily enough", () => {
    const outcome = run({ ...DEFAULTS, charge: 0.2 });
    expect(at(outcome.thinks, 3)).toBeGreaterThan(0.9);
    expect(at(outcome.thinks, 6)).toBeLessThan(0.1);
    expect(at(outcome.accuracy, 6)).toBeLessThan(0.05);
  });

  it("gets long working wrong more often than short working, because slips add up", () => {
    const outcome = run({ ...DEFAULTS, charge: 0 });
    expect(at(outcome.accuracy, 6)).toBeLessThan(at(outcome.accuracy, 3));
  });
});

describe("the lab's extra knobs", () => {
  it("records the habit forming, starting from even odds", () => {
    const { history, thinks } = learn(DEFAULTS);
    expect(history[0].attempt).toBe(0);
    expect(history[0].thinks.every((chance) => chance === 0.5)).toBe(true);
    expect(history.at(-1)!.attempt).toBe(DEFAULTS.attempts);
    expect(history.at(-1)!.thinks).toEqual(thinks);
    expect(history.at(-1)!.reward).toBeGreaterThan(history[1].reward);
  });

  it("thinks less once it can recall longer sums", () => {
    const more = run({ ...DEFAULTS, seen: 1_000_000 });
    expect(recallShare(3, 1_000_000)).toBe(1);
    expect(at(more.thinks, 3)).toBeLessThan(0.1);
    expect(at(more.accuracy, 3)).toBe(1);
    expect(at(more.thinks, 4)).toBeGreaterThan(0.95);
  });

  it("gets fewer sums right when each line is more likely to slip", () => {
    expect(run({ ...DEFAULTS, slip: 0.1 }).overall).toBeLessThan(run(DEFAULTS).overall - 0.1);
    expect(run({ ...DEFAULTS, slip: 0 }).overall).toBeGreaterThan(0.99);
  });
});
