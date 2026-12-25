/**
 * A builder's own ComfyUI API graph, plus the mapping that names where
 * Star Dust writes the still, the prompt, and the rest.
 *
 * Pure: no disk, no network, no secrets. The files live in
 * custom-workflow-files.ts. A broken mapping is refused in full.
 * Nothing here changes the shipped graphs.
 */

export type GraphNode = {
  class_type?: string;
  inputs?: Record<string, unknown>;
  _meta?: { title?: string };
};

export type ApiGraph = Record<string, GraphNode>;

export type InputBinding = {
  node: string;
  input: string;
  /**
   * Only endImage uses this. True means a shot with no end still still runs:
   * the mapped LoadImage and the wire that reads it are left out of the prompt.
   */
  optional?: boolean;
};

/**
 * A MODEL output LoRAs are chained after.
 * output is the slot index. The mapping file may omit it, and then it is 0.
 */
export type CustomModelAnchor = {
  node: string;
  output: number;
};

export type FrameRule = {
  /** The text from the mapping, such as 4n+1. */
  text: string;
  step: number;
  offset: number;
};

/**
 * Where the played clip's fps is written after the sampled length is counted.
 * scale multiplies frames.fps. lengthScale and lengthOffset, when both are set,
 * name the played frame count: lengthScale * sampled length + lengthOffset.
 */
export type CustomFramePlayback = {
  node: string;
  input: string;
  scale: number;
  lengthScale: number | null;
  lengthOffset: number | null;
};

export type CustomFrameMap = {
  node: string;
  input: string;
  fps: number;
  rule: FrameRule | null;
  min: number | null;
  max: number | null;
  /** Null when the export's fps widget is left as it is. */
  playback: CustomFramePlayback | null;
};

export type CustomSizeMap = {
  width: InputBinding;
  height: InputBinding;
  maxWidth: number;
  maxHeight: number;
  snap: number;
};

export type CustomLowMemory = {
  maxFrames: number | null;
  maxWidth: number | null;
  maxHeight: number | null;
};

export type CustomGraphMap = {
  name: string;
  startImage: InputBinding;
  prompt: InputBinding | null;
  negativePrompt: InputBinding | null;
  seed: InputBinding | null;
  /** Where a step override is written. Null when the mapping does not name one. */
  steps: InputBinding | null;
  /** Where a CFG override is written. Null when the mapping does not name one. */
  cfg: InputBinding | null;
  /**
   * MODEL outputs a LoRA list is chained after.
   * Empty when the mapping does not name one. The graph is then left alone.
   */
  model: CustomModelAnchor[];
  frames: CustomFrameMap | null;
  size: CustomSizeMap | null;
  endImage: InputBinding | null;
  output: { node: string };
  lowMemory: CustomLowMemory | null;
};

export type CustomGraph = {
  id: `custom:${string}`;
  slug: string;
  /** Path shown to the builder. Not an absolute path. */
  apiFile: string;
  mapFile: string;
  nodes: ApiGraph;
  map: CustomGraphMap;
};

export type CustomGraphCard = {
  id: `custom:${string}`;
  slug: string;
  title: string;
  file: string;
  ok: boolean;
  errors: string[];
  goodAt: string;
  memory: string;
  defaults: string;
  lowMemory: string;
  detail: string;
  needsEndImage: boolean;
  readsPrompt: boolean;
  /** True when the mapping names a MODEL output for a LoRA list. */
  loadsLoras: boolean;
};

const MAP_KEYS = [
  "name",
  "startImage",
  "prompt",
  "negativePrompt",
  "seed",
  "steps",
  "cfg",
  "model",
  "frames",
  "size",
  "endImage",
  "output",
  "lowMemory",
] as const;

const BINDING_KEYS = ["node", "input"] as const;
const MODEL_ENTRY_KEYS = ["node", "output"] as const;
const FRAME_KEYS = ["node", "input", "fps", "rule", "min", "max", "playback"] as const;
const PLAYBACK_KEYS = ["node", "input", "scale", "lengthScale", "lengthOffset"] as const;
const SIZE_KEYS = ["width", "height", "maxWidth", "maxHeight", "snap"] as const;
const LOW_KEYS = ["maxFrames", "maxWidth", "maxHeight"] as const;
const OUTPUT_KEYS = ["node"] as const;

const RULE_TEXT = /^([1-9]\d*)n\+([0-9]+)$/;

export function parseFrameRule(text: string): FrameRule | null {
  const match = RULE_TEXT.exec(text.trim());
  if (!match) return null;
  const step = Number(match[1]);
  const offset = Number(match[2]);
  if (!Number.isInteger(step) || !Number.isInteger(offset)) return null;
  if (step < 1 || step > 1024) return null;
  if (offset < 0 || offset >= step) return null;
  return { text: `${step}n+${offset}`, step, offset };
}

export function formatCustomGraphFailure(id: string, errors: readonly string[]): string {
  return [`Custom graph ${id} cannot be used.`, ...errors, "Star Dust does not fall back to a shipped graph."].join(
    "\n"
  );
}

export function customEndMissingMessage(name: string, id: string): string {
  return `${name} (${id}) needs an end still. This shot has no end image, so the job was not started. Star Dust does not switch this graph to another one.`;
}

/** True when a named end image is required. An optional end image is not. */
export function customGraphRequiresEndImage(end: InputBinding | null): boolean {
  return end !== null && end.optional !== true;
}

/**
 * Checks the mapping against the API graph.
 * Every problem is returned. A failure has no map, so a caller cannot apply part of it.
 */
export function validateCustomGraph(
  graph: unknown,
  mapping: unknown
): { ok: true; nodes: ApiGraph; map: CustomGraphMap } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  const nodes = readGraph(graph, errors);
  const draft = readMap(mapping, errors);
  if (nodes && draft.bindings.length > 0) checkBindings(nodes, draft.bindings, errors);
  if (nodes && draft.model.length > 0) checkModelNodes(nodes, draft.model, errors);
  if (!draft.map || errors.length > 0 || !nodes) {
    return { ok: false, errors: errors.length > 0 ? errors : ["The mapping could not be read."] };
  }
  const record: ApiGraph = {};
  for (const [id, node] of Array.from(nodes.entries())) record[id] = node;
  return { ok: true, nodes: record, map: draft.map };
}

