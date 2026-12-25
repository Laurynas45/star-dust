import { createHash } from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import JSZip from "jszip";
import { cuesOnTimeline, formatSrt, readSrtFile } from "./captions";
import { clipFlagLabel } from "./clip-check";
import { writeContactSheet } from "./contact-sheet";
import { completedTakesFor, cutTake } from "./chain-stale";
import { editRateNote, resolveConformTarget } from "./conform";
import { probeHasAudio, probeVideoStream, type VideoStreamInfo } from "./ffmpeg";
import { joinOmissionWarning, type JoinOmission } from "./join";
import { describeCustomGraph } from "./custom-workflow-files";
import { effectiveLoras } from "./loras";
import { effectiveSparseAttention } from "./sparse-attention";
import { effectiveStepCache } from "./step-cache";
import { effectiveSampler, manifestSampler } from "./sampler";
import { effectiveNegativePrompt, manifestNegativePrompt } from "./negative-prompt";
import { COMFY_WORKFLOWS, comfyWorkflowFromModelName, generatedAudioFromModelName } from "./provider-info";
import { upscaleManifest, type UpscaleManifest } from "./upscale-graph";
import { isComfyWorkflowId, isCustomGraphId } from "./types";
import { getProject, listJobs, listShots, resolveDataPath } from "./storage";
import { planStitchSeams } from "./stitch";
import {
  Job,
  ProviderId,
  LoraRef,
  Shot,
  chainFramePhrase,
  styleBaseText,
} from "./types";

/** Fallback timeline rate when a caller does not pass the conformed rate. */
export const EDIT_FPS = 24;

export function timelineRate(fps = EDIT_FPS): number {
  const rate = Math.round(fps);
  if (!Number.isFinite(rate) || rate < 1) return EDIT_FPS;
  return Math.min(60, rate);
}

export interface ChainSource {
  fromShot: string | null;
  fromVersion: number | null;
  fromFilename: string | null;
  framesBack: number;
  frame: string;
}

export interface TakeManifest {
  shot: string;
  version: number;
  filename: string;
  prompt: string;
  sharedStyleText: string;
  provider: ProviderId;
  comfyuiWorkflowName: string | null;
  seed: number | null;
  /** True when the shot was pinned to this number. */
  seedPinned: boolean;
  /** LoRAs the shot would send when the graph loads them. Empty means none. */
  loras: LoraRef[];
  /** Present when the shot or project sets a step count. */
  steps?: number;
  /** Present when the shot or project sets CFG. */
  cfg?: number;
  /** Present when the shot or project sets a negative prompt. */
  negativePrompt?: string;
  /** True when this take was queued with LTX generated audio on. */
  generatedAudio: boolean;
  /** off leaves the graph as it is. spark asks for Model Sparse Attention. */
  sparseAttention: "off" | "spark";
  /** off leaves the graph as it is. forecast asks for ForecastCache. */
  stepCache: "off" | "forecast";
  /** True when the mp4 has an audio stream. */
  hasAudio: boolean;
  frames: number;
  fps: number;
  width: number;
  height: number;
  size: string;
  chainSource: ChainSource | null;
  sourceStillSha256: string;
  /** Set when the clip was flagged. Null when it was not. */
  clipFlag: string | null;
  /**
   * Set when this take is a ComfyUI upscale of an earlier take.
   * Null on a take that was not upscaled. The source file is a different take.
   */
  upscale: UpscaleManifest | null;
  /**
   * What the stitch does with frame rate. These files are the original takes.
   * Off keeps the duplication sentence. On names ffmpeg minterpolate.
   */
  smoothFrameRate: string;
}

export interface EditEvent {
  filename: string;
  reel: string;
  transition: "C" | "D";
  dissolveFrames: number;
  srcInFrame: number;
  srcOutFrame: number;
  recInFrame: number;
  recOutFrame: number;
}

const SENSITIVE_ENV =
  /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|AUTH|LICENSE)(?:_|$)|COMFYUI_(?:BASE_URL|AUTH_HEADER)/i;

