/**
 * ComfyUI API graph that upscales a finished clip.
 * Core nodes only, taken from ComfyUI v0.46.0:
 * LoadVideo and GetVideoComponents and CreateVideo and SaveVideo (comfy_extras/nodes_video.py),
 * UpscaleModelLoader and ImageUpscaleWithModel (comfy_extras/nodes_upscale_model.py),
 * ImageScale and GetImageSize (nodes.py and comfy_extras/nodes_images.py),
 * OpticalFlowLoader (comfy_extras/nodes_void.py),
 * VideoDeflicker (comfy_extras/nodes_video_deflicker.py).
 * ImageUpscaleRAVU is a core node added after ComfyUI v0.50.0
 * (Comfy-Org/ComfyUI PR #18674, comfy_extras/nodes_ravu.py).
 * The graph is built here. The shipped JSON is the deflicker-on, model-size case.
 */

import {
  checkComfyReadiness,
  fillMissingRequiredInputs,
  type ComfyReadiness,
  type ModelSlot,
  type ReadinessIssue,
} from "./comfy-readiness";
import type { ClipUpscale, RavuRadius, UpscaleFactor, UpscaleMethod } from "./types";

export const UPSCALE_GRAPH_FILE = "workflows/comfyui-upscale.api.json";
export const UPSCALE_GRAPH_TITLE = "Upscale clip";

/** Placeholder in the shipped file. A run replaces it with the uploaded clip name. */
export const UPSCALE_VIDEO_PLACEHOLDER = "star-dust-clip.mp4";

/** Placeholder in the shipped file. A run replaces it with the file ComfyUI lists. */
export const UPSCALE_MODEL_PLACEHOLDER = "upscale-model.pth";

/**
 * OpticalFlowLoader at v0.46.0 lists files in models/optical_flow.
 * Its tooltip says only torchvision's raft_large.pth is supported.
 */
export const RAFT_CHECKPOINT = "raft_large.pth";
export const RAFT_FOLDER = "models/optical_flow";
export const UPSCALE_MODEL_FOLDER = "models/upscale_models";

/** VideoDeflicker defaults from define_schema in v0.46.0. */
export const UPSCALE_STRENGTH = 1;
export const UPSCALE_DIRECTION = "bidirectional";
export const UPSCALE_THRESHOLD = 0.1;

export const UPSCALE_TAKE_NAME = "ComfyUI clip upscale";

/** Stored on a RAVU take in place of a weight file name. */
export const RAVU_MODEL_LABEL = "RAVU 2x";
export const RAVU_RADIUS_DEFAULT: RavuRadius = 3;
export const RAVU_NODE = "ImageUpscaleRAVU";

export const UPSCALE_CREDIT_NOTE =
  "This pass does not spend hosted credits. ComfyUI on your machine is not billed here.";

export const UPSCALE_HONESTY =
  "This sharpens and enlarges the finished clip. It does not fix a face, a character, or motion, and it does not regenerate the shot. The original take stays on disk.";

export function upscaleMethodOf(upscale: Pick<ClipUpscale, "method">): UpscaleMethod {
  return upscale.method === "ravu" ? "ravu" : "model";
}

export function upscaleRadiusOf(upscale: Pick<ClipUpscale, "radius">): RavuRadius {
  return upscale.radius === 2 || upscale.radius === 4 ? upscale.radius : RAVU_RADIUS_DEFAULT;
}

/**
 * Model x1.5 and x2 resize to that multiple of the source.
 * RAVU already doubles, so only x1.5 needs a resize after the 2x pass.
 */
export function upscaleNeedsTargetSize(method: UpscaleMethod, factor: UpscaleFactor | null): boolean {
  if (factor == null) return false;
  if (method === "ravu" && factor === 2) return false;
  return true;
}

/** Shown on the job and in the edit manifest. */
export function upscaleNote(upscale: ClipUpscale): string {
  const method = upscaleMethodOf(upscale);
  const size =
    upscale.factor == null
      ? method === "ravu"
        ? "RAVU 2x"
        : "the model's own size"
      : `x${upscale.factor}`;
  const flicker = upscale.deflicker ? "deflicker on" : "deflicker off";
  if (method === "ravu") {
    return `Upscaled from take ${upscale.sourceJobId} with ${RAVU_MODEL_LABEL} (radius ${upscaleRadiusOf(upscale)}), ${size}, ${flicker}.`;
  }
  return `Upscaled from take ${upscale.sourceJobId} with ${upscale.model}, ${size}, ${flicker}.`;
}

