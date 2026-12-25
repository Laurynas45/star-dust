import fs from "fs";
import { NextRequest, NextResponse } from "next/server";
import { approvedTakeMismatch } from "@/lib/approve";
import { clipFlagLabel, clipHeldFromStitch } from "@/lib/clip-check";
import { planTakeConform } from "@/lib/conform";
import { planProjectFinish } from "@/lib/finish-plan";
import { finishedTake } from "@/lib/continuity";
import { planJoin } from "@/lib/join";
import { preflightStoredProject } from "@/lib/preflight-run";
import { probeClipShape } from "@/lib/ffmpeg";
import { desiredClipKey, effectiveSeed } from "@/lib/input-key";
import { presentJob } from "@/lib/job-activity";
import { ensureJobWorker } from "@/lib/providers";
import {
  deleteProject,
  getProject,
  getSettings,
  listJobs,
  listShots,
  resolveDataPath,
  updateProject,
} from "@/lib/storage";
import { parseLoraList } from "@/lib/loras";
import { readSamplerFields } from "@/lib/sampler";
import { readSparseField } from "@/lib/sparse-attention";
import { readStepCacheField } from "@/lib/step-cache";
import { readNegativePromptField } from "@/lib/negative-prompt";
import { generationIsRefused, MINOR_SEXUAL_REFUSAL } from "@/lib/safety";
import {
  CaptionMode,
  ComfyGraphId,
  LoraRef,
  SeamMode,
  clampChainTrimStartFrames,
  clampMusicFadeSec,
  clampMusicLevelDb,
  clampSeamFade,
  clampSeamFadeFrames,
  effectivePrompt,
  isComfyGraphId,
  isSeamFadeUnit,
} from "@/lib/types";

function workflowField(value: unknown): ComfyGraphId | null | undefined {
  if (value === null) return null;
  if (isComfyGraphId(value)) return value;
  return undefined;
}

function flagField(value: unknown): boolean | null | undefined {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  return undefined;
}

function seamModeField(value: unknown): SeamMode | undefined {
  if (value === "cut" || value === "crossfade") return value;
  return undefined;
}

function seamFadeUnitField(value: unknown): "seconds" | "frames" | undefined {
  return isSeamFadeUnit(value) ? value : undefined;
}

function nullableNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return undefined;
}

function nullableFlag(value: unknown): boolean | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  return undefined;
}

function captionModeField(value: unknown): CaptionMode | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (value === "burn" || value === "sidecar") return value;
  return undefined;
}

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  ensureJobWorker();
  const project = getProject(params.id);
  if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const shots = listShots(params.id);
  const jobs = listJobs(params.id);
  const conformClips = [];
  const joinClips: { shotId: string; durationSec: number; held?: boolean; heldDetail?: string }[] = [];
  for (const shot of shots) {
    const job = finishedTake(shot);
    if (!job?.outputPath) continue;
    const abs = resolveDataPath(job.outputPath);
    if (!fs.existsSync(abs)) continue;
    try {
      const shape = probeClipShape(abs);
      const held = clipHeldFromStitch(job);
      if (!held) conformClips.push({ shotId: shot.id, ...shape });
      joinClips.push({
        shotId: shot.id,
        durationSec: shape.durationSec,
        held,
        heldDetail: held && job.clipCheck ? clipFlagLabel(job.clipCheck) : undefined,
      });
    } catch {
      continue;
    }
  }
  const conformPlan = planTakeConform(project, conformClips);
  const join = planJoin(project, shots, joinClips, conformPlan.fps);
  const cutSec = join.joinedSec > 0 ? join.joinedSec : join.plannedJoinedSec;
  const previewSec = join.plannedJoinedSec;
  return NextResponse.json({
    project,
    join,
    conform: conformPlan,
    finish: planProjectFinish(project, {
      anyClipAudio: conformClips.some((clip) => clip.hasAudio),
      cutSec: cutSec > 0 ? cutSec : null,
    }),
    previewFinish: planProjectFinish(project, {
      anyClipAudio: false,
      cutSec: previewSec > 0 ? previewSec : null,
    }),
    preflight: preflightStoredProject(project, shots, getSettings()),
    shots: shots.map((shot) => ({
      ...shot,
      currentInputKey: desiredClipKey(shot),
      effectiveSeed: effectiveSeed(shot),
      approvedMismatch: approvedTakeMismatch(
        shot,
        jobs.find((job) => job.id === shot.approvedJobId),
        project.styleBase
      ),
    })),
    jobs: jobs.map((job) => presentJob(job)),
  });
}

