/**
 * The Attention Lab's "Your chip" panel: times one attention head on this device's CPU (in a
 * worker) and GPU (through WebGPU, where offered) as the context doubles, and shows the time
 * growing about fourfold per doubling once the fixed costs stop mattering.
 */

import type { ContextReply, ContextRequest } from "./context-cost-worker";
import {
  CHECK_LENGTH,
  CPU_LENGTHS,
  GPU_LENGTHS,
  LONG_CONTEXT,
  attentionOperations,
  growth,
} from "../language/context-cost";
import { openContextGpu } from "../language/context-cost-gpu";
import { largestDifference, shortDurationInWords, type Timing } from "../scale/chip";
import { durationInWords, inWords } from "../scale/engine";
import { byId, renderStats } from "../shared/controls";
import { createPlot, redrawOnResize } from "../shared/plot";

interface State {
  cpu: Timing[];
  gpu: Timing[];
  gpuMissing?: string;
  agreement?: number;
  phase: "idle" | "running" | "done";
  progress: string;
}

const tokens = (length: number) => length.toLocaleString("en-GB");
const ratioText = (ratio: number) => `× ${ratio.toFixed(1)}`;

function longTime(seconds: number): string {
  return seconds < 60 ? shortDurationInWords(seconds) : durationInWords(seconds / 86_400);
}