export function lowMemorySummary(map: CustomGraphMap): { text: string; changes: boolean } {
  const caps: string[] = [];
  if (map.lowMemory?.maxFrames != null) caps.push(`caps the frame count at ${map.lowMemory.maxFrames}`);
  if (map.lowMemory?.maxWidth != null && map.lowMemory.maxHeight != null) {
    caps.push(`fits the still inside ${map.lowMemory.maxWidth}×${map.lowMemory.maxHeight}`);
  }
  if (caps.length === 0) {
    return {
      changes: false,
      text: "The low-memory preset does nothing for this graph. It does not change the frame count or the size.",
    };
  }
  return {
    changes: true,
    text: `The low-memory preset ${caps.join(" and ")}. The weights are still whatever the graph loads.`,
  };
}

export function defaultsSummary(map: CustomGraphMap): string {
  const parts: string[] = [];
  if (map.frames) {
    const rule = map.frames.rule ? `, snapped to ${map.frames.rule.text}` : "";
    const floor = map.frames.min != null ? `, at least ${map.frames.min}` : "";
    const cap = map.frames.max != null ? `, capped at ${map.frames.max} frames` : "";
    const played = playbackClause(map.frames);
    const line = `Shot seconds become a frame count at ${map.frames.fps} fps${rule}${floor}${cap}`;
    parts.push(played ? `${line}. ${played}` : line);
  } else {
    parts.push("The frame count stays as it is in the export");
  }
  if (map.size) {
    parts.push(`the still is fitted inside ${map.size.maxWidth}×${map.size.maxHeight}`);
  } else {
    parts.push("the size stays as it is in the export");
  }
  return `${parts.join(". ")}.`;
}

export function customGraphCard(graph: CustomGraph): CustomGraphCard {
  const memory =
    "No measured VRAM or system RAM. This graph loads whatever files are already named in it. The licence for those weights is yours.";
  const reads = graph.map.prompt
    ? "Star Dust writes the shot prompt."
    : "The mapping does not name a prompt, so the prompt is not written.";
  const end = graph.map.endImage
    ? graph.map.endImage.optional
      ? "An end still is sent when the shot has one. A shot without one still runs."
      : "An end still is required. A shot without one does not run."
    : "An end still is not sent.";
  const low = lowMemorySummary(graph.map);
  return {
    id: graph.id,
    slug: graph.slug,
    title: graph.map.name,
    file: graph.apiFile,
    ok: true,
    errors: [],
    goodAt: `Your ComfyUI graph. Star Dust injects the start image. ${reads} ${end} Star Dust does not install nodes. Star Dust does not download weights.`,
    memory,
    defaults: defaultsSummary(graph.map),
    lowMemory: low.text,
    detail: `${graph.apiFile} and ${graph.mapFile}. The video is read from node ${graph.map.output.node}.`,
    needsEndImage: customGraphRequiresEndImage(graph.map.endImage),
    readsPrompt: graph.map.prompt !== null,
    loadsLoras: graph.map.model.length > 0,
  };
}

export function failedCustomCard(id: `custom:${string}`, slug: string, errors: string[]): CustomGraphCard {
  return {
    id,
    slug,
    title: id,
    file: `data/workflows/${slug}.api.json`,
    ok: false,
    errors,
    goodAt: errors.join(" "),
    memory: "",
    defaults: "",
    lowMemory: "The low-memory preset cannot run, because this mapping is not usable.",
    detail: formatCustomGraphFailure(id, errors),
    needsEndImage: false,
    readsPrompt: false,
    loadsLoras: false,
  };
}

export type CustomGraphNote = {
  id: `custom:${string}`;
  ok: boolean;
  title: string;
  file: string;
  errors: string[];
  readsPrompt: boolean;
  needsEndImage: boolean;
  /** True when an end still is written only if the shot has one. */
  endImageOptional: boolean;
  sendsSeed: boolean;
  sendsSteps: boolean;
  sendsCfg: boolean;
  /** True when a LoRA list is inserted after the mapped model outputs. */
  loadsLoras: boolean;
  sendsFrames: boolean;
  sendsSize: boolean;
  frameSummary: string;
  sizeSummary: string;
  lowMemory: string;
  lowMemoryChanges: boolean;
  outputNode: string;
};

export function noteFromGraph(graph: CustomGraph): CustomGraphNote {
  const low = lowMemorySummary(graph.map);
  return {
    id: graph.id,
    ok: true,
    title: graph.map.name,
    file: graph.apiFile,
    errors: [],
    readsPrompt: graph.map.prompt !== null,
    needsEndImage: customGraphRequiresEndImage(graph.map.endImage),
    endImageOptional: graph.map.endImage?.optional === true,
    sendsSeed: graph.map.seed !== null,
    sendsSteps: graph.map.steps !== null,
    sendsCfg: graph.map.cfg !== null,
    loadsLoras: graph.map.model.length > 0,
    sendsFrames: graph.map.frames !== null,
    sendsSize: graph.map.size !== null,
    frameSummary: graph.map.frames
      ? defaultsSummary(graph.map)
      : "The frame count stays as it is in the export.",
    sizeSummary: graph.map.size
      ? `the still fitted inside ${graph.map.size.maxWidth}×${graph.map.size.maxHeight}`
      : "the size stays as it is in the export",
    lowMemory: low.text,
    lowMemoryChanges: low.changes,
    outputNode: graph.map.output.node,
  };
}

