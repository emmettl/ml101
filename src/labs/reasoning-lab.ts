import {
  DEFAULTS,
  LENGTHS,
  evaluate,
  learn,
  recallShare,
  type Attempt,
  type Learning,
  type Outcome,
  type Settings,
} from "../reasoning/engine";
import source from "../reasoning/engine.ts?raw";
import { drawOutcome } from "../reasoning/view";
import { mountCodePeek } from "../shared/codepeek";
import { byId, renderControls, renderStats, type ControlSpec } from "../shared/controls";
import { initLabPage } from "../shared/lab";
import { createPlot, redrawOnResize } from "../shared/plot";

interface Params extends Record<string, number | string> {
  answering: string;
  charge: number;
  slip: number;
  seen: string;
  attempts: number;
  learningRate: number;
  show: number;
  run: number;
}

const defaults: Params = {
  answering: "choose",
  charge: DEFAULTS.charge,
  slip: DEFAULTS.slip,
  seen: String(DEFAULTS.seen),
  attempts: DEFAULTS.attempts,
  learningRate: DEFAULTS.learningRate,
  show: 5,
  run: 1,
};
const params: Params = { ...defaults };
const percent = (value: number): string => `${Math.round(value * 100)}%`;
const count = (value: number): string => value.toLocaleString("en-GB");

const SEEN_OPTIONS: [number, string][] = [
  [10_000, "10 thousand sums of each length"],
  [1_000_000, "1 million of each length"],
  [100_000_000, "100 million of each length"],
  [10_000_000_000, "10 billion of each length"],
];

const controls: ControlSpec<Params>[] = [
  {
    type: "select",
    key: "answering",
    label: "How it may answer",
    options: [
      { value: "choose", label: "It chooses: working first, or the answer at once" },
      { value: "at-once", label: "The answer at once, every time" },
    ],
  },
  {
    type: "range",
    key: "charge",
    label: "Charge per line of working",
    min: 0,
    max: 0.3,
    step: 0.01,
    format: (value) => value.toFixed(2),
    help: "Taken off the reward of 1 for a right answer. Thinking costs time and money in a real product.",
  },
  {
    type: "range",
    key: "slip",
    label: "Chance of a slip on each line of working",
    min: 0,
    max: 0.1,
    step: 0.01,
    format: percent,
  },
  {
    type: "select",
    key: "seen",
    label: "Longer sums seen in pretraining",
    options: SEEN_OPTIONS.map(([value, label]) => ({ value: String(value), label })),
    help: "Every sum up to two digits is always known. More reading means more longer sums can be recalled.",
  },
  {
    type: "range",
    key: "attempts",
    label: "Practice attempts, each marked on its answer",
    min: 500,
    max: 12_000,
    step: 500,
    format: count,
  },
  {
    type: "range",
    key: "learningRate",
    label: "Learning rate: how far each mark moves a knob",
    min: 0.1,
    max: 2,
    step: 0.1,
    format: (value) => value.toFixed(1),
  },
  {
    type: "range",
    key: "show",
    label: "Sum to show below",
    min: 1,
    max: 6,
    step: 1,
    format: (value) => `${value} digit${value === 1 ? "" : "s"}`,
  },
  {
    type: "range",
    key: "run",
    label: "Which run",
    min: 1,
    max: 5,
    step: 1,
    format: (value) => `run ${value}`,
    help: "The same settings with different practice sums and coin flips. Compare runs before trusting a number.",
  },
];

const outcomeChart = byId<SVGSVGElement>("reason-chart");
const historyChart = byId<SVGSVGElement>("reason-history");
let learning: Learning;
let outcome: Outcome;
let frame = 0;

const settings = (): Settings => ({
  charge: params.charge,
  slip: params.slip,
  seen: Number(params.seen),
  working: params.answering === "choose",
  attempts: params.attempts,
  learningRate: params.learningRate,
  seed: DEFAULTS.seed + (params.run - 1) * 7919,
});

const lengthsWhere = (test: (index: number) => boolean) =>
  LENGTHS.filter((_, index) => test(index));