export type UpscaleLink = [string, number];

export type UpscaleNode = {
  class_type: string;
  inputs: Record<string, string | number | boolean | UpscaleLink>;
  _meta: { title: string };
};

export type UpscaleGraph = Record<string, UpscaleNode>;

export type UpscaleGraphInput = {
  /** Name LoadVideo receives after the clip is uploaded. */
  videoName: string;
  /** File name UpscaleModelLoader receives. Unused when method is ravu. */
  modelName: string;
  /** False omits OpticalFlowLoader and VideoDeflicker. */
  deflicker: boolean;
  /** Omitted means the current model path. */
  method?: UpscaleMethod;
  /** ImageUpscaleRAVU radius. Used only when method is ravu. Default 3. */
  radius?: RavuRadius;
  /**
   * Even pixel size of the source clip times the factor.
   * Omit both to keep the upscale model's own size, or RAVU's 2x output.
   */
  width?: number | null;
  height?: number | null;
};

function node(
  classType: string,
  title: string,
  inputs: UpscaleNode["inputs"]
): UpscaleNode {
  return { class_type: classType, inputs, _meta: { title } };
}

function link(id: string, slot: number): UpscaleLink {
  return [id, slot];
}

/**
 * Even pixel size for the optional resize.
 * x1.5 and x2 are relative to the source clip, not a second multiply on the model output.
 */
export function upscaleTargetSize(
  width: number,
  height: number,
  factor: UpscaleFactor
): { width: number; height: number } {
  const even = (value: number) => {
    const rounded = Math.max(2, Math.round(value));
    return rounded % 2 === 0 ? rounded : rounded + 1;
  };
  return { width: even(width * factor), height: even(height * factor) };
}

/**
 * Load the clip, upscale each frame, optionally resize, deflicker against the
 * original frames scaled to the same size, and save with the source fps and audio.
 */
export function buildUpscaleGraph(input: UpscaleGraphInput): UpscaleGraph {
  const resize =
    input.width != null &&
    input.height != null &&
    Number.isFinite(input.width) &&
    Number.isFinite(input.height) &&
    input.width > 0 &&
    input.height > 0;
  const width = resize ? Math.round(input.width as number) : 0;
  const height = resize ? Math.round(input.height as number) : 0;
  const method = input.method === "ravu" ? "ravu" : "model";
  const radius = input.radius === 2 || input.radius === 4 ? input.radius : RAVU_RADIUS_DEFAULT;

  if (method === "ravu") {
    return buildRavuUpscaleGraph({
      videoName: input.videoName,
      deflicker: input.deflicker,
      radius,
      resize,
      width,
      height,
    });
  }

  const graph: UpscaleGraph = {
    "1": node("LoadVideo", "Load Video", { file: input.videoName }),
    "2": node("GetVideoComponents", "Get Video Components", { video: link("1", 0) }),
    "3": node("UpscaleModelLoader", "Load Upscale Model", { model_name: input.modelName }),
    "4": node("ImageUpscaleWithModel", "Upscale Image (using Model)", {
      upscale_model: link("3", 0),
      image: link("2", 0),
    }),
  };

  let images: UpscaleLink = link("4", 0);
  if (resize) {
    graph["5"] = node("ImageScale", "Scale To Target", {
      image: link("4", 0),
      upscale_method: "lanczos",
      width,
      height,
      crop: "disabled",
    });
    images = link("5", 0);
  }

  if (input.deflicker) {
    if (resize) {
      graph["6"] = node("ImageScale", "Scale Guide", {
        image: link("2", 0),
        upscale_method: "lanczos",
        width,
        height,
        crop: "disabled",
      });
    } else {
      graph["5"] = node("GetImageSize", "Get Image Size", { image: link("4", 0) });
      graph["6"] = node("ImageScale", "Scale Guide", {
        image: link("2", 0),
        upscale_method: "lanczos",
        width: link("5", 0),
        height: link("5", 1),
        crop: "disabled",
      });
    }
    graph["7"] = node("OpticalFlowLoader", "Load Optical Flow Model", {
      model_name: RAFT_CHECKPOINT,
    });
    graph["8"] = node("VideoDeflicker", "Video Deflicker", {
      optical_flow: link("7", 0),
      images,
      guide: link("6", 0),
      strength: UPSCALE_STRENGTH,
      direction: UPSCALE_DIRECTION,
      threshold: UPSCALE_THRESHOLD,
    });
    images = link("8", 0);
  }

  graph["9"] = node("CreateVideo", "Create Video", {
    images,
    audio: link("2", 1),
    fps: link("2", 2),
  });
  graph["10"] = node("SaveVideo", "Save Video", {
    video: link("9", 0),
    filename_prefix: "star-dust-upscale",
    format: "auto",
    codec: "auto",
  });
  return graph;
}