/** Values from the environment that must not be written into an export. */
export function sensitiveEnvValues(env: NodeJS.ProcessEnv = process.env): string[] {
  const values: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (!value || !SENSITIVE_ENV.test(name)) continue;
    const trimmed = value.trim();
    if (trimmed.length < 8) continue;
    values.push(trimmed);
  }
  return values;
}

export function assertExportHasNoSecrets(text: string, env: NodeJS.ProcessEnv = process.env): void {
  for (const value of sensitiveEnvValues(env)) {
    if (text.includes(value)) {
      throw new Error(
        "Export blocked because it would include an API key, auth header, or environment value."
      );
    }
  }
}

/** Shot 1 is SH010, shot 2 is SH020, so a later insert can sit between them. */
export function shotCode(position: number): string {
  const number = Math.max(1, Math.round(position)) * 10;
  return `SH${String(number).padStart(3, "0")}`;
}

export function versionLabel(version: number): string {
  const number = Math.max(1, Math.round(version));
  return `v${String(number).padStart(2, "0")}`;
}

/** Stable name for one take. A later take gets a higher version and a different file name. */
export function takeFilename(position: number, version: number): string {
  return `${shotCode(position)}_${versionLabel(version)}.mp4`;
}

export function orderedTakes<T extends { id: string; createdAt: string }>(takes: readonly T[]): T[] {
  return [...takes].sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)
  );
}

/** 1-based place of this take among the shot's completed takes, oldest first. */
export function takeVersion(takesOldestFirst: readonly { id: string }[], jobId: string): number {
  const index = takesOldestFirst.findIndex((take) => take.id === jobId);
  if (index < 0) {
    throw new Error("That take is not one of this shot's completed takes.");
  }
  return index + 1;
}

export function framesToTimecode(frame: number, fps = EDIT_FPS): string {
  const rate = timelineRate(fps);
  const whole = Math.max(0, Math.round(frame));
  const ff = whole % rate;
  const totalSec = Math.floor(whole / rate);
  const ss = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const mm = totalMin % 60;
  const hh = Math.floor(totalMin / 60);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
}

export function dissolveFrames(fadeSec: number, fps = EDIT_FPS): number {
  if (!Number.isFinite(fadeSec) || fadeSec <= 0) return 0;
  return Math.max(0, Math.round(fadeSec * timelineRate(fps)));
}

/** Frame count on the conformed timeline. A clip already at that rate keeps its frame count. */
export function reviewFrames(info: VideoStreamInfo, fps = EDIT_FPS): number {
  const rate = timelineRate(fps);
  if (Math.abs(info.fps - rate) < 0.05) return Math.max(1, info.frames);
  return Math.max(1, Math.round(info.durationSec * rate));
}

/**
 * CMX3600 events for the included clips.
 * A hard cut butts the next record in against the previous record out, and a
 * start-frame trim moves the source in point. A crossfade overlaps by the
 * dissolve length, which is the stitch fade converted at the conformed rate.
 */
export function timelineEvents(
  clips: { filename: string; frames: number }[],
  seams: { mode: "cut" | "crossfade"; fadeSec: number; droppedFrames: number }[],
  fps = EDIT_FPS
): EditEvent[] {
  let timelineEnd = 0;
  return clips.map((clip, index) => {
    const seam = index === 0 ? undefined : seams[index - 1];
    const drop = seam?.mode === "cut" ? Math.max(0, Math.round(seam.droppedFrames)) : 0;
    const fade = seam?.mode === "crossfade" ? dissolveFrames(seam.fadeSec, fps) : 0;
    const frames = Math.max(1, Math.round(clip.frames));
    const srcIn = Math.min(drop, frames - 1);
    const srcOut = frames;
    const used = Math.max(1, srcOut - srcIn);
    const overlap = Math.min(fade, timelineEnd);
    const recIn = timelineEnd - overlap;
    const recOut = recIn + used;
    timelineEnd = recOut;
    return {
      filename: clip.filename,
      reel: clip.filename.replace(/\.mp4$/i, ""),
      transition: overlap > 0 ? "D" : "C",
      dissolveFrames: overlap,
      srcInFrame: srcIn,
      srcOutFrame: srcOut,
      recInFrame: recIn,
      recOutFrame: recOut,
    };
  });
}