export function noteFromFailure(id: `custom:${string}`, errors: string[]): CustomGraphNote {
  const slug = id.slice("custom:".length);
  return {
    id,
    ok: false,
    title: id,
    file: `data/workflows/${slug}.api.json`,
    errors,
    readsPrompt: false,
    needsEndImage: false,
    endImageOptional: false,
    sendsSeed: false,
    sendsSteps: false,
    sendsCfg: false,
    loadsLoras: false,
    sendsFrames: false,
    sendsSize: false,
    frameSummary: "",
    sizeSummary: "",
    lowMemory: "The low-memory preset cannot run, because this mapping is not usable.",
    lowMemoryChanges: false,
    outputNode: "",
  };
}

export function formatCustomProviderNote(
  note: CustomGraphNote,
  opts: {
    modelName: string;
    lowMemory: boolean;
    hasEndImage: boolean;
    hasCharacterSheet: boolean;
    serverNote: string;
  }
): { providerNote: string; characterNote?: string } {
  if (!note.ok) {
    return {
      providerNote: formatCustomGraphFailure(note.id, note.errors),
      characterNote: opts.hasCharacterSheet
        ? "Character sheet was not sent. This custom graph is not usable, so the face will not match the sheet."
        : undefined,
    };
  }
  const sends: string[] = ["the start image"];
  if (note.readsPrompt) sends.push("the prompt");
  if (note.needsEndImage) sends.push("the end image");
  else if (note.endImageOptional) sends.push("the end image when the shot has one");
  if (note.sendsFrames) sends.push("a frame count from the shot duration");
  if (note.sendsSize) sends.push("the output size");
  if (note.sendsSeed) sends.push("the seed");
  if (note.sendsSteps) sends.push("the step count when the shot or project sets one");
  if (note.sendsCfg) sends.push("CFG when the shot or project sets one");
  const parts = [
    `${opts.modelName} posts ${note.file}, polls history, and downloads the video from node ${note.outputNode}. ${note.title}. Star Dust sends ${sends.join(", ")}. ${note.frameSummary} Star Dust does not install custom nodes. Star Dust does not download weights. The licence for the weights is yours. ${opts.serverNote}`,
  ];
  if (note.loadsLoras) {
    parts.push(
      "A LoRA list on the shot or the project is inserted after each mapped model output. An empty list leaves the graph as it is."
    );
  }
  if (opts.lowMemory) {
    parts.push(`The low-memory preset is on. ${note.lowMemory}`);
  } else if (!note.lowMemoryChanges) {
    parts.push(note.lowMemory);
  }
  if (note.needsEndImage) {
    parts.push(
      opts.hasEndImage
        ? "The end image is sent to the mapped input."
        : customEndMissingMessage(note.title, note.id)
    );
  } else if (note.endImageOptional) {
    parts.push(
      opts.hasEndImage
        ? "The end image is sent to the mapped input."
        : "This shot has no end still. The last frame stays unconnected, and the shot still runs."
    );
  } else if (opts.hasEndImage) {
    parts.push("The end image was not sent. This mapping does not name an end image.");
  }
  if (!note.readsPrompt) {
    parts.push("The mapping does not name a prompt input, so the text prompt is not written.");
  }
  const characterNote = opts.hasCharacterSheet
    ? "Character sheet was not sent. This custom graph has no reference-image input, so the face will not match the sheet."
    : undefined;
  return { providerNote: parts.join(" "), characterNote };
}

/** Active frame cap. Low memory uses its own cap only when the mapping sets one. */
export function frameCap(map: CustomGraphMap, lowMemory: boolean): number | null {
  if (!map.frames) return null;
  if (lowMemory && map.lowMemory?.maxFrames != null) return map.lowMemory.maxFrames;
  return map.frames.max;
}

export function sizeLimits(
  map: CustomGraphMap,
  lowMemory: boolean
): { maxWidth: number; maxHeight: number; snap: number } | null {
  if (!map.size) return null;
  if (lowMemory && map.lowMemory?.maxWidth != null && map.lowMemory.maxHeight != null) {
    return {
      maxWidth: map.lowMemory.maxWidth,
      maxHeight: map.lowMemory.maxHeight,
      snap: map.size.snap,
    };
  }
  return { maxWidth: map.size.maxWidth, maxHeight: map.size.maxHeight, snap: map.size.snap };
}

/**
 * Shot seconds become a frame count.
 * The rule snaps to An+B. A cap snaps down so the result still matches the rule.
 */
export function snapFrameCount(durationSec: number, frames: CustomFrameMap, cap: number | null): number {
  const seconds = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 4;
  const raw = Math.max(1, Math.round(seconds * frames.fps));
  const min = frames.min ?? 1;
  let length = alignUp(raw, frames.rule, min);
  if (cap != null && length > cap) length = alignDown(cap, frames.rule);
  if (length < min) length = alignUp(min, frames.rule, min);
  return length;
}

/** fps written to the playback input. Null when the mapping does not name one. */
export function playbackFps(frames: CustomFrameMap): number | null {
  if (!frames.playback) return null;
  return frames.fps * frames.playback.scale;
}

/**
 * Frame count after a temporal change named on the mapping.
 * The sampled length is returned when playback does not name a length change.
 */
export function playedFrameCount(sampled: number, frames: CustomFrameMap): number {
  const play = frames.playback;
  if (!play || play.lengthScale == null || play.lengthOffset == null) return sampled;
  return play.lengthScale * sampled + play.lengthOffset;
}

/** Fit a still inside the box. A still that is already inside is not enlarged. Sides snap. */
export function fitInsideBox(
  width: number,
  height: number,
  limits: { maxWidth: number; maxHeight: number; snap: number }
): { width: number; height: number } {
  const { maxWidth, maxHeight, snap } = limits;
  if (!(width > 0) || !(height > 0)) return { width: maxWidth, height: maxHeight };
  const scale = Math.min(maxWidth / width, maxHeight / height, 1);
  let nextWidth = Math.max(snap, Math.round((width * scale) / snap) * snap);
  let nextHeight = Math.max(snap, Math.round((height * scale) / snap) * snap);
  if (nextWidth > maxWidth) nextWidth = Math.floor(maxWidth / snap) * snap;
  if (nextHeight > maxHeight) nextHeight = Math.floor(maxHeight / snap) * snap;
  if (nextWidth < snap) nextWidth = snap;
  if (nextHeight < snap) nextHeight = snap;
  return { width: nextWidth, height: nextHeight };
}