function buildRavuUpscaleGraph(input: {
  videoName: string;
  deflicker: boolean;
  radius: RavuRadius;
  resize: boolean;
  width: number;
  height: number;
}): UpscaleGraph {
  const graph: UpscaleGraph = {
    "1": node("LoadVideo", "Load Video", { file: input.videoName }),
    "2": node("GetVideoComponents", "Get Video Components", { video: link("1", 0) }),
    "3": node(RAVU_NODE, "Upscale Image/Mask (RAVU 2x)", {
      image: link("2", 0),
      radius: input.radius,
    }),
  };

  let images: UpscaleLink = link("3", 0);
  let nextId = 4;
  if (input.resize) {
    const scaleId = String(nextId);
    graph[scaleId] = node("ImageScale", "Scale To Target", {
      image: link("3", 0),
      upscale_method: "lanczos",
      width: input.width,
      height: input.height,
      crop: "disabled",
    });
    images = link(scaleId, 0);
    nextId += 1;
  }

  if (input.deflicker) {
    let guide: UpscaleLink;
    if (input.resize) {
      const guideId = String(nextId);
      graph[guideId] = node("ImageScale", "Scale Guide", {
        image: link("2", 0),
        upscale_method: "lanczos",
        width: input.width,
        height: input.height,
        crop: "disabled",
      });
      guide = link(guideId, 0);
      nextId += 1;
    } else {
      const sizeId = String(nextId);
      const guideId = String(nextId + 1);
      graph[sizeId] = node("GetImageSize", "Get Image Size", { image: link("3", 0) });
      graph[guideId] = node("ImageScale", "Scale Guide", {
        image: link("2", 0),
        upscale_method: "lanczos",
        width: link(sizeId, 0),
        height: link(sizeId, 1),
        crop: "disabled",
      });
      guide = link(guideId, 0);
      nextId += 2;
    }
    const flowId = String(nextId);
    const deflickerId = String(nextId + 1);
    graph[flowId] = node("OpticalFlowLoader", "Load Optical Flow Model", {
      model_name: RAFT_CHECKPOINT,
    });
    graph[deflickerId] = node("VideoDeflicker", "Video Deflicker", {
      optical_flow: link(flowId, 0),
      images,
      guide,
      strength: UPSCALE_STRENGTH,
      direction: UPSCALE_DIRECTION,
      threshold: UPSCALE_THRESHOLD,
    });
    images = link(deflickerId, 0);
    nextId += 2;
  }

  const createId = String(nextId);
  const saveId = String(nextId + 1);
  graph[createId] = node("CreateVideo", "Create Video", {
    images,
    audio: link("2", 1),
    fps: link("2", 2),
  });
  graph[saveId] = node("SaveVideo", "Save Video", {
    video: link(createId, 0),
    filename_prefix: "star-dust-upscale",
    format: "auto",
    codec: "auto",
  });
  return graph;
}

/** The file committed under workflows/. Deflicker on, model size, placeholders. */
export function shippedUpscaleGraph(): UpscaleGraph {
  return buildUpscaleGraph({
    videoName: UPSCALE_VIDEO_PLACEHOLDER,
    modelName: UPSCALE_MODEL_PLACEHOLDER,
    deflicker: true,
  });
}

export function upscaleModelSlots(input: {
  modelName: string | null;
  deflicker: boolean;
  method?: UpscaleMethod;
}): ModelSlot[] {
  const slots: ModelSlot[] = [];
  if (input.method !== "ravu" && input.modelName) {
    slots.push({
      classType: "UpscaleModelLoader",
      input: "model_name",
      filename: input.modelName,
      folder: UPSCALE_MODEL_FOLDER,
    });
  }
  if (input.deflicker) {
    slots.push({
      classType: "OpticalFlowLoader",
      title: "Load Optical Flow Model",
      input: "model_name",
      filename: RAFT_CHECKPOINT,
      folder: RAFT_FOLDER,
    });
  }
  return slots;
}

const DEFLICKER_NODE =
  "Missing node VideoDeflicker. ComfyUI v0.46.0, released 18 Nov 2026, added this core node. This server's /object_info list does not include it, so this ComfyUI is older than v0.46.0 or the node was removed. Update ComfyUI, or run this pass with deflicker off. Star Dust does not install nodes.";