export function formatCmx3600(title: string, events: EditEvent[], fps = EDIT_FPS, smooth = false): string {
  const rate = timelineRate(fps);
  const safeTitle = title.replace(/[\r\n]+/g, " ").trim() || "Star Dust";
  const lines = [
    `TITLE: ${safeTitle}`,
    "FCM: NON-DROP FRAME",
    "*",
    "* STAR DUST EXPORT",
    "* Cuts, dissolves, and in/out only. This is not a Premiere or Resolve project.",
    "* MP4 is a review codec, not a mastering codec.",
    `* Timecode is ${rate} fps non-drop, the conformed rate the stitch uses.`,
    `* ${editRateNote(smooth)}`,
    "* This does not lock a character, lip-sync, or build a long film.",
    "",
  ];
  events.forEach((event, index) => {
    const number = String(index + 1).padStart(3, "0");
    const reel = event.reel.length >= 8 ? event.reel : event.reel.padEnd(8, " ");
    const transition =
      event.transition === "D"
        ? `D    ${String(event.dissolveFrames).padStart(3, "0")}`
        : "C       ";
    lines.push(
      `${number}  ${reel} V     ${transition} ${framesToTimecode(event.srcInFrame, rate)} ${framesToTimecode(event.srcOutFrame, rate)} ${framesToTimecode(event.recInFrame, rate)} ${framesToTimecode(event.recOutFrame, rate)}`
    );
    lines.push(`* FROM CLIP NAME: ${event.filename}`);
  });
  lines.push("");
  return lines.join("\n");
}

function workflowName(job: Job): string | null {
  if (job.provider !== "comfyui") return null;
  const id = comfyWorkflowFromModelName(job.modelName);
  if (!id) {
    return (
      job.modelName
        ?.replace(/\s*·\s*generated audio\s*$/i, "")
        .replace(/\s*·\s*low-memory preset\s*$/i, "")
        .trim() || null
    );
  }
  if (isCustomGraphId(id)) {
    const described = describeCustomGraph(id);
    if (!described.ok) return id;
    return `${described.title} (${id}, ${described.file})`;
  }
  if (!isComfyWorkflowId(id)) return id;
  const info = COMFY_WORKFLOWS[id];
  return `${info.title} (${info.file})`;
}

function roundFps(fps: number): number {
  return Math.round(fps * 1000) / 1000;
}

function chainSourceFor(shot: Shot, job: Job, shots: Shot[], jobs: Job[]): ChainSource | null {
  if (!shot.chainFromPrevious) return null;
  if (!shot.chainedStartImagePath || job.imagePath !== shot.chainedStartImagePath) return null;
  const framesBack = shot.chainedFrameBack == null ? 0 : shot.chainedFrameBack;
  const fromJob = shot.chainedFromJobId
    ? jobs.find((item) => item.id === shot.chainedFromJobId)
    : undefined;
  const fromShot = fromJob?.shotId ? shots.find((item) => item.id === fromJob.shotId) : undefined;
  if (!fromShot || !fromJob) {
    return {
      fromShot: null,
      fromVersion: null,
      fromFilename: null,
      framesBack,
      frame: chainFramePhrase(framesBack),
    };
  }
  const takes = orderedTakes(completedTakesFor(jobs, fromShot.id));
  const version = takes.some((take) => take.id === fromJob.id) ? takeVersion(takes, fromJob.id) : null;
  return {
    fromShot: shotCode(fromShot.position),
    fromVersion: version,
    fromFilename: version == null ? null : takeFilename(fromShot.position, version),
    framesBack,
    frame: chainFramePhrase(framesBack),
  };
}