export type CustomInjectInput = {
  imageName: string;
  endImageName?: string | null;
  prompt: string;
  seed: number;
  durationSec: number;
  width: number;
  height: number;
  lowMemory: boolean;
  /**
   * When set, and the mapping names negativePrompt, that text replaces the export.
   * Null or omitted leaves the export's text. A mapping with no negativePrompt is left alone.
   */
  negativePrompt?: string | null;
};

/**
 * Writes the mapped values into a copy of the graph.
 * The negative prompt is written only when an override is set and the mapping names negativePrompt.
 * Otherwise the export's text stays. It is not cleared.
 * Model filenames already in the graph stay. Throws if a mapped input is missing, so a partial write is not returned.
 */
export function injectCustomWorkflow(nodes: ApiGraph, map: CustomGraphMap, opts: CustomInjectInput): ApiGraph {
  const next = structuredClone(nodes);
  writeBinding(next, map.startImage, opts.imageName);
  if (map.endImage) {
    if (opts.endImageName) {
      writeBinding(next, map.endImage, opts.endImageName);
    } else if (map.endImage.optional) {
      omitOptionalEndImage(next, map.endImage, map);
    } else {
      throw new Error("End image is mapped and no filename was provided.");
    }
  }
  if (map.prompt) writeBinding(next, map.prompt, opts.prompt);
  if (map.negativePrompt && opts.negativePrompt) writeBinding(next, map.negativePrompt, opts.negativePrompt);
  if (map.seed) writeBinding(next, map.seed, opts.seed);
  if (map.frames) {
    const count = snapFrameCount(opts.durationSec, map.frames, frameCap(map, opts.lowMemory));
    writeBinding(next, map.frames, count);
    const rate = playbackFps(map.frames);
    if (map.frames.playback && rate != null) writeBinding(next, map.frames.playback, rate);
  }
  const limits = sizeLimits(map, opts.lowMemory);
  if (map.size && limits) {
    const fitted = fitInsideBox(opts.width, opts.height, limits);
    writeBinding(next, map.size.width, fitted.width);
    writeBinding(next, map.size.height, fitted.height);
  }
  return next;
}

/** Box the preflight note compares a still with. Null when this graph does not map a size. */
export function preflightBox(
  map: CustomGraphMap,
  lowMemory: boolean
): { width: number; height: number; writes: string; name: string } | null {
  const limits = sizeLimits(map, lowMemory);
  if (!limits) return null;
  return {
    width: limits.maxWidth,
    height: limits.maxHeight,
    writes: `This custom graph fits the still inside ${limits.maxWidth}×${limits.maxHeight}`,
    name: "this custom graph's box",
  };
}

type ParsedBinding = { label: string; node: string; input: string | null };

/**
 * A shot with no end still leaves the end LoadImage out of the prompt and drops
 * the wire that reads it. The rest of the graph is not rewired.
 */
function omitOptionalEndImage(nodes: ApiGraph, binding: InputBinding, map: CustomGraphMap): void {
  if (binding.node === map.output.node || binding.node === map.startImage.node) {
    throw new Error(
      `Custom graph injection cannot leave out node ${binding.node}. The optional end image has to name its own LoadImage.`
    );
  }
  delete nodes[binding.node];
  for (const node of Object.values(nodes)) {
    if (!node.inputs) continue;
    for (const [key, value] of Object.entries(node.inputs)) {
      if (isLink(value) && String(value[0]) === binding.node) delete node.inputs[key];
    }
  }
}

function writeBinding(nodes: ApiGraph, binding: { node: string; input: string }, value: unknown) {
  const node = nodes[binding.node];
  if (!node?.inputs || !Object.prototype.hasOwnProperty.call(node.inputs, binding.input)) {
    throw new Error(`Custom graph injection missed node ${binding.node} input ${binding.input}.`);
  }
  node.inputs[binding.input] = value;
}

function alignUp(value: number, rule: FrameRule | null, min: number): number {
  let length = Math.round(value);
  if (length < min) length = min;
  if (!rule) return length;
  const rem = mod(length - rule.offset, rule.step);
  if (rem !== 0) length += rule.step - rem;
  return length;
}

function alignDown(value: number, rule: FrameRule | null): number {
  let length = Math.floor(value);
  if (!rule) return length;
  const rem = mod(length - rule.offset, rule.step);
  if (rem !== 0) length -= rem;
  return length;
}

function mod(value: number, step: number): number {
  return ((value % step) + step) % step;
}

function readGraph(graph: unknown, errors: string[]): Map<string, GraphNode> | null {
  if (!isRecord(graph)) {
    errors.push("The graph must be a JSON object of node ids, from ComfyUI's Export (API).");
    return null;
  }
  if (Array.isArray(graph.nodes)) {
    errors.push(
      "This file is a ComfyUI graph export, not an API export. In ComfyUI use Export (API). Star Dust reads that format only."
    );
    return null;
  }
  const nodes = new Map<string, GraphNode>();
  for (const [id, value] of Object.entries(graph)) {
    if (!isNode(value)) {
      errors.push(`Graph key "${id}" is not a node. An API export is a map of node ids to { class_type, inputs }.`);
      continue;
    }
    nodes.set(id, value);
  }
  if (nodes.size === 0) {
    errors.push("The graph has no nodes.");
    return null;
  }
  return nodes;
}

