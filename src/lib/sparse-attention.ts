/**
 * Opt-in Sparse attention (Spark) on a project and a shot.
 * Off leaves the queued graph as it is.
 * Spark inserts core BlockSparseAttention (method spark-attn) after the
 * diffusion model, and after any LoRA chain.
 * Pure: no disk, no network, no credits.
 *
 * Node inputs are the ComfyUI v0.48.0 Model Sparse Attention schema
 * (comfy_extras/nodes_sparse_attention.py). The input is named selection.
 * Its display name is method. spark-attn keep_percent defaults to 20.
 * start/end percent, dense_blocks, min_tokens, extra_tokens, sink_conditioning,
 * and verbose stay at the node's own defaults. sink_conditioning is
 * MiniMax-H3 only in the node, and exact_kv_and_rows is that default.
 */

import { ComfyWorkflowId, SparseAttentionMode, isComfyWorkflowId } from "./types";

export const SPARK_METHOD = "spark-attn";
export const SPARSE_NODE_CLASS = "BlockSparseAttention";

/** Shipped graphs whose diffusion model uses attention head size 128. SVD does not. */
const APPLIES_SPARK = new Set<ComfyWorkflowId>(["wan", "wan-flf", "ltx", "ltx25", "minimax-h3"]);

export const SPARK_VERSION_SENTENCE =
  "Sparse attention (Spark) needs ComfyUI v0.48.0 or newer and the comfy-kitchen kernels that version ships.";

export const SPARK_ALREADY_PRESENT =
  "Sparse attention (Spark) was not applied. This graph already has a BlockSparseAttention node.";

export const SPARK_SVD_SKIPPED =
  "Sparse attention (Spark) was not applied. The SVD graph is a UNet with attention head size 64. Spark attention runs on head size 128, so the graph is left as it is.";

export const SPARK_CUSTOM_UNMAPPED =
  "Sparse attention (Spark) was not applied. This custom graph's mapping does not name a diffusion model.";

export const SPARK_UNREAD =
  "Sparse attention (Spark) was not applied. This graph could not be read, so the sample is unchanged.";

export const SPARK_NO_OUTPUT =
  "Sparse attention (Spark) was not applied. This graph has no diffusion model output that another node reads.";

export type SparseGraphNode = {
  class_type?: string;
  inputs?: Record<string, unknown>;
  _meta?: { title?: string };
};

/** One MODEL output Spark is inserted after. output defaults to 0. */
export type SparseAnchor = {
  node: string;
  output: number;
};

export type SparseApplyResult<T> = {
  /** Same object when nothing was inserted. */
  workflow: T;
  applied: boolean;
  notes: string[];
};

const MODEL_LOADERS = new Set(["UNETLoader", "CheckpointLoaderSimple"]);

export function isSparseAttentionMode(value: unknown): value is SparseAttentionMode {
  return value === "off" || value === "spark";
}

/** Shot value replaces the project value. Null on the shot keeps the project value. Null there is off. */
export function effectiveSparseAttention(
  project: { sparseAttention?: SparseAttentionMode | null },
  shot?: { sparseAttention?: SparseAttentionMode | null } | null
): SparseAttentionMode {
  if (shot && shot.sparseAttention != null) return shot.sparseAttention;
  if (project.sparseAttention != null) return project.sparseAttention;
  return "off";
}

export function shippedGraphAppliesSpark(id: ComfyWorkflowId): boolean {
  return APPLIES_SPARK.has(id);
}

/**
 * Shipped graphs only. A custom id is not decided here.
 * SVD uses a UNet whose head size the spark kernel does not run.
 */
export function shouldApplySpark(workflowId: string): boolean {
  return isComfyWorkflowId(workflowId) && shippedGraphAppliesSpark(workflowId);
}

/**
 * Reads sparseAttention when the key is present.
 * Null clears the value. A missing key is left off the result.
 */
export function readSparseField(
  body: Record<string, unknown>,
  where = "sparseAttention"
): { ok: true; sparseAttention?: SparseAttentionMode | null } | { ok: false; error: string } {
  if (!Object.prototype.hasOwnProperty.call(body, "sparseAttention")) return { ok: true };
  const parsed = parseSparseValue(body.sparseAttention, where);
  if (!parsed.ok) return parsed;
  return { ok: true, sparseAttention: parsed.value };
}

export function parseSparseValue(
  value: unknown,
  where = "sparseAttention"
): { ok: true; value: SparseAttentionMode | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  if (isSparseAttentionMode(value)) return { ok: true, value };
  return { ok: false, error: `${where} must be "off", "spark", or null.` };
}

