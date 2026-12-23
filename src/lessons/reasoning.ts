import { DEFAULTS, LENGTHS, run, type Attempt, type Settings } from "../reasoning/engine";
import { drawOutcome } from "../reasoning/view";
import { byId } from "../shared/controls";
import { initLessonPage } from "../shared/lesson";
import { redrawOnResize } from "../shared/plot";

const chart = byId<SVGSVGElement>("lesson-chart");
const charge = byId<HTMLInputElement>("reason-charge");
const working = byId<HTMLInputElement>("reason-working");
let frame = 0;

const percent = (share: number) => `${Math.round(share * 100)}%`;
const lengthsWhere = (test: (index: number) => boolean) =>
  LENGTHS.filter((_, index) => test(index));

function span(lengths: readonly number[]): string {
  if (!lengths.length) return "none";
  const first = lengths[0];
  const last = lengths.at(-1)!;
  return first === last ? `${first} digits` : `${first} to ${last} digits`;
}

function transcript(example: Attempt): string {
  const question = `${example.a.toLocaleString("en-GB")} + ${example.b.toLocaleString("en-GB")} = ?`;
  const answer = `Answer: ${example.answer.toLocaleString("en-GB")}  (${example.correct ? "right" : `wrong: it is ${(example.a + example.b).toLocaleString("en-GB")}`})`;
  return example.wroteWorking
    ? [question, ...example.lines.map((line) => `  ${line}`), answer].join("\n")
    : [question, "  (no working)", answer].join("\n");
}

function render(): void {
  const settings: Settings = {
    ...DEFAULTS,
    charge: Number(charge.value),
    working: working.checked,
  };
  const outcome = run(settings);
  drawOutcome(chart, outcome);
  const thinksOn = lengthsWhere((index) => outcome.thinks[index] > 0.5);
  const averageLines = outcome.lines.reduce((sum, value) => sum + value, 0) / outcome.lines.length;
  byId("reason-charge-value").textContent = settings.charge.toFixed(2);
  byId("stat-1").textContent = percent(outcome.overall);
  byId("stat-2").textContent = averageLines.toFixed(1);
  byId("stat-3").textContent = settings.working ? span(thinksOn) : "not allowed";
  byId("stat-4").textContent = !settings.working
    ? "Recall only"
    : thinksOn.length === 0
      ? "Never thinks"
      : thinksOn.length === 4 && thinksOn[0] === 3
        ? "Thinks when it must"
        : thinksOn[0] === 1
          ? "Thinks every time"
          : "Gives up on long sums";
  const example = outcome.examples[LENGTHS.length - 2];
  byId("reason-transcript").textContent = transcript(example);
  const longest = outcome.accuracy.at(-1)!;
  byId("reason-prose").textContent = !settings.working
    ? `Forced to answer at once, the model gets ${percent(outcome.accuracy[1])} of two-digit sums right, because it has seen them all, and ${percent(outcome.accuracy[2])} of three-digit ones. Beyond that it is recalling sums it has almost never seen. Nothing it could learn would help: one step is not enough to add six digits.`
    : `Marked only on its final answers${settings.charge > 0 ? `, less ${settings.charge.toFixed(2)} for every line of working` : ""}, the model now writes working on ${thinksOn.length ? span(thinksOn) : "no sums at all"} and answers the rest at once. It gets ${percent(outcome.overall)} of fresh sums right, and ${percent(longest)} of six-digit ones. ${
        thinksOn.length && thinksOn[0] === 3 && thinksOn.length === 4
          ? "Nobody told it when to think. Working on a short sum only cost lines, and skipping it on a long one cost the answer, so those choices were made less likely."
          : thinksOn.at(-1) !== 6
            ? "At this charge, working on the longest sums costs more than a right answer earns, so it stops trying them. It is doing exactly what the reward asks."
            : "With working this cheap, it writes some even where it can recall the answer."
      }`;
}

function schedule(): void {
  byId("reason-charge-value").textContent = Number(charge.value).toFixed(2);
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(render);
}

charge.addEventListener("input", schedule);
working.addEventListener("change", schedule);
render();
redrawOnResize([chart], render);
initLessonPage();
