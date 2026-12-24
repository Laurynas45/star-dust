/**
 * Opt-in Step cache (ForecastCache) on a project and a shot.
 * Off leaves the queued graph as it is.
 * Forecast inserts core ForecastCache after the diffusion model, after any
 * LoRA chain, and after any BlockSparseAttention (Spark) node.
 * Pure: no disk, no network, no credits.
 *
 * Node inputs are the ComfyUI v0.50.0 Forecast Cache schema
 * (comfy_extras/nodes_easycache.py). Numeric defaults stay at that node's
 * own values: reuse_threshold 0.2, start_percent 0.15, end_percent 0.9,
 * max_skip 2.
 */

import { ComfyWorkflowId, StepCacheMode, isComfyWorkflowId } from "./types";

export const FORECAST_NODE_CLASS = "ForecastCache";

const CACHE_NODE_CLASSES = new Set(["ForecastCache", "EasyCache", "LazyCache"]);

/** Shipped graphs wrap MODEL through DIFFUSION_MODEL, including SVD. */
const APPLIES_FORECAST = new Set<ComfyWorkflowId>(["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"]);

export const FORECAST_VERSION_SENTENCE =
  "Step cache (ForecastCache) requires ComfyUI v0.50.0 or newer.";

export const FORECAST_ALREADY_PRESENT =
  "Step cache (ForecastCache) was not applied. This graph already has a ForecastCache, EasyCache, or LazyCache node.";

export const FORECAST_CUSTOM_UNMAPPED =
  "Step cache (ForecastCache) was not applied. This custom graph's mapping does not name a diffusion model.";

export const FORECAST_UNREAD =
  "Step cache (ForecastCache) was not applied. This graph could not be read, so the sample is unchanged.";

export const FORECAST_NO_OUTPUT =
  "Step cache (ForecastCache) was not applied. This graph has no diffusion model output that another node reads.";

export type ForecastGraphNode = {
  class_type?: string;
  inputs?: Record<string, unknown>;
  _meta?: { title?: string };
};

/** One MODEL output ForecastCache is inserted after. output defaults to 0. */
export type ForecastAnchor = {
  node: string;
  output: number;
};

export type ForecastApplyResult<T> = {
  /** Same object when nothing was inserted. */
  workflow: T;
  applied: boolean;
  notes: string[];
};

const MODEL_LOADERS = new Set(["UNETLoader", "CheckpointLoaderSimple", "ImageOnlyCheckpointLoader"]);

const CHAIN_NODES = new Set(["LoraLoaderModelOnly", "BlockSparseAttention"]);

export function isStepCacheMode(value: unknown): value is StepCacheMode {
  return value === "off" || value === "forecast";
}

/** Shot value replaces the project value. Null on the shot keeps the project value. Null there is off. */
export function effectiveStepCache(
  project: { stepCache?: StepCacheMode | null },
  shot?: { stepCache?: StepCacheMode | null } | null
): StepCacheMode {
  if (shot && shot.stepCache != null) return shot.stepCache;
  if (project.stepCache != null) return project.stepCache;
  return "off";
}

export function shippedGraphAppliesForecast(id: ComfyWorkflowId): boolean {
  return APPLIES_FORECAST.has(id);
}

/**
 * Shipped graphs only. A custom id is not decided here.
 * SVD is included: ForecastCache wraps any MODEL.
 */
export function shouldApplyForecast(workflowId: string): boolean {
  return isComfyWorkflowId(workflowId) && shippedGraphAppliesForecast(workflowId);
}

/**
 * Reads stepCache when the key is present.
 * Null clears the value. A missing key is left off the result.
 */
export function readStepCacheField(
  body: Record<string, unknown>,
  where = "stepCache"
): { ok: true; stepCache?: StepCacheMode | null } | { ok: false; error: string } {
  if (!Object.prototype.hasOwnProperty.call(body, "stepCache")) return { ok: true };
  const parsed = parseStepCacheValue(body.stepCache, where);
  if (!parsed.ok) return parsed;
  return { ok: true, stepCache: parsed.value };
}

export function parseStepCacheValue(
  value: unknown,
  where = "stepCache"
): { ok: true; value: StepCacheMode | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  if (isStepCacheMode(value)) return { ok: true, value };
  return { ok: false, error: `${where} must be "off", "forecast", or null.` };
}

/** Form text. Empty means inherit or leave unset. */
export function parseStepCacheForm(value: unknown): StepCacheMode | null {
  if (value === "forecast" || value === "off") return value;
  return null;
}

export function hostForecastSentence(provider: "mock" | "fal" | "replicate"): string {
  if (provider === "mock") {
    return "Step cache (ForecastCache) is stored. Mock does not use it. The clip is still camera motion on the still.";
  }
  const name = provider === "fal" ? "fal" : "Replicate";
  return `Step cache (ForecastCache) is stored. The ${name} request has no step-cache field, so it is not sent.`;
}