/** Form text. Empty means inherit or leave unset. */
export function parseSparseForm(value: unknown): SparseAttentionMode | null {
  if (value === "spark" || value === "off") return value;
  return null;
}

export function hostSparkSentence(provider: "mock" | "fal" | "replicate"): string {
  if (provider === "mock") {
    return "Sparse attention (Spark) is stored. Mock does not use it. The clip is still camera motion on the still.";
  }
  const name = provider === "fal" ? "fal" : "Replicate";
  return `Sparse attention (Spark) is stored. The ${name} request has no sparse-attention field, so it is not sent.`;
}

export function graphHasBlockSparseAttention(workflow: Record<string, SparseGraphNode>): boolean {
  return Object.values(workflow).some((node) => node?.class_type === SPARSE_NODE_CLASS);
}

/**
 * Inserts one BlockSparseAttention node after each named MODEL output,
 * following a LoraLoaderModelOnly chain so the node sits after those LoRAs.
 * Off is not handled here. The caller skips the call when the setting is off,
 * which leaves the graph object untouched.
 */
/** Off returns the same object. Spark inserts the node or returns the same object with a skip note. */
export function applySparseMode<T extends Record<string, SparseGraphNode>>(
  workflow: T,
  mode: SparseAttentionMode,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): SparseApplyResult<T> {
  if (mode !== "spark") return { workflow, applied: false, notes: [] };
  return applySparkAttention(workflow, where);
}

export function applySparkAttention<T extends Record<string, SparseGraphNode>>(
  workflow: T,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): SparseApplyResult<T> {
  if (graphHasBlockSparseAttention(workflow)) {
    return { workflow, applied: false, notes: [SPARK_ALREADY_PRESENT] };
  }
  if (where.kind === "shipped") {
    if (!isComfyWorkflowId(where.workflowId) || !shippedGraphAppliesSpark(where.workflowId)) {
      const note = where.workflowId === "svd" ? SPARK_SVD_SKIPPED : SPARK_NO_OUTPUT;
      return { workflow, applied: false, notes: [note] };
    }
  }

  const anchors = resolveAnchors(workflow, where);
  if (anchors.length === 0) {
    const note = where.kind === "custom" ? SPARK_CUSTOM_UNMAPPED : SPARK_NO_OUTPUT;
    return { workflow, applied: false, notes: [note] };
  }

  const planned = anchors
    .map((anchor) => {
      const tail = chainTail(workflow, anchor);
      return { anchor, tail, consumers: outputConsumers(workflow, tail.node, tail.output) };
    })
    .filter((item) => item.consumers.length > 0);
  if (planned.length === 0) {
    return { workflow, applied: false, notes: [SPARK_NO_OUTPUT] };
  }

  const next = structuredClone(workflow) as T;
  for (const item of planned) {
    const id = freshId(next, `sparse_${item.anchor.node}`);
    (next as Record<string, SparseGraphNode>)[id] = {
      class_type: SPARSE_NODE_CLASS,
      inputs: {
        model: [item.tail.node, item.tail.output],
        selection: SPARK_METHOD,
        "selection.keep_percent": 20,
        start_percent: 0,
        end_percent: 1,
        dense_blocks: "",
        min_tokens: 12288,
        extra_tokens: 256,
        sink_conditioning: "exact_kv_and_rows",
        verbose: false,
      },
      _meta: { title: "Model Sparse Attention" },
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
  workflow: Record<string, SparseGraphNode>,
  where:
    | { kind: "shipped"; workflowId: string }
    | { kind: "custom"; anchors: readonly { node: string; output?: number }[] }
): SparseAnchor[] {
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
  workflow: Record<string, SparseGraphNode>,
  start: SparseAnchor
): SparseAnchor {
  let current = start;
  const seen = new Set<string>();
  while (!seen.has(current.node)) {
    seen.add(current.node);
    const consumers = outputConsumers(workflow, current.node, current.output);
    if (consumers.length !== 1) break;
    const only = consumers[0];
    const node = workflow[only.nodeId];
    if (node?.class_type !== "LoraLoaderModelOnly" || only.input !== "model") break;
    current = { node: only.nodeId, output: 0 };
  }
  return current;
}

function isOutputLink(value: unknown, nodeId: string, output: number): boolean {
  return Array.isArray(value) && value.length >= 2 && value[0] === nodeId && value[1] === output;
}

function outputConsumers(
  workflow: Record<string, SparseGraphNode>,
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

function freshId(workflow: Record<string, SparseGraphNode>, base: string): string {
  if (!Object.prototype.hasOwnProperty.call(workflow, base)) return base;
  let suffix = 2;
  while (Object.prototype.hasOwnProperty.call(workflow, `${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}