function readMap(
  mapping: unknown,
  errors: string[]
): { map: CustomGraphMap | null; bindings: ParsedBinding[]; model: CustomModelAnchor[] } {
  const bindings: ParsedBinding[] = [];
  if (!isRecord(mapping)) {
    errors.push("The mapping must be a JSON object.");
    return { map: null, bindings, model: [] };
  }
  const unknown = Object.keys(mapping).filter((key) => !MAP_KEYS.includes(key as (typeof MAP_KEYS)[number]));
  for (const key of unknown) {
    errors.push(`Unknown mapping field "${key}".`);
  }
  const name = readName(mapping.name, errors);
  const startImage = readBinding(mapping.startImage, "startImage", errors, true);
  const prompt = readOptionalBinding(mapping.prompt, "prompt", errors);
  const negativePrompt = readOptionalBinding(mapping.negativePrompt, "negativePrompt", errors);
  const seed = readOptionalBinding(mapping.seed, "seed", errors);
  const steps = readOptionalBinding(mapping.steps, "steps", errors);
  const cfg = readOptionalBinding(mapping.cfg, "cfg", errors);
  const model = readModel(mapping.model, errors);
  const endImage = readEndImage(mapping.endImage, errors);
  const frames = readFrames(mapping.frames, errors);
  const size = readSize(mapping.size, errors);
  const output = readOutput(mapping.output, errors);
  const lowMemory = readLowMemory(mapping.lowMemory, frames.ok ? frames.value : null, size.ok ? size.value : null, errors);
  pushBinding(bindings, "startImage", startImage);
  pushBinding(bindings, "prompt", prompt);
  pushBinding(bindings, "negativePrompt", negativePrompt);
  pushBinding(bindings, "seed", seed);
  pushBinding(bindings, "steps", steps);
  pushBinding(bindings, "cfg", cfg);
  pushBinding(bindings, "endImage", endImage);
  if (frames.binding) bindings.push(frames.binding);
  if (frames.playbackBinding) bindings.push(frames.playbackBinding);
  if (size.width) bindings.push({ label: "size.width", node: size.width.node, input: size.width.input });
  if (size.height) bindings.push({ label: "size.height", node: size.height.node, input: size.height.input });
  if (output) bindings.push({ label: "output", node: output.node, input: null });
  const shapeFailed =
    !name ||
    !startImage ||
    prompt === undefined ||
    negativePrompt === undefined ||
    seed === undefined ||
    steps === undefined ||
    cfg === undefined ||
    !model.ok ||
    endImage === undefined ||
    !frames.ok ||
    !size.ok ||
    !output ||
    lowMemory === undefined;
  if (shapeFailed) return { map: null, bindings, model: model.value };
  return {
    map: {
      name,
      startImage,
      prompt,
      negativePrompt,
      seed,
      steps,
      cfg,
      model: model.value,
      frames: frames.value,
      size: size.value,
      endImage,
      output,
      lowMemory,
    },
    bindings,
    model: model.value,
  };
}

function checkModelNodes(nodes: Map<string, GraphNode>, anchors: readonly CustomModelAnchor[], errors: string[]) {
  for (const anchor of anchors) {
    if (!nodes.has(anchor.node)) {
      errors.push(`model node "${anchor.node}" is not in the graph.`);
    }
  }
}

function readModel(value: unknown, errors: string[]): { ok: boolean; value: CustomModelAnchor[] } {
  if (value === undefined) return { ok: true, value: [] };
  if (!Array.isArray(value) || value.length === 0) {
    errors.push('model must be a list of { "node": "<id>" }. Omit the field when LoRAs should not be inserted.');
    return { ok: false, value: [] };
  }
  const anchors: CustomModelAnchor[] = [];
  const seen = new Set<string>();
  let ok = true;
  for (let index = 0; index < value.length; index += 1) {
    const label = value.length === 1 ? "model" : `model ${index + 1}`;
    const entry = value[index];
    if (!isRecord(entry)) {
      errors.push(`${label} must be { "node": "<id>" }.`);
      ok = false;
      continue;
    }
    const before = errors.length;
    pushUnknown(entry, MODEL_ENTRY_KEYS, label, errors);
    const node = readId(entry.node, `${label} node`, errors);
    let output = 0;
    let outputOk = true;
    if ("output" in entry && entry.output !== undefined) {
      if (typeof entry.output !== "number" || !Number.isInteger(entry.output) || entry.output < 0 || entry.output > 31) {
        errors.push(`${label} output must be a whole number from 0 to 31. Omit it to use 0.`);
        outputOk = false;
      } else {
        output = entry.output;
      }
    }
    if (errors.length > before) ok = false;
    if (!node || !outputOk) continue;
    const key = `${node}:${output}`;
    if (seen.has(key)) {
      errors.push(`${label} names node "${node}" output ${output}, which another model entry also names.`);
      ok = false;
      continue;
    }
    seen.add(key);
    anchors.push({ node, output });
  }
  return { ok, value: anchors };
}

function pushBinding(bindings: ParsedBinding[], label: string, value: InputBinding | null | undefined) {
  if (!value) return;
  bindings.push({ label, node: value.node, input: value.input });
}

function checkBindings(nodes: Map<string, GraphNode>, bindings: ParsedBinding[], errors: string[]) {
  const seen = new Set<string>();
  for (const binding of bindings) {
    if (binding.input) {
      const key = `${binding.node}.${binding.input}`;
      if (seen.has(key)) {
        errors.push(`${binding.label} uses node "${binding.node}" input "${binding.input}", which another field also uses.`);
      }
      seen.add(key);
    }
    const node = nodes.get(binding.node);
    if (!node) {
      errors.push(`${binding.label} node "${binding.node}" is not in the graph.`);
      continue;
    }
    if (!binding.input) continue;
    if (!node.inputs || !Object.prototype.hasOwnProperty.call(node.inputs, binding.input)) {
      errors.push(`${binding.label} node "${binding.node}" has no input "${binding.input}".`);
      continue;
    }
    if (isLink(node.inputs[binding.input])) {
      errors.push(
        `${binding.label} node "${binding.node}" input "${binding.input}" is wired to another node. Star Dust writes a value there and does not rewire the graph.`
      );
    }
  }
}