function span(lengths: readonly number[]): string {
  if (!lengths.length) return "none";
  const first = lengths[0];
  const last = lengths.at(-1)!;
  return first === last ? `${first} digits` : `${first} to ${last} digits`;
}

function transcript(example: Attempt): string {
  const question = `${count(example.a)} + ${count(example.b)} = ?`;
  const answer = `Answer: ${count(example.answer)}  (${example.correct ? "right" : `wrong: it is ${count(example.a + example.b)}`})`;
  return example.wroteWorking
    ? [question, ...example.lines.map((line) => `  ${line}`), answer].join("\n")
    : [question, "  (no working)", answer].join("\n");
}

function averageReward(): number {
  const charge = params.charge;
  return (
    LENGTHS.reduce(
      (sum, _, index) => sum + outcome.accuracy[index] - charge * outcome.lines[index],
      0,
    ) / LENGTHS.length
  );
}

function drawHistory(): void {
  const last = learning.history.at(-1)?.attempt ?? 1;
  const plot = createPlot(historyChart, {
    base: { width: 900, height: 260 },
    xRange: [0, Math.max(1, last)],
    yRange: [0, 1],
    xLabel: "Practice attempts",
    yLabel: "Chance of writing working",
    xFormat: (value) => count(Math.round(value)),
    yTicks: [0, 0.5, 1],
    yFormat: percent,
  });
  const series: [number, string][] = [
    [2, "held"],
    [4, "train"],
    [6, "path"],
  ];
  for (const [length, kind] of series) {
    const index = LENGTHS.indexOf(length as (typeof LENGTHS)[number]);
    plot.line(
      learning.history.map((snapshot) => [snapshot.attempt, snapshot.thinks[index]] as const),
      kind,
    );
  }
}

function story(thinksOn: readonly number[]): string {
  const s = settings();
  if (!s.working)
    return `Forced to answer at once, it can only recall. It knows every sum up to two digits${recallShare(3, s.seen) >= 1 ? ", and has read enough to recall every three-digit sum too" : ""}. Beyond what it has seen it invents digits, and it gets ${percent(outcome.accuracy.at(-1)!)} of six-digit sums right. No amount of practice changes that: one step is not enough to add six digits.`;
  const recalled = lengthsWhere((index) => recallShare(LENGTHS[index], s.seen) >= 0.99);
  const parts = [
    `After ${count(s.attempts)} practice sums, each marked only on its final answer${s.charge > 0 ? ` less ${s.charge.toFixed(2)} a line of working` : ""}, it writes working on ${thinksOn.length ? span(thinksOn) : "nothing"} and answers ${recalled.length ? `sums up to ${recalled.at(-1)} digits` : "the rest"} from memory.`,
  ];
  if (recalled.length > 2)
    parts.push(
      `It has read so much that it can recall every ${span(recalled.slice(2))} sum, so working there would only cost lines. A model that remembers more thinks less.`,
    );
  if (thinksOn.length && thinksOn.at(-1)! < 6)
    parts.push(
      `On the longest sums, working costs more than a right answer earns, so it has stopped trying them. That is what the reward asks for.`,
    );
  if (s.slip >= 0.05)
    parts.push(
      `Slips add up: with ${percent(s.slip)} a line, six lines of working come out right only ${percent((1 - s.slip) ** 6)} of the time, and still beat guessing.`,
    );
  const unsettled = LENGTHS.some((_, index) => {
    const chance = outcome.thinks[index];
    return chance > 0.2 && chance < 0.8;
  });
  if (unsettled)
    parts.push(
      "Some lengths have not made up their mind yet: more practice, or a larger learning rate, would settle them.",
    );
  parts.push(`It gets ${percent(outcome.overall)} of fresh sums right.`);
  return parts.join(" ");
}