const FLOW_NODE =
  "Missing node OpticalFlowLoader. Video Deflicker needs this core loader. This server's /object_info list does not include it. Update ComfyUI, or run this pass with deflicker off. Star Dust does not install nodes.";

const RAFT_FILE =
  `Missing file ${RAFT_CHECKPOINT}. OpticalFlowLoader at ComfyUI v0.46.0 says only torchvision's raft_large.pth is supported. Put that file in ComfyUI/${RAFT_FOLDER} so OpticalFlowLoader lists that exact name under model_name, then restart ComfyUI. Star Dust does not download weights.`;

const MODEL_UNSET =
  `UpscaleModelLoader needs the file name ComfyUI lists under ${UPSCALE_MODEL_FOLDER}. Star Dust does not download weights. The render does not start.`;

const RAVU_MISSING =
  "Missing node ImageUpscaleRAVU. ComfyUI newer than v0.50.0 added this core node (Comfy-Org/ComfyUI PR #18674, merged 25 Dec 2026). This server's /object_info list does not include it, so this ComfyUI is v0.50.0 or older, or the node was removed. Update ComfyUI to master or the next release after v0.50.0. Star Dust does not install nodes.";

function rewriteIssue(issue: ReadinessIssue): ReadinessIssue {
  if (issue.kind === "node" && issue.classType === "VideoDeflicker") {
    return { ...issue, nextStep: DEFLICKER_NODE };
  }
  if (issue.kind === "node" && issue.classType === "OpticalFlowLoader") {
    return { ...issue, nextStep: FLOW_NODE };
  }
  if (issue.kind === "node" && issue.classType === RAVU_NODE) {
    return { ...issue, nextStep: RAVU_MISSING };
  }
  if (issue.kind === "model" && issue.classType === "OpticalFlowLoader") {
    return { ...issue, nextStep: RAFT_FILE };
  }
  return issue;
}

/**
 * Readiness for the upscale graph.
 * Reuses the shipped object_info check. LoadVideo's file is an upload widget:
 * the clip is not on the server until the run uploads it, so that combo is not a block.
 * An omitted required input is noted and filled the same way as the other graphs.
 */
export function checkUpscaleReadiness(
  objectInfo: unknown,
  input: {
    modelName: string | null;
    deflicker: boolean;
    method?: UpscaleMethod;
    radius?: RavuRadius;
    width?: number | null;
    height?: number | null;
    /** A graph already built. Tests use this to plant a bad combo value. */
    graph?: UpscaleGraph;
  }
): ComfyReadiness {
  const method = input.method === "ravu" ? "ravu" : "model";
  const graph =
    input.graph ??
    buildUpscaleGraph({
      videoName: UPSCALE_VIDEO_PLACEHOLDER,
      modelName: input.modelName || UPSCALE_MODEL_PLACEHOLDER,
      deflicker: input.deflicker,
      method,
      radius: input.radius,
      width: input.width,
      height: input.height,
    });
  const slots = upscaleModelSlots({
    modelName: method === "ravu" ? null : input.modelName,
    deflicker: input.deflicker,
    method,
  });
  const readiness = checkComfyReadiness(graph, objectInfo, slots);
  const missingNodes = readiness.missingNodes.map(rewriteIssue);
  const missingModels = readiness.missingModels.map(rewriteIssue);
  if (method !== "ravu" && !input.modelName) {
    missingModels.push({
      kind: "model",
      classType: "UpscaleModelLoader",
      nodeId: "3",
      title: "Load Upscale Model",
      input: "model_name",
      folder: UPSCALE_MODEL_FOLDER,
      nextStep: MODEL_UNSET,
    });
  }
  const inputBlocks = readiness.inputBlocks.filter(
    (issue) => !(issue.classType === "LoadVideo" && issue.input === "file")
  );
  const ok =
    missingNodes.length === 0 && missingModels.length === 0 && inputBlocks.length === 0 && !readiness.invalid;
  return {
    ...readiness,
    ok,
    blocksQueue: !ok,
    missingNodes,
    missingModels,
    inputBlocks,
  };
}

/** Writes omitted required inputs. Does not replace a value the graph already sets. */
export function fillUpscaleGraph(
  graph: UpscaleGraph,
  objectInfo: unknown,
  slots: readonly ModelSlot[]
): ReturnType<typeof fillMissingRequiredInputs> {
  return fillMissingRequiredInputs(graph, objectInfo, slots);
}

