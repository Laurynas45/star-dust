/**
 * Queue an upscale of a finished take.
 * The new row is a take. The source file stays. Hosted credits are not spent.
 */

import { probeVideoStream } from "./ffmpeg";
import { enqueueJob } from "./providers";
import { fetchComfyObjectInfo, resolveComfyBase } from "./providers/comfyui";
import { createJob, getSettings, getShot, listJobs, resolveDataPath } from "./storage";
import type { Job, UpscaleFactor } from "./types";
import {
  RAVU_MODEL_LABEL,
  UPSCALE_CREDIT_NOTE,
  UPSCALE_TAKE_NAME,
  checkUpscaleReadiness,
  formatUpscaleIssues,
  parseUpscaleDeflicker,
  parseUpscaleFactor,
  parseUpscaleMethod,
  parseUpscaleModelName,
  parseUpscaleRadius,
  upscaleNeedsTargetSize,
  upscaleNote,
  upscaleTargetSize,
} from "./upscale-graph";

export type UpscaleRequest = {
  model?: unknown;
  method?: unknown;
  radius?: unknown;
  factor?: unknown;
  deflicker?: unknown;
  /** Completed take to upscale. Omit to use the take the stitch would use. */
  jobId?: unknown;
};

export type UpscaleQueue =
  | { ok: true; job: Job; note: string }
  | { ok: false; status: number; error: string };

function finishedTakes(projectId: string, shotId: string): Job[] {
  return listJobs(projectId)
    .filter(
      (job) =>
        job.shotId === shotId &&
        job.kind !== "preview" &&
        job.status === "completed" &&
        Boolean(job.outputPath)
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

function stitchTake(shotId: string, takes: Job[]): Job | undefined {
  const shot = getShot(shotId);
  if (!shot) return undefined;
  if (shot.approvedJobId) {
    const approved = takes.find((take) => take.id === shot.approvedJobId);
    if (approved) return approved;
  }
  if (shot.selectedJobId) {
    const selected = takes.find((take) => take.id === shot.selectedJobId);
    if (selected) return selected;
  }
  return takes[takes.length - 1];
}

/**
 * Creates the upscale take and queues it.
 * Does not call the credit ledger. A self-hosted ComfyUI pass is not a new charge.
 */
export async function queueClipUpscale(
  projectId: string,
  shotId: string,
  request: UpscaleRequest
): Promise<UpscaleQueue> {
  const shot = getShot(shotId);
  if (!shot || shot.projectId !== projectId) {
    return { ok: false, status: 404, error: "Shot not found" };
  }
  const method = parseUpscaleMethod(request.method);
  if (!method.ok) return { ok: false, status: 400, error: method.error };
  const radius = parseUpscaleRadius(request.radius);
  if (!radius.ok) return { ok: false, status: 400, error: radius.error };
  const model =
    method.method === "ravu"
      ? ({ ok: true, name: RAVU_MODEL_LABEL } as const)
      : parseUpscaleModelName(request.model);
  if (!model.ok) return { ok: false, status: 400, error: model.error };
  const factor = parseUpscaleFactor(request.factor);
  if (!factor.ok) return { ok: false, status: 400, error: factor.error };
  const deflicker = parseUpscaleDeflicker(request.deflicker);
  if (!deflicker.ok) return { ok: false, status: 400, error: deflicker.error };

  const takes = finishedTakes(projectId, shotId);
  const requestedId = typeof request.jobId === "string" ? request.jobId.trim() : "";
  const source = requestedId ? takes.find((take) => take.id === requestedId) : stitchTake(shotId, takes);
  if (!source?.outputPath) {
    return { ok: false, status: 400, error: "That shot has no finished take to upscale." };
  }
  const busy = listJobs(projectId).some(
    (job) => job.shotId === shotId && (job.status === "queued" || job.status === "running")
  );
  if (busy) {
    return { ok: false, status: 409, error: "This shot already has a job queued or running." };
  }

  const clipAbs = resolveDataPath(source.outputPath);
  let width: number | null = null;
  let height: number | null = null;
  if (upscaleNeedsTargetSize(method.method, factor.factor) && factor.factor != null) {
    try {
      const probed = probeVideoStream(clipAbs);
      const target = upscaleTargetSize(probed.width, probed.height, factor.factor);
      width = target.width;
      height = target.height;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        status: 400,
        error: `Could not read the clip size, so it cannot be resized to x${factor.factor}. ${message}`,
      };
    }
  }

  const { base } = resolveComfyBase(getSettings());
  const fetched = await fetchComfyObjectInfo(base);
  const standIn = !fetched.ok && fetched.status === 404;
  if (!fetched.ok && !standIn) {
    const where = fetched.publicUrl || "the ComfyUI server";
    const detail = fetched.timedOut
      ? `ComfyUI did not answer GET /api/object_info at ${where} within ${fetched.detail}.`
      : `ComfyUI at ${where} did not return /api/object_info (${fetched.detail}).`;
    return { ok: false, status: 400, error: `${detail} The upscale was not queued.` };
  }
  if (fetched.ok) {
    const readiness = checkUpscaleReadiness(fetched.objectInfo, {
      modelName: method.method === "ravu" ? null : model.name,
      deflicker: deflicker.deflicker,
      method: method.method,
      radius: radius.radius,
      width,
      height,
    });
    if (readiness.blocksQueue) {
      return {
        ok: false,
        status: 400,
        error: `${formatUpscaleIssues(readiness)}\nThe upscale was not queued. ComfyUI was not asked to run this graph.`,
      };
    }
  }

  const upscale = {
    sourceJobId: source.id,
    model: model.name,
    factor: factor.factor,
    deflicker: deflicker.deflicker,
    method: method.method,
    ...(method.method === "ravu" ? { radius: radius.radius } : {}),
  };
  const job = createJob({
    projectId,
    shotId,
    prompt: source.prompt,
    presetId: source.presetId,
    provider: source.provider,
    kind: "take",
    status: "queued",
    imagePath: source.imagePath,
    endImagePath: source.endImagePath,
    characterSheetPath: source.characterSheetPath,
    characterNote: source.characterNote,
    providerNote: upscaleNote(upscale),
    modelName: UPSCALE_TAKE_NAME,
    durationSec: source.durationSec,
    seed: source.seed,
    upscale,
  });
  enqueueJob(job.id);
  return { ok: true, job, note: UPSCALE_CREDIT_NOTE };
}

export type { UpscaleFactor };