function manifestFor(
  shot: Shot,
  job: Job,
  version: number,
  sharedStyleText: string,
  info: VideoStreamInfo,
  shots: Shot[],
  jobs: Job[],
  smoothFrameRate: string
): TakeManifest {
  const stillAbs = resolveDataPath(job.imagePath);
  if (!fs.existsSync(stillAbs)) {
    throw new Error(`Source still is missing for shot ${shot.position}.`);
  }
  const sourceStillSha256 = createHash("sha256").update(fs.readFileSync(stillAbs)).digest("hex");
  return {
    shot: shotCode(shot.position),
    version,
    filename: takeFilename(shot.position, version),
    prompt: job.prompt,
    sharedStyleText,
    provider: job.provider,
    comfyuiWorkflowName: workflowName(job),
    seed: job.seed == null ? null : job.seed,
    seedPinned: Boolean(shot.seedPinned),
    loras: effectiveLoras(getProject(shot.projectId) ?? { loras: [] }, shot),
    ...manifestSampler(effectiveSampler(getProject(shot.projectId) ?? { steps: null, cfg: null }, shot)),
    ...manifestNegativePrompt(
      effectiveNegativePrompt(getProject(shot.projectId) ?? { negativePrompt: null }, shot)
    ),
    sparseAttention: effectiveSparseAttention(getProject(shot.projectId) ?? { sparseAttention: null }, shot),
    stepCache: effectiveStepCache(getProject(shot.projectId) ?? { stepCache: null }, shot),
    generatedAudio: generatedAudioFromModelName(job.modelName),
    hasAudio: job.outputPath ? probeHasAudio(resolveDataPath(job.outputPath)) : false,
    frames: info.frames,
    fps: roundFps(info.fps),
    width: info.width,
    height: info.height,
    size: `${info.width}x${info.height}`,
    chainSource: chainSourceFor(shot, job, shots, jobs),
    sourceStillSha256,
    clipFlag: job.clipCheck?.flagged ? clipFlagLabel(job.clipCheck) : null,
    upscale: upscaleField(job, shot, jobs),
    smoothFrameRate,
  };
}

function upscaleField(job: Job, shot: Shot, jobs: Job[]): UpscaleManifest | null {
  if (!job.upscale) return null;
  const takes = orderedTakes(completedTakesFor(jobs, shot.id));
  const index = takes.findIndex((take) => take.id === job.upscale?.sourceJobId);
  const source =
    index < 0
      ? null
      : {
          version: index + 1,
          filename: takeFilename(shot.position, index + 1),
        };
  return upscaleManifest(job.upscale, source);
}

function zipSlug(name: string): string {
  const slug = name.replace(/[^a-z0-9-_]+/gi, "-").replace(/^-|-$/g, "");
  return slug || "star-dust";
}

export interface EditExport {
  filename: string;
  bytes: Buffer;
  edl: string;
  manifests: TakeManifest[];
  /** Captions snapped to the conformed rate. Null when the project has no SRT. */
  srt: string | null;
}

/**
 * Zip of the take each shot would stitch: the approved take when one is set,
 * otherwise the current take. One mp4 and one JSON manifest per take, plus a
 * CMX3600 EDL and contact-sheet.png. API keys, auth headers, and environment
 * values are not written.
 */