export function mountContextCostPanel(): void {
  const state: State = { cpu: [], gpu: [], phase: "idle", progress: "" };
  const chart = byId<SVGSVGElement>("context-chart");
  const button = byId<HTMLButtonElement>("context-run");
  let run = 0;

  async function measure(): Promise<void> {
    const mine = (run += 1);
    Object.assign(state, { cpu: [], gpu: [], gpuMissing: undefined, agreement: undefined });
    state.phase = "running";
    button.disabled = true;
    state.progress = "Measuring · starting the GPU…";
    render();
    const opened = await openContextGpu();
    let gpuCheck: Float32Array | undefined;
    if (!opened.ok) state.gpuMissing = opened.reason;
    else {
      try {
        for (const length of GPU_LENGTHS) {
          state.progress = `Measuring · GPU, ${tokens(length)} tokens…`;
          render();
          const timing = await opened.bench.time(length);
          if (mine !== run) return;
          state.gpu.push(timing);
          // The next length takes about four times as long.
          if (timing.seconds > 0.4) break;
        }
        gpuCheck = await opened.bench.attend(CHECK_LENGTH);
      } catch {
        state.gpuMissing = "The GPU stopped partway through";
        state.gpu = [];
      } finally {
        opened.bench.destroy();
      }
    }
    const cpuCheck = await timeCpu(mine);
    if (mine !== run) return;
    if (gpuCheck && cpuCheck && state.gpu.length)
      state.agreement = largestDifference(gpuCheck, cpuCheck);
    state.phase = "done";
    button.disabled = false;
    button.textContent = "Measure again";
    render();
  }

  function timeCpu(mine: number): Promise<Float32Array | undefined> {
    return new Promise((resolve) => {
      let check: Float32Array | undefined;
      let worker: Worker;
      try {
        worker = new Worker(new URL("./context-cost-worker.ts", import.meta.url), {
          type: "module",
        });
      } catch {
        resolve(undefined);
        return;
      }
      worker.onmessage = (event: MessageEvent<ContextReply>) => {
        const reply = event.data;
        if (mine !== run) {
          worker.terminate();
          resolve(undefined);
          return;
        }
        if ("check" in reply) check = reply.check;
        else if ("timing" in reply) {
          state.cpu.push(reply.timing);
          const next = CPU_LENGTHS[state.cpu.length];
          state.progress = next ? `Measuring · CPU, ${tokens(next)} tokens…` : "Measuring · CPU…";
          render();
        } else {
          worker.terminate();
          resolve(check);
        }
      };
      worker.onerror = () => {
        worker.terminate();
        resolve(check);
      };
      state.progress = `Measuring · CPU, ${tokens(CPU_LENGTHS[0])} tokens…`;
      render();
      worker.postMessage({
        id: mine,
        lengths: CPU_LENGTHS,
        checkLength: CHECK_LENGTH,
      } satisfies ContextRequest);
    });
  }

  function draw(): void {
    const plot = createPlot(chart, {
      base: { width: 900, height: 300 },
      xRange: [7, 14],
      yRange: [1e-5, 1e2],
      yLog: true,
      xLabel: "Tokens of context",
      yLabel: "Time for one head",
      xTicks: [7, 8, 9, 10, 11, 12, 13, 14],
      xFormat: (value) => tokens(2 ** value),
      yTicks: [1e-5, 1e-3, 1e-1, 1e1],
      yFormat: (value) =>
        value >= 1 ? `${value} s` : value >= 1e-3 ? `${value * 1e3} ms` : `${value * 1e6} µs`,
    });
    const series = (timings: readonly Timing[]) =>
      [...timings]
        .sort((a, b) => a.size - b.size)
        .map((timing) => [Math.log2(timing.size), timing.seconds] as const);
    const cpu = series(state.cpu);
    const gpu = series(state.gpu);
    // A guide through the slowest measurement: exactly four times per doubling, backwards.
    const anchor = (gpu.length ? gpu : cpu).at(-1);
    if (anchor) {
      const guide = [7, 8, 9, 10, 11, 12, 13, 14]
        .map((x) => [x, anchor[1] * 4 ** (x - anchor[0])] as const)
        .filter(([, y]) => y >= 1e-5 && y <= 1e2);
      if (guide.length > 1) plot.line(guide, "truth");
    }
    if (cpu.length > 1) plot.line(cpu, "train");
    if (gpu.length > 1) plot.line(gpu, "path");
    for (const [x, y] of cpu) plot.triangle(x, y, 5);
    for (const [x, y] of gpu) plot.circle(x, y, 4.5, "here");
    if (state.phase === "idle")
      plot.text(
        10.5,
        1e-2,
        "Press “Measure this machine” to time it",
        "plot-label strong",
        "middle",
      );
  }

  function render(): void {
    draw();
    const measured = state.phase === "done";
    const lead = state.gpu.length > 1 ? state.gpu : state.cpu;
    const chip = state.gpu.length > 1 ? "GPU" : "CPU";
    const grown = growth(lead);
    const longest = [...lead].sort((a, b) => b.size - a.size)[0];
    const race = headToHead(state.cpu, state.gpu);
    renderStats(byId("context-stats"), [
      {
        label: `Each doubling, ${chip}`,
        value: grown.settled ? ratioText(grown.settled) : measured ? "–" : "not measured",
      },
      {
        label: "Longest context timed",
        value: longest
          ? `${tokens(longest.size)} tokens in ${shortDurationInWords(longest.seconds)}`
          : "not measured",
      },
      {
        label: `One head at ${inWords(LONG_CONTEXT)} tokens`,
        value: grown.longContextSeconds ? longTime(grown.longContextSeconds) : "not measured",
      },
      {
        label: race ? `Faster at ${tokens(race.length)} tokens` : "Faster",
        value: race
          ? `${race.winner}, ${ratioText(race.by)}`
          : measured
            ? "GPU not available"
            : "not measured",
      },
    ]);

    byId("context-outcome").textContent = !measured
      ? "Press “Measure this machine” to time one attention head, the arithmetic behind “every word looks at every other word”, at contexts from 128 tokens upwards."
      : !lead.length
        ? "Nothing could be timed on this device."
        : outcome(chip, grown, longest, state.gpuMissing) +
          (race?.winner === "CPU"
            ? " This GPU was slower than the CPU, which usually means the browser is imitating one in software; the square shows up all the same."
            : "");

    const status = byId("context-simulation-status");
    if (state.phase === "running") status.textContent = state.progress;
    else if (!measured) status.textContent = "Current · nothing measured yet";
    else
      status.textContent = [
        "Current",
        `CPU timed at ${state.cpu.length} context lengths`,
        state.gpu.length ? `GPU timed at ${state.gpu.length}` : "GPU not timed",
        state.agreement !== undefined
          ? `the two answers for ${tokens(CHECK_LENGTH)} tokens differ by at most ${state.agreement.toPrecision(2)}, rounding and nothing more`
          : "",
      ]
        .filter(Boolean)
        .join(" · ");

    const lengths = [...new Set([...GPU_LENGTHS, ...CPU_LENGTHS])].sort((a, b) => a - b);
    const ratioAt = (timings: readonly Timing[], length: number) =>
      growth(timings).perDoubling.find((step) => step.length === length)?.ratio;
    byId("context-ledger").replaceChildren(
      ...lengths
        .filter(
          (length) =>
            state.cpu.some((t) => t.size === length) || state.gpu.some((t) => t.size === length),
        )
        .map((length) => {
          const cpu = state.cpu.find((t) => t.size === length);
          const gpu = state.gpu.find((t) => t.size === length);
          const cpuRatio = ratioAt(state.cpu, length);
          const gpuRatio = ratioAt(state.gpu, length);
          const tr = document.createElement("tr");
          [
            tokens(length),
            inWords(attentionOperations(length)),
            cpu ? shortDurationInWords(cpu.seconds) : "–",
            cpuRatio ? ratioText(cpuRatio) : "–",
            gpu ? shortDurationInWords(gpu.seconds) : "–",
            gpuRatio ? ratioText(gpuRatio) : "–",
          ].forEach((value) => {
            const cell = document.createElement("td");
            cell.textContent = value;
            tr.append(cell);
          });
          return tr;
        }),
    );
  }

  button.addEventListener("click", () => void measure());
  render();
  redrawOnResize([chart], render);
}

