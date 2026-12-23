import { inflightTake, previousShot, resolveJobChain } from "../continuity";
import { ProviderId } from "../types";
import { getJob, getSettings, getShot, listJobs, updateJob } from "../storage";
import { killFfmpeg } from "../ffmpeg";
import { runMockGenerate } from "./mock";
import { runFalGenerate } from "./fal";
import { runReplicateGenerate } from "./replicate";
import { clearJobActivity } from "../job-activity";
import { comfyHttpUrl } from "../comfy-url";
import { comfyAuthHeaders, resolveComfyBase, runComfyuiGenerate, runComfyUpscale } from "./comfyui";

let chain: Promise<void> = Promise.resolve();
const scheduled = new Set<string>();
const starting = new Set<string>();
let resumed = false;

export async function startJob(jobId: string): Promise<void> {
  if (starting.has(jobId)) return;
  const job = getJob(jobId);
  if (!job || job.status !== "queued") return;
  starting.add(jobId);
  try {
    if (job.awaitPreviousFrame && job.shotId) {
      const shot = getShot(job.shotId);
      const prev = shot?.chainFromPrevious ? previousShot(shot) : undefined;
      const blocking = prev ? inflightTake(prev) : undefined;
      if (blocking?.status === "queued") await startJob(blocking.id);
      const ready = await resolveJobChain(jobId);
      if (!ready) return;
    }
    const current = getJob(jobId);
    if (!current || current.status !== "queued") return;
    if (current.upscale) {
      await runComfyUpscale(jobId);
      return;
    }
    const provider: ProviderId = current.provider || getSettings().provider;
    switch (provider) {
      case "mock":
        await runMockGenerate(jobId);
        break;
      case "fal":
        await runFalGenerate(jobId);
        break;
      case "replicate":
        await runReplicateGenerate(jobId);
        break;
      case "comfyui":
        await runComfyuiGenerate(jobId);
        break;
      default:
        await runMockGenerate(jobId);
    }
  } finally {
    starting.delete(jobId);
  }
}

export function enqueueJob(jobId: string) {
  if (scheduled.has(jobId)) return;
  scheduled.add(jobId);
  chain = chain
    .then(async () => {
      try {
        await startJob(jobId);
      } catch (err) {
        console.error(`[Star Dust] job ${jobId} failed:`, err);
      } finally {
        scheduled.delete(jobId);
      }
    })
    .catch((err) => {
      scheduled.delete(jobId);
      console.error(`[Star Dust] queue error:`, err);
    });
}

export function ensureJobWorker() {
  if (resumed) return;
  resumed = true;
  const queued = listJobs()
    .filter((job) => job.status === "queued")
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  for (const job of queued) enqueueJob(job.id);
}

export function requestCancel(jobId: string) {
  const job = getJob(jobId);
  if (!job) return undefined;
  if (job.status !== "queued" && job.status !== "running") return job;
  const updated = updateJob(jobId, {
    status: "cancelled",
    error: "Cancelled",
    progress: job.progress ?? 0,
  });
  clearJobActivity(jobId);
  killFfmpeg(jobId);
  if (job.provider === "comfyui" || job.upscale) {
    const base = resolveComfyBase(getSettings()).base;
    void fetch(comfyHttpUrl(base, "/interrupt"), { method: "POST", headers: comfyAuthHeaders() }).catch(() => undefined);
  }
  return updated;
}

export async function waitForQueue(): Promise<void> {
  await chain;
}