export function graphHasStepCache(workflow: Record<string, ForecastGraphNode>): boolean {
  return Object.values(workflow).some((node) => {
    const classType = node?.class_type;
    return typeof classType === "string" && CACHE_NODE_CLASSES.has(classType);
  });
}

/**
 * Inserts one ForecastCache node after each named MODEL output,
 * following a LoraLoaderModelOnly chain and any BlockSparseAttention node
 * so the cache sits after those LoRAs and after Spark.
 * Off is not handled here. The caller skips the call when the setting is off,
 * which leaves the graph object untouched.
 */
/** Off returns the same object. Forecast inserts the node or returns the same object with a skip note. */
export function applyStepCacheMode<T extends Record<string, ForecastGraphNode>>(
  workflow: T,
  mode: StepCacheMode,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): ForecastApplyResult<T> {
  if (mode !== "forecast") return { workflow, applied: false, notes: [] };
  return applyForecastCache(workflow, where);
}

export function applyForecastCache<T extends Record<string, ForecastGraphNode>>(
  workflow: T,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): ForecastApplyResult<T> {
  if (graphHasStepCache(workflow)) {
    return { workflow, applied: false, notes: [FORECAST_ALREADY_PRESENT] };
  }
  if (where.kind === "shipped") {
    if (!isComfyWorkflowId(where.workflowId) || !shippedGraphAppliesForecast(where.workflowId)) {
      return { workflow, applied: false, notes: [FORECAST_NO_OUTPUT] };
    }
  }

  const anchors = resolveAnchors(workflow, where);
  if (anchors.length === 0) {
    const note = where.kind === "custom" ? FORECAST_CUSTOM_UNMAPPED : FORECAST_NO_OUTPUT;
    return { workflow, applied: false, notes: [note] };
  }

  const planned = anchors
    .map((anchor) => {
      const tail = chainTail(workflow, anchor);
      return { anchor, tail, consumers: outputConsumers(workflow, tail.node, tail.output) };
    })
    .filter((item) => item.consumers.length > 0);
  if (planned.length === 0) {
    return { workflow, applied: false, notes: [FORECAST_NO_OUTPUT] };
  }

  const next = structuredClone(workflow) as T;
  for (const item of planned) {
    const id = freshId(next, `forecast_${item.anchor.node}`);
    (next as Record<string, ForecastGraphNode>)[id] = {
      class_type: FORECAST_NODE_CLASS,
      inputs: {
        model: [item.tail.node, item.tail.output],
        reuse_threshold: 0.2,
        start_percent: 0.15,
        end_percent: 0.9,
        max_skip: 2,
      },
      _meta: { title: "Forecast Cache" },
    };
    for (const consumer of item.consumers) {
      const node = next[consumer.nodeId];
      if (!node?.inputs) continue;
      node.inputs[consumer.input] = [id, 0];
    }
  }
  return { workflow: next, applied: true, notes: [] };
}

function resolveAnchors(
  workflow: Record<string, ForecastGraphNode>,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): ForecastAnchor[] {
  if (where.kind === "custom") {
    return where.anchors
      .filter((anchor) => Object.prototype.hasOwnProperty.call(workflow, anchor.node))
      .map((anchor) => ({ node: anchor.node, output: anchor.output ?? 0 }));
  }
  return Object.keys(workflow)
    .filter((id) => {
      const classType = workflow[id]?.class_type;
      return typeof classType === "string" && MODEL_LOADERS.has(classType);
    })
    .map((node) => ({ node, output: 0 }));
}

function chainTail(
  workflow: Record<string, ForecastGraphNode>,
  start: ForecastAnchor
): ForecastAnchor {
  let current = start;
  const seen = new Set<string>();
  while (!seen.has(current.node)) {
    seen.add(current.node);
    const consumers = outputConsumers(workflow, current.node, current.output);
    if (consumers.length !== 1) break;
    const only = consumers[0];
    const node = workflow[only.nodeId];
    const classType = node?.class_type;
    if (typeof classType !== "string" || !CHAIN_NODES.has(classType) || only.input !== "model") break;
    current = { node: only.nodeId, output: 0 };
  }
  return current;
}

function isOutputLink(value: unknown, nodeId: string, output: number): boolean {
  return Array.isArray(value) && value.length >= 2 && value[0] === nodeId && value[1] === output;
}

function outputConsumers(
  workflow: Record<string, ForecastGraphNode>,
  nodeId: string,
  output: number
): { nodeId: string; input: string }[] {
  const found: { nodeId: string; input: string }[] = [];
  for (const [id, node] of Object.entries(workflow)) {
    if (!node.inputs) continue;
    for (const [input, value] of Object.entries(node.inputs)) {
      if (isOutputLink(value, nodeId, output)) found.push({ nodeId: id, input });
    }
  }
  return found;
}

function freshId(workflow: Record<string, ForecastGraphNode>, base: string): string {
  if (!Object.prototype.hasOwnProperty.call(workflow, base)) return base;
  let suffix = 2;
  while (Object.prototype.hasOwnProperty.call(workflow, `${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}