export async function PATCH(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  const body = await req.json().catch(() => ({}));
  let loras: LoraRef[] | undefined;
  if ("loras" in body && body.loras !== undefined) {
    const parsed = parseLoraList(body.loras, "loras");
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    loras = parsed.loras;
  }
  const sampler = readSamplerFields(body as Record<string, unknown>);
  if (!sampler.ok) return NextResponse.json({ error: sampler.error }, { status: 400 });
  const sparse = readSparseField(body as Record<string, unknown>);
  if (!sparse.ok) return NextResponse.json({ error: sparse.error }, { status: 400 });
  const stepCache = readStepCacheField(body as Record<string, unknown>);
  if (!stepCache.ok) return NextResponse.json({ error: stepCache.error }, { status: 400 });
  const negative = readNegativePromptField(body as Record<string, unknown>);
  if (!negative.ok) return NextResponse.json({ error: negative.error }, { status: 400 });
  const styleBase = typeof body.styleBase === "string" ? body.styleBase : undefined;
  if (styleBase !== undefined) {
    const project = getProject(params.id);
    if (!project) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const shots = listShots(params.id);
    const refused =
      generationIsRefused(styleBase, []) ||
      shots.some((shot) => generationIsRefused(effectivePrompt(styleBase, shot.prompt), []));
    if (refused) {
      return NextResponse.json({ error: MINOR_SEXUAL_REFUSAL, refused: true }, { status: 400 });
    }
  }
  const updated = updateProject(params.id, {
    name: typeof body.name === "string" ? body.name : undefined,
    description: typeof body.description === "string" ? body.description : undefined,
    comfyuiWorkflow: workflowField(body.comfyuiWorkflow),
    comfyLowMemory: flagField(body.comfyLowMemory),
    generatedAudio: flagField(body.generatedAudio),
    seamMode: seamModeField(body.seamMode),
    seamFadeSec: typeof body.seamFadeSec === "number" ? clampSeamFade(body.seamFadeSec) : undefined,
    seamFadeUnit: seamFadeUnitField(body.seamFadeUnit),
    seamFadeFrames:
      typeof body.seamFadeFrames === "number" ? clampSeamFadeFrames(body.seamFadeFrames) : undefined,
    styleBase,
    chainTrimStartFrames:
      typeof body.chainTrimStartFrames === "number" && Number.isFinite(body.chainTrimStartFrames)
        ? clampChainTrimStartFrames(body.chainTrimStartFrames)
        : undefined,
    dropDuplicateFrame: typeof body.dropDuplicateFrame === "boolean" ? body.dropDuplicateFrame : undefined,
    outputFps: nullableNumber(body.outputFps),
    outputWidth: nullableNumber(body.outputWidth),
    outputHeight: nullableNumber(body.outputHeight),
    loudnessNormalize: nullableFlag(body.loudnessNormalize),
    musicLevelDb: typeof body.musicLevelDb === "number" ? clampMusicLevelDb(body.musicLevelDb) : undefined,
    musicFadeInSec: typeof body.musicFadeInSec === "number" ? clampMusicFadeSec(body.musicFadeInSec) : undefined,
    musicFadeOutSec:
      typeof body.musicFadeOutSec === "number" ? clampMusicFadeSec(body.musicFadeOutSec) : undefined,
    captionMode: captionModeField(body.captionMode),
    evenColour: typeof body.evenColour === "boolean" ? body.evenColour : undefined,
    smoothFps: typeof body.smoothFps === "boolean" ? body.smoothFps : undefined,
    loras,
    steps: sampler.steps,
    cfg: sampler.cfg,
    sparseAttention: sparse.sparseAttention,
    stepCache: stepCache.stepCache,
    negativePrompt: negative.negativePrompt,
  });
  if (!updated) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return NextResponse.json(updated);
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  if (!getProject(params.id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  deleteProject(params.id);
  return NextResponse.json({ ok: true });
}