function readName(value: unknown, errors: string[]): string | null {
  if (typeof value !== "string") {
    errors.push("name must be a display name.");
    return null;
  }
  if (/[\u0000-\u001f]/.test(value)) {
    errors.push("name cannot contain a line break or a control character.");
    return null;
  }
  const name = value.trim();
  if (!name) {
    errors.push("name is empty.");
    return null;
  }
  if (name.length > 80) {
    errors.push("name is longer than 80 characters.");
    return null;
  }
  return name;
}

function readEndImage(value: unknown, errors: string[]): InputBinding | null | undefined {
  if (value === undefined) return null;
  if (!isRecord(value)) {
    errors.push("endImage must be { node, input }, or omit the field.");
    return undefined;
  }
  pushUnknown(value, ["node", "input", "optional"], "endImage", errors);
  const node = readId(value.node, "endImage node", errors);
  const input = readId(value.input, "endImage input", errors);
  let optional = false;
  if ("optional" in value && value.optional !== undefined) {
    if (typeof value.optional !== "boolean") {
      errors.push("endImage optional must be true or false. Omit it when an end still is required.");
      return undefined;
    }
    optional = value.optional;
  }
  if (!node || !input) return undefined;
  return optional ? { node, input, optional: true } : { node, input };
}

function readOptionalBinding(
  value: unknown,
  label: string,
  errors: string[]
): InputBinding | null | undefined {
  if (value === undefined) return null;
  const binding = readBinding(value, label, errors, false);
  if (!binding) return undefined;
  return binding;
}

function readBinding(value: unknown, label: string, errors: string[], required: boolean): InputBinding | null {
  if (value === undefined || value === null) {
    if (required) errors.push(`${label} is required.`);
    else errors.push(`${label} must be { node, input }, or omit the field.`);
    return null;
  }
  if (!isRecord(value)) {
    errors.push(`${label} must be { node, input }.`);
    return null;
  }
  pushUnknown(value, BINDING_KEYS, label, errors);
  const node = readId(value.node, `${label} node`, errors);
  const input = readId(value.input, `${label} input`, errors);
  if (!node || !input) return null;
  return { node, input };
}

function readOutput(value: unknown, errors: string[]): { node: string } | null {
  if (!isRecord(value)) {
    errors.push('output is required. Use { "node": "<id>" }, the node that saves the video.');
    return null;
  }
  pushUnknown(value, OUTPUT_KEYS, "output", errors);
  const node = readId(value.node, "output node", errors);
  if (!node) return null;
  return { node };
}

function readFrames(
  value: unknown,
  errors: string[]
): {
  ok: boolean;
  value: CustomFrameMap | null;
  binding: ParsedBinding | null;
  playbackBinding?: ParsedBinding | null;
} {
  if (value === undefined) return { ok: true, value: null, binding: null };
  if (!isRecord(value)) {
    errors.push("frames must be an object with node, input, and fps.");
    return { ok: false, value: null, binding: null };
  }
  pushUnknown(value, FRAME_KEYS, "frames", errors);
  const node = readId(value.node, "frames node", errors);
  const input = readId(value.input, "frames input", errors);
  const playback = readPlayback(value.playback, errors);
  if (typeof value.fps !== "number" || !Number.isFinite(value.fps) || value.fps <= 0 || value.fps > 240) {
    errors.push("frames fps must be a number greater than 0 and at most 240.");
  }
  let rule: FrameRule | null = null;
  if (value.rule !== undefined) {
    if (typeof value.rule !== "string") {
      errors.push('frames rule must be a string such as "4n+1" or "8n+1".');
    } else {
      rule = parseFrameRule(value.rule);
      if (!rule) {
        errors.push(
          `frames rule "${value.rule}" is not a length rule. Use 4n+1, 8n+1, or another An+B with B smaller than A. Omit rule to keep the rounded count, and use max to cap it.`
        );
      }
    }
  }
  const min = readBound(value.min, "frames min", errors);
  const max = readBound(value.max, "frames max", errors);
  if (min != null && max != null && min > max) {
    errors.push(`frames min is ${min} and max is ${max}. min cannot be greater than max.`);
  }
  if (rule && min != null && max != null && !ruleFits(rule, min, max)) {
    errors.push(`frames rule ${rule.text} has no length from ${min} to ${max}.`);
  } else if (rule && max != null && min == null && !ruleFits(rule, 1, max)) {
    errors.push(`frames rule ${rule.text} has no length from 1 to ${max}.`);
  }
  const fpsOk = typeof value.fps === "number" && Number.isFinite(value.fps) && value.fps > 0 && value.fps <= 240;
  const binding = node && input ? { label: "frames", node, input } : null;
  const rateOk = playbackRateOk(value.fps, playback.value, fpsOk, errors);
  const lengthOk = playbackLengthOk(playback.value, rule, min, max, value.rule, errors);
  const failed =
    !node ||
    !input ||
    !fpsOk ||
    !playback.ok ||
    !rateOk ||
    !lengthOk ||
    min === undefined ||
    max === undefined ||
    (value.rule !== undefined && rule === null) ||
    (min != null && max != null && min > max) ||
    (rule != null && min != null && max != null && !ruleFits(rule, min, max)) ||
    (rule != null && max != null && min == null && !ruleFits(rule, 1, max));
  if (failed || min === undefined || max === undefined || !node || !input) {
    return { ok: false, value: null, binding, playbackBinding: playback.binding };
  }
  return {
    ok: true,
    value: { node, input, fps: value.fps as number, rule, min, max, playback: playback.value },
    binding,
    playbackBinding: playback.binding,
  };
}

function playbackRateOk(fps: unknown, playback: CustomFramePlayback | null, fpsOk: boolean, errors: string[]): boolean {
  if (!playback || !fpsOk || typeof fps !== "number") return true;
  const rate = fps * playback.scale;
  if (rate >= 1 && rate <= 240) return true;
  errors.push(`frames playback writes ${rate} fps. Playback fps has to be from 1 to 240.`);
  return false;
}

