/**
 * Times one attention head from `context-cost.ts` on this machine's GPU through WebGPU. As in the
 * Scale Ladder's chip panel, each timed job is handed over, run and waited for, so the fixed cost
 * of handing work to the GPU is part of what is measured.
 */

import { enoughRepeats, type Timing } from "../scale/chip";
import { ATTEND_WGSL, HEAD, randomRows } from "./context-cost";

// WebGPU's flag constants, written out because not every TypeScript DOM library declares them.
const STORAGE = 0x80;
const UNIFORM = 0x40;
const COPY_DST = 0x08;
const COPY_SRC = 0x04;
const MAP_READ = 0x01;

export interface ContextBench {
  time(length: number): Promise<Timing>;
  /** Runs the head over seeded rows and returns its output, for checking against the CPU. */
  attend(length: number): Promise<Float32Array>;
  destroy(): void;
}

export type ContextOpening = { ok: true; bench: ContextBench } | { ok: false; reason: string };

export async function openContextGpu(): Promise<ContextOpening> {
  const gpu = (navigator as Navigator & { gpu?: GPU }).gpu;
  if (!gpu) return { ok: false, reason: "This browser does not offer WebGPU" };
  let adapter: GPUAdapter | null;
  try {
    adapter = await gpu.requestAdapter({ powerPreference: "high-performance" });
  } catch {
    adapter = null;
  }
  if (!adapter) return { ok: false, reason: "This browser offers WebGPU but found no usable GPU" };
  let device: GPUDevice;
  try {
    device = await adapter.requestDevice();
  } catch {
    return { ok: false, reason: "The GPU refused to start a session" };
  }
  const module = device.createShaderModule({ code: ATTEND_WGSL });
  const pipeline = device.createComputePipeline({
    layout: "auto",
    compute: { module, entryPoint: "main" },
  });

  function prepare(length: number) {
    const bytes = length * HEAD * 4;
    const buffer = (data: Float32Array) => {
      const made = device.createBuffer({ size: bytes, usage: STORAGE | COPY_DST });
      device.queue.writeBuffer(made, 0, data);
      return made;
    };
    const q = buffer(randomRows(length, 1));
    const k = buffer(randomRows(length, 2));
    const v = buffer(randomRows(length, 3));
    const out = device.createBuffer({ size: bytes, usage: STORAGE | COPY_SRC });
    const uniform = device.createBuffer({ size: 4, usage: UNIFORM | COPY_DST });
    device.queue.writeBuffer(uniform, 0, new Uint32Array([length]));
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [q, k, v, out, uniform].map((resource, binding) => ({
        binding,
        resource: { buffer: resource },
      })),
    });
    const encodeJob = (encoder: GPUCommandEncoder) => {
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, group);
      pass.dispatchWorkgroups(Math.ceil(length / 64));
      pass.end();
    };
    const run = async () => {
      const encoder = device.createCommandEncoder();
      encodeJob(encoder);
      device.queue.submit([encoder.finish()]);
      await device.queue.onSubmittedWorkDone();
    };
    const free = () => [q, k, v, out, uniform].forEach((made) => made.destroy());
    return { bytes, out, encodeJob, run, free };
  }

  const bench: ContextBench = {
    async time(length) {
      const job = prepare(length);
      const warm = performance.now();
      await job.run();
      const minimum = performance.now() - warm > 50 ? 1 : 3;
      let best = Infinity;
      let elapsed = 0;
      let repeats = 0;
      while (!enoughRepeats(elapsed, repeats, 0.15, minimum)) {
        const start = performance.now();
        await job.run();
        const seconds = (performance.now() - start) / 1000;
        best = Math.min(best, seconds);
        elapsed += seconds;
        repeats += 1;
      }
      job.free();
      return { size: length, seconds: Math.max(best, 1e-6) };
    },
    async attend(length) {
      const job = prepare(length);
      const read = device.createBuffer({ size: job.bytes, usage: MAP_READ | COPY_DST });
      const encoder = device.createCommandEncoder();
      job.encodeJob(encoder);
      encoder.copyBufferToBuffer(job.out, 0, read, 0, job.bytes);
      device.queue.submit([encoder.finish()]);
      await read.mapAsync(MAP_READ);
      const answer = new Float32Array(read.getMappedRange().slice(0));
      read.unmap();
      read.destroy();
      job.free();
      return answer;
    },
    destroy: () => device.destroy(),
  };
  return { ok: true, bench };
}