/** The longest context timed on both chips, and which was faster there. */
function headToHead(
  cpu: readonly Timing[],
  gpu: readonly Timing[],
): { length: number; winner: "CPU" | "GPU"; by: number } | undefined {
  const shared = cpu
    .filter((timing) => gpu.some((other) => other.size === timing.size))
    .sort((a, b) => b.size - a.size)[0];
  if (!shared) return undefined;
  const other = gpu.find((timing) => timing.size === shared.size)!;
  return other.seconds < shared.seconds
    ? { length: shared.size, winner: "GPU", by: shared.seconds / other.seconds }
    : { length: shared.size, winner: "CPU", by: other.seconds / shared.seconds };
}

function outcome(
  chip: string,
  grown: ReturnType<typeof growth>,
  longest: Timing,
  gpuMissing: string | undefined,
): string {
  const missing = gpuMissing ? `${gpuMissing}, so only the CPU was timed. ` : "";
  const settled = grown.settled;
  const step = settled
    ? `Over the longest contexts timed, each doubling made one head ${settled.toFixed(1)} times slower on this ${chip}${
        settled >= 3.3
          ? ", close to the fourfold step that every word looking at every other word predicts."
          : settled >= 2.5
            ? ", short of the predicted four because fixed costs still take a share of each job at these lengths."
            : ". At these lengths the fixed cost of starting each job still dominates, so the square has not shown itself yet."
      }`
    : "Only one context length could be timed, which is not enough to see how cost grows.";
  const far = grown.longContextSeconds
    ? ` At that rate, one head reading ${inWords(LONG_CONTEXT)} tokens would take ${longTime(grown.longContextSeconds)} here, against ${shortDurationInWords(longest.seconds)} for ${tokens(longest.size)}. A real model runs dozens of heads in each of dozens of layers, on chips far faster than this one, and still pays that square, which is why long context windows are expensive and why so much research goes into attention that skips most pairs.`
    : "";
  return missing + step + far;
}