function playbackLengthOk(
  playback: CustomFramePlayback | null,
  rule: FrameRule | null,
  min: number | null | undefined,
  max: number | null | undefined,
  ruleValue: unknown,
  errors: string[]
): boolean {
  if (!playback || playback.lengthScale == null || playback.lengthOffset == null) return true;
  if (ruleValue !== undefined && rule === null) return true;
  if (min === undefined || max === undefined) return true;
  const floor = min ?? 1;
  const low = alignUp(floor, rule, floor);
  let ok = true;
  if (playedLength(low, playback.lengthScale, playback.lengthOffset) < 1) {
    errors.push(
      `frames playback turns a sampled length of ${low} into fewer than 1 frame. The played count has to stay at least 1.`
    );
    ok = false;
  }
  if (max != null) {
    const high = alignDown(max, rule);
    if (high >= 1 && playedLength(high, playback.lengthScale, playback.lengthOffset) < 1) {
      errors.push(
        `frames playback turns a sampled length of ${high} into fewer than 1 frame. The played count has to stay at least 1.`
      );
      ok = false;
    }
  }
  return ok;
}

function playedLength(sampled: number, scale: number, offset: number): number {
  return scale * sampled + offset;
}

function readPlayback(
  value: unknown,
  errors: string[]
): { ok: boolean; value: CustomFramePlayback | null; binding: ParsedBinding | null } {
  if (value === undefined) return { ok: true, value: null, binding: null };
  if (!isRecord(value)) {
    errors.push('frames playback must be { "node", "input", "scale" }, or omit it.');
    return { ok: false, value: null, binding: null };
  }
  pushUnknown(value, PLAYBACK_KEYS, "frames playback", errors);
  const node = readId(value.node, "frames playback node", errors);
  const input = readId(value.input, "frames playback input", errors);
  const binding = node && input ? { label: "frames playback", node, input } : null;
  if (typeof value.scale !== "number" || !Number.isInteger(value.scale) || value.scale < 2 || value.scale > 8) {
    errors.push("frames playback scale must be a whole number from 2 to 8. Omit playback when the export's fps should stay.");
  }
  const scaleOk = typeof value.scale === "number" && Number.isInteger(value.scale) && value.scale >= 2 && value.scale <= 8;
  const lengthScale = readPlaybackLengthScale(value.lengthScale, errors);
  const lengthOffset = readPlaybackLengthOffset(value.lengthOffset, errors);
  const scaleSet = value.lengthScale !== undefined;
  const offsetSet = value.lengthOffset !== undefined;
  if (scaleSet !== offsetSet) {
    errors.push("frames playback lengthScale and lengthOffset name the played frame count. Set both, or omit both.");
  }
  if (!node || !input || !scaleOk || lengthScale === undefined || lengthOffset === undefined || scaleSet !== offsetSet) {
    return { ok: false, value: null, binding };
  }
  return {
    ok: true,
    value: {
      node,
      input,
      scale: value.scale as number,
      lengthScale: lengthScale,
      lengthOffset: lengthOffset,
    },
    binding,
  };
}

function readPlaybackLengthScale(value: unknown, errors: string[]): number | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 8) {
    errors.push("frames playback lengthScale must be a whole number from 1 to 8.");
    return undefined;
  }
  return value;
}

function readPlaybackLengthOffset(value: unknown, errors: string[]): number | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < -64 || value > 64) {
    errors.push("frames playback lengthOffset must be a whole number from -64 to 64.");
    return undefined;
  }
  return value;
}

function playbackClause(frames: CustomFrameMap): string | null {
  const play = frames.playback;
  if (!play) return null;
  const rate = frames.fps * play.scale;
  const shown = Number.isInteger(rate) ? String(rate) : String(rate);
  if (play.lengthScale == null || play.lengthOffset == null) return `Playback fps is written at ${shown}`;
  return `That count is sampled, then played as ${lengthChangeText(play.lengthScale, play.lengthOffset)}, at ${shown} fps`;
}

function lengthChangeText(scale: number, offset: number): string {
  const times = scale === 2 ? "twice the sampled length" : `${scale} times the sampled length`;
  if (offset === 0) return times;
  const n = Math.abs(offset);
  const frames = n === 1 ? "frame" : "frames";
  if (offset < 0) return `${times}, minus ${n} ${frames}`;
  return `${times}, plus ${n} ${frames}`;
}

function readSize(value: unknown, errors: string[]): {
  ok: boolean;
  value: CustomSizeMap | null;
  width: InputBinding | null;
  height: InputBinding | null;
} {
  if (value === undefined) return { ok: true, value: null, width: null, height: null };
  if (!isRecord(value)) {
    errors.push("size must be an object with width, height, maxWidth, and maxHeight.");
    return { ok: false, value: null, width: null, height: null };
  }
  pushUnknown(value, SIZE_KEYS, "size", errors);
  const width = readBinding(value.width, "size.width", errors, true);
  const height = readBinding(value.height, "size.height", errors, true);
  const snap = value.snap === undefined ? 32 : value.snap;
  if (typeof snap !== "number" || !Number.isInteger(snap) || snap < 1 || snap > 512) {
    errors.push("size snap must be a whole number from 1 to 512. Omit it to use 32.");
  }
  const maxWidth = readBound(value.maxWidth, "size maxWidth", errors);
  const maxHeight = readBound(value.maxHeight, "size maxHeight", errors);
  if (maxWidth === null) errors.push("size maxWidth is required.");
  if (maxHeight === null) errors.push("size maxHeight is required.");
  const snapOk = typeof snap === "number" && Number.isInteger(snap) && snap >= 1 && snap <= 512;
  if (snapOk && maxWidth != null && maxWidth < snap) errors.push(`size maxWidth ${maxWidth} is smaller than snap ${snap}.`);
  if (snapOk && maxHeight != null && maxHeight < snap) {
    errors.push(`size maxHeight ${maxHeight} is smaller than snap ${snap}.`);
  }
  if (snapOk && maxWidth != null && maxWidth >= snap && maxWidth % snap !== 0) {
    errors.push(`size maxWidth ${maxWidth} is not divisible by snap ${snap}.`);
  }
  if (snapOk && maxHeight != null && maxHeight >= snap && maxHeight % snap !== 0) {
    errors.push(`size maxHeight ${maxHeight} is not divisible by snap ${snap}.`);
  }
  if (!width || !height || !snapOk || maxWidth == null || maxHeight == null) {
    return { ok: false, value: null, width, height };
  }
  if (maxWidth < snap || maxHeight < snap || maxWidth % snap !== 0 || maxHeight % snap !== 0) {
    return { ok: false, value: null, width, height };
  }
  return { ok: true, value: { width, height, maxWidth, maxHeight, snap }, width, height };
}