function draw(): void {
  const s = settings();
  learning = learn(s);
  outcome = evaluate(learning.thinks, s.seed, 400, s);
  drawOutcome(outcomeChart, outcome);
  drawHistory();
  const thinksOn = lengthsWhere((index) => outcome.thinks[index] > 0.5);
  const lines = outcome.lines.reduce((sum, value) => sum + value, 0) / outcome.lines.length;
  renderStats(byId("reason-stats"), [
    {
      label: "Right on fresh sums",
      value: percent(outcome.overall),
      tone: outcome.overall >= 0.9 ? "good" : outcome.overall < 0.6 ? "bad" : undefined,
    },
    { label: "Lines of working per answer", value: lines.toFixed(1) },
    { label: "Writes working on", value: s.working ? span(thinksOn) : "not allowed" },
    { label: "Reward per answer", value: averageReward().toFixed(2) },
  ]);
  byId("reason-transcript").textContent = transcript(outcome.examples[params.show - 1]);
  byId("reason-transcript-label").textContent =
    `A fresh ${params.show}-digit sum, as the trained model answered it`;
  byId("reason-outcome").textContent = story(thinksOn);
  byId("reason-ledger").replaceChildren(
    ...LENGTHS.map((length, index) => {
      const row = document.createElement("tr");
      const cells = [
        `${length} digit${length === 1 ? "" : "s"}`,
        percent(recallShare(length, s.seen)),
        percent(outcome.thinks[index]),
        percent(outcome.accuracy[index]),
        outcome.lines[index].toFixed(1),
        (outcome.accuracy[index] - s.charge * outcome.lines[index]).toFixed(2),
      ];
      row.append(
        ...cells.map((value, column) => {
          const cell = document.createElement(column === 0 ? "th" : "td");
          if (column === 0) cell.scope = "row";
          cell.textContent = value;
          return cell;
        }),
      );
      return row;
    }),
  );
  byId("reason-name").textContent = s.working
    ? `Marked on the answer, charged ${s.charge.toFixed(2)} a line`
    : "The answer at once, every time";
  byId("reason-description").textContent = s.working
    ? `${count(s.attempts)} practice sums of one to six digits. It writes working on ${thinksOn.length ? span(thinksOn) : "nothing"} and gets ${percent(outcome.overall)} of fresh sums right, at ${lines.toFixed(1)} lines of working per answer.`
    : `No working allowed. It gets ${percent(outcome.overall)} of fresh sums right, all of them from memory.`;
  byId("reason-simulation-status").textContent =
    `Current · ${s.working ? "chooses" : "at once"} · charge ${s.charge.toFixed(2)} · slip ${percent(s.slip)} · ${count(s.seen)} seen · ${count(s.attempts)} attempts · rate ${s.learningRate.toFixed(1)} · run ${params.run}`;
}

function schedule(): void {
  byId("reason-simulation-status").textContent = "Calculating…";
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}

const panel = renderControls(byId("reason-controls"), "reason", controls, params, schedule);

byId("reason-reset").addEventListener("click", () => {
  Object.assign(params, defaults);
  panel.sync();
  schedule();
});

mountCodePeek(byId("code-peek"), {
  summary: "the whole training loop: attempt, mark the answer, nudge one knob",
  source,
  marker: "reasoning",
  pythonCaption: "The same policy-gradient update, as it is usually written",
  python: `import math, random

knobs = [0.0] * 6          # one per length of sum: log-odds of writing working
baseline = [0.0] * 6       # running average reward, per length

for step in range(6000):
    i = random.randrange(6)
    chance = 1 / (1 + math.exp(-knobs[i]))
    think = random.random() < chance
    right, lines = attempt(sum_of_length(i + 1), think)
    reward = (1 if right else 0) - charge * lines      # only the answer is marked
    # REINFORCE: push the choice made towards more likely if it beat the average
    knobs[i] += rate * (reward - baseline[i]) * ((1 if think else 0) - chance)
    baseline[i] += 0.05 * (reward - baseline[i])`,
});

draw();
redrawOnResize([outcomeChart, historyChart], () => {
  drawOutcome(outcomeChart, outcome);
  drawHistory();
});
initLabPage();