export async function buildEditExport(projectId: string): Promise<EditExport> {
  const project = getProject(projectId);
  if (!project) throw new Error("Project not found");
  const shots = listShots(projectId);
  const jobs = listJobs(projectId);
  const sharedStyle = styleBaseText(project.styleBase);
  const chosen: {
    shot: Shot;
    job: Job;
    abs: string;
    version: number;
    filename: string;
    info: VideoStreamInfo;
  }[] = [];

  const omissions: JoinOmission[] = [];
  for (const shot of shots) {
    if (shot.enabled === false) {
      omissions.push({ shotId: shot.id, position: shot.position, prompt: shot.prompt, reason: "disabled" });
      continue;
    }
    const takes = orderedTakes(completedTakesFor(jobs, shot.id));
    const job = cutTake(shot.selectedJobId, takes, shot.approvedJobId);
    if (!job?.outputPath) {
      omissions.push({ shotId: shot.id, position: shot.position, prompt: shot.prompt, reason: "no-clip" });
      continue;
    }
    const abs = resolveDataPath(job.outputPath);
    if (!fs.existsSync(abs)) {
      omissions.push({ shotId: shot.id, position: shot.position, prompt: shot.prompt, reason: "missing-file" });
      continue;
    }
    const version = takeVersion(takes, job.id);
    chosen.push({
      shot,
      job,
      abs,
      version,
      filename: takeFilename(shot.position, version),
      info: probeVideoStream(abs),
    });
  }

  if (chosen.length === 0) {
    throw new Error(
      joinOmissionWarning(omissions) ?? "No completed shots to export. Render at least one shot first."
    );
  }

  const filenames = new Set<string>();
  for (const part of chosen) {
    if (filenames.has(part.filename)) {
      throw new Error(`Two takes would share ${part.filename}. Export stopped so nothing is overwritten.`);
    }
    filenames.add(part.filename);
  }

  const target = resolveConformTarget(
    project,
    chosen.map((part) => ({ fps: part.info.fps, width: part.info.width, height: part.info.height }))
  );
  const seams = planStitchSeams(
    project,
    chosen.map((part) => ({
      shotId: part.shot.id,
      jobId: part.job.id,
      abs: part.abs,
      shot: part.shot,
      imagePath: part.job.imagePath,
    })),
    target.fps
  );
  const events = timelineEvents(
    chosen.map((part) => ({ filename: part.filename, frames: reviewFrames(part.info, target.fps) })),
    seams,
    target.fps
  );
  const leftOut = joinOmissionWarning(omissions);
  const smoothNote = editRateNote(project.smoothFps === true);
  const edl = formatCmx3600(project.name, events, target.fps, project.smoothFps === true) + (leftOut ? `* ${leftOut}\n` : "");
  const manifests = chosen.map((part) =>
    manifestFor(part.shot, part.job, part.version, sharedStyle, part.info, shots, jobs, smoothNote)
  );
  const cutSec = events.length === 0 ? 0 : events[events.length - 1].recOutFrame / target.fps;
  let srt: string | null = null;
  if (project.captionsPath) {
    const parsed = readSrtFile(resolveDataPath(project.captionsPath));
    if (parsed.errors.length > 0) throw new Error(parsed.errors.join(" "));
    const cues = cuesOnTimeline(parsed.cues, target.fps, cutSec);
    if (cues.length === 0) {
      throw new Error("Every caption sits past the end of this cut, so the SRT was not exported.");
    }
    srt = formatSrt(cues);
  }

  const zip = new JSZip();
  zip.file("cut.edl", edl);
  if (srt) zip.file("captions.srt", srt);
  const sheetDir = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-contact-"));
  try {
    const sheetAbs = path.join(sheetDir, "contact-sheet.png");
    await writeContactSheet(
      chosen.map((part) => ({
        abs: part.abs,
        shotId: part.shot.id,
        version: part.version,
        preview: false,
        provider: part.job.provider,
        seed: part.job.seed ?? null,
        ...manifestSampler(effectiveSampler(project, part.shot)),
        ...manifestNegativePrompt(effectiveNegativePrompt(project, part.shot)),
        durationSec: part.info.durationSec,
      })),
      sheetAbs
    );
    zip.file("contact-sheet.png", fs.readFileSync(sheetAbs));
  } finally {
    fs.rmSync(sheetDir, { recursive: true, force: true });
  }
  chosen.forEach((part, index) => {
    zip.file(part.filename, fs.readFileSync(part.abs));
    zip.file(part.filename.replace(/\.mp4$/i, ".json"), `${JSON.stringify(manifests[index], null, 2)}\n`);
  });

  const text = [edl, srt ?? "", ...manifests.map((item) => JSON.stringify(item)), ...Array.from(filenames)].join(
    "\n"
  );
  assertExportHasNoSecrets(text);

  const bytes = await zip.generateAsync({ type: "nodebuffer" });
  return {
    filename: `${zipSlug(project.name)}-edit.zip`,
    bytes,
    edl,
    manifests,
    srt,
  };
}