function readLowMemory(
  value: unknown,
  frames: CustomFrameMap | null,
  size: CustomSizeMap | null,
  errors: string[]
): CustomLowMemory | null | undefined {
  if (value === undefined) return null;
  if (!isRecord(value)) {
    errors.push("lowMemory must be an object. Omit it when the preset should do nothing.");
    return undefined;
  }
  pushUnknown(value, LOW_KEYS, "lowMemory", errors);
  const maxFrames = readBound(value.maxFrames, "lowMemory maxFrames", errors);
  const maxWidth = readBound(value.maxWidth, "lowMemory maxWidth", errors);
  const maxHeight = readBound(value.maxHeight, "lowMemory maxHeight", errors);
  if (value.maxWidth !== undefined && value.maxHeight === undefined) {
    errors.push("lowMemory maxHeight is required when maxWidth is set.");
  }
  if (value.maxHeight !== undefined && value.maxWidth === undefined) {
    errors.push("lowMemory maxWidth is required when maxHeight is set.");
  }
  if ((maxFrames != null || value.maxFrames !== undefined) && !frames) {
    errors.push("lowMemory maxFrames is set, but frames is not mapped. Omit it. The preset cannot cap a frame count this graph does not name.");
  }
  if ((maxWidth != null || maxHeight != null || value.maxWidth !== undefined || value.maxHeight !== undefined) && !size) {
    errors.push("lowMemory sets a box, but size is not mapped. Omit it. The preset cannot resize a graph that does not name width and height.");
  }
  if (frames && maxFrames != null) {
    if (frames.min != null && maxFrames < frames.min) {
      errors.push(`lowMemory maxFrames is ${maxFrames}. frames min is ${frames.min}. The cap cannot be below the minimum.`);
    }
    if (frames.max != null && maxFrames > frames.max) {
      errors.push(`lowMemory maxFrames is ${maxFrames}. frames max is ${frames.max}. The low-memory cap cannot be higher than the normal cap.`);
    }
    const floor = frames.min ?? 1;
    if (frames.rule && !ruleFits(frames.rule, floor, maxFrames)) {
      errors.push(`lowMemory maxFrames ${maxFrames} does not match frames rule ${frames.rule.text}.`);
    }
  }
  if (size && maxWidth != null && maxHeight != null) {
    if (maxWidth > size.maxWidth || maxHeight > size.maxHeight) {
      errors.push(
        `lowMemory box ${maxWidth}×${maxHeight} is larger than the normal box ${size.maxWidth}×${size.maxHeight}.`
      );
    }
    if (maxWidth < size.snap || maxHeight < size.snap || maxWidth % size.snap !== 0 || maxHeight % size.snap !== 0) {
      errors.push(`lowMemory box ${maxWidth}×${maxHeight} must use whole multiples of snap ${size.snap}.`);
    }
  }
  if (maxFrames === undefined || maxWidth === undefined || maxHeight === undefined) return undefined;
  const widthSet = value.maxWidth !== undefined;
  const heightSet = value.maxHeight !== undefined;
  if (widthSet !== heightSet) return undefined;
  if (!frames && (value.maxFrames !== undefined || maxFrames != null)) return undefined;
  if (!size && (widthSet || heightSet)) return undefined;
  if (frames && maxFrames != null) {
    if (frames.min != null && maxFrames < frames.min) return undefined;
    if (frames.max != null && maxFrames > frames.max) return undefined;
    if (frames.rule && !ruleFits(frames.rule, frames.min ?? 1, maxFrames)) return undefined;
  }
  if (size && maxWidth != null && maxHeight != null) {
    if (maxWidth > size.maxWidth || maxHeight > size.maxHeight) return undefined;
    if (maxWidth < size.snap || maxHeight < size.snap || maxWidth % size.snap !== 0 || maxHeight % size.snap !== 0) {
      return undefined;
    }
  }
  return { maxFrames, maxWidth, maxHeight };
}

function ruleFits(rule: FrameRule, min: number, max: number): boolean {
  if (max < min) return false;
  const first = alignUp(min, rule, min);
  return first <= max;
}

function readBound(value: unknown, label: string, errors: string[]): number | null | undefined {
  if (value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > 10000) {
    errors.push(`${label} must be a whole number from 1 to 10000.`);
    return undefined;
  }
  return value;
}

function readId(value: unknown, label: string, errors: string[]): string | null {
  if (typeof value !== "string" || !value.trim() || value !== value.trim()) {
    errors.push(`${label} must be a string. Use the node id from the API export, such as "7".`);
    return null;
  }
  if (value.length > 64 || /[/\\]/.test(value) || value.includes("..")) {
    errors.push(`${label} "${value}" is not a node id.`);
    return null;
  }
  return value;
}

function pushUnknown(value: Record<string, unknown>, allowed: readonly string[], label: string, errors: string[]) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) errors.push(`${label} field "${key}" is not used.`);
  }
}

function isLink(value: unknown): value is [string | number, number, ...unknown[]] {
  if (!Array.isArray(value) || value.length < 2) return false;
  const [id, slot] = value;
  const idOk = typeof id === "string" || typeof id === "number";
  return idOk && typeof slot === "number" && Number.isFinite(slot);
}

function isNode(value: unknown): value is GraphNode {
  return isRecord(value) && typeof value.class_type === "string";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