export type UpscaleManifest = {
  sourceJobId: string;
  sourceVersion: number | null;
  sourceFilename: string | null;
  model: string;
  method: UpscaleMethod;
  radius: RavuRadius | null;
  factor: UpscaleFactor | null;
  deflicker: boolean;
  strength: number;
  direction: typeof UPSCALE_DIRECTION;
  threshold: number;
};

/** The settings Export for edit and the stitch manifest record. */
export function upscaleManifest(
  upscale: ClipUpscale,
  source: { version: number; filename: string } | null
): UpscaleManifest {
  return {
    sourceJobId: upscale.sourceJobId,
    sourceVersion: source?.version ?? null,
    sourceFilename: source?.filename ?? null,
    model: upscale.model,
    method: upscaleMethodOf(upscale),
    radius: upscaleMethodOf(upscale) === "ravu" ? upscaleRadiusOf(upscale) : null,
    factor: upscale.factor,
    deflicker: upscale.deflicker,
    strength: UPSCALE_STRENGTH,
    direction: UPSCALE_DIRECTION,
    threshold: UPSCALE_THRESHOLD,
  };
}

const MODEL_FILE = /\.(safetensors|pth|pt|ckpt|bin)$/i;

/** The file name ComfyUI lists. A subfolder prefix is allowed. `..` is not. */
export function parseUpscaleModelName(
  value: unknown
): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof value !== "string") {
    return { ok: false, error: "The upscale model name is missing." };
  }
  const name = value.trim();
  if (!name || name.length > 180) {
    return { ok: false, error: "The upscale model name is missing." };
  }
  if (
    name.includes("\\") ||
    name.includes("\0") ||
    name.startsWith("/") ||
    name.split("/").some((part) => part === "" || part === "." || part === "..")
  ) {
    return {
      ok: false,
      error: "The upscale model name has to be the file name ComfyUI lists, not a path.",
    };
  }
  if (!MODEL_FILE.test(name)) {
    return {
      ok: false,
      error: "The upscale model name needs a file extension such as .safetensors or .pth.",
    };
  }
  return { ok: true, name };
}

/** Omitted, native, x1.5, or x2. Anything else is refused. */
export function parseUpscaleFactor(
  value: unknown
): { ok: true; factor: UpscaleFactor | null } | { ok: false; error: string } {
  if (value == null || value === "" || value === "native" || value === "model") {
    return { ok: true, factor: null };
  }
  if (value === 1.5 || value === "1.5" || value === "x1.5") return { ok: true, factor: 1.5 };
  if (value === 2 || value === "2" || value === "x2") return { ok: true, factor: 2 };
  return { ok: false, error: "factor must be omitted, x1.5, or x2." };
}

/** Omitted means the current model path. */
export function parseUpscaleMethod(
  value: unknown
): { ok: true; method: UpscaleMethod } | { ok: false; error: string } {
  if (value == null || value === "" || value === "model") return { ok: true, method: "model" };
  if (value === "ravu") return { ok: true, method: "ravu" };
  return { ok: false, error: "method must be omitted, model, or ravu." };
}

/** Omitted means 3. Used when method is ravu. */
export function parseUpscaleRadius(
  value: unknown
): { ok: true; radius: RavuRadius } | { ok: false; error: string } {
  if (value == null || value === "") return { ok: true, radius: RAVU_RADIUS_DEFAULT };
  if (value === 2 || value === "2") return { ok: true, radius: 2 };
  if (value === 3 || value === "3") return { ok: true, radius: 3 };
  if (value === 4 || value === "4") return { ok: true, radius: 4 };
  return { ok: false, error: "radius must be 2, 3, or 4." };
}

/** Omitted means on. */
export function parseUpscaleDeflicker(
  value: unknown
): { ok: true; deflicker: boolean } | { ok: false; error: string } {
  if (value == null || value === "") return { ok: true, deflicker: true };
  if (value === true || value === "true" || value === "on" || value === 1) {
    return { ok: true, deflicker: true };
  }
  if (value === false || value === "false" || value === "off" || value === 0) {
    return { ok: true, deflicker: false };
  }
  return { ok: false, error: "deflicker must be true or false." };
}

export function formatUpscaleIssues(readiness: ComfyReadiness): string {
  const issues = [
    ...readiness.missingNodes,
    ...readiness.missingModels,
    ...readiness.inputBlocks,
  ];
  if (readiness.invalid && issues.length === 0) {
    return readiness.missingNodes[0]?.nextStep || "ComfyUI readiness did not return this graph.";
  }
  return issues.map((issue) => issue.nextStep).join("\n");
}
