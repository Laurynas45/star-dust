/**
 * Loads the graph a shot will run and says whether Spark is inserted.
 * Mock, fal, and Replicate record the setting and do not sample with it.
 */

import { loadCustomGraphById } from "./custom-workflow-files";
import { loadShippedWorkflow } from "./comfy-readiness-run";
import { ComfyWorkflowCheck, checkSparkAttention } from "./comfy-readiness";
import {
  SparseApplyResult,
  SparseGraphNode,
  applySparkAttention,
  graphHasBlockSparseAttention,
  hostSparkSentence,
  shouldApplySpark,
  SPARK_UNREAD,
} from "./sparse-attention";
import { ComfyGraphId, ProviderId, SparseAttentionMode, isComfyWorkflowId, isCustomGraphId } from "./types";

export function planSpark(
  provider: ProviderId,
  workflowId: ComfyGraphId | null,
  mode: SparseAttentionMode
): SparseApplyResult<Record<string, SparseGraphNode>> {
  const empty = { workflow: {}, applied: false, notes: [] as string[] };
  if (mode !== "spark") return empty;
  if (provider !== "comfyui" || !workflowId) {
    if (provider === "mock" || provider === "fal" || provider === "replicate") {
      return { ...empty, notes: [hostSparkSentence(provider)] };
    }
    return empty;
  }
  if (isCustomGraphId(workflowId)) {
    const loaded = loadCustomGraphById(workflowId);
    if (!loaded.ok) return { ...empty, notes: [SPARK_UNREAD] };
    return applySparkAttention(loaded.graph.nodes, { kind: "custom", anchors: loaded.graph.map.model });
  }
  if (!isComfyWorkflowId(workflowId)) return { ...empty, notes: [SPARK_UNREAD] };
  return applySparkAttention(loadShippedWorkflow(workflowId) as Record<string, SparseGraphNode>, {
    kind: "shipped",
    workflowId,
  });
}

/**
 * True when Spark on this id would insert a node.
 * A custom graph that already has BlockSparseAttention, or that names no model, is false.
 * A graph that cannot be read is false. The queue already refuses that graph.
 */
export function workflowWouldApplySpark(workflowId: string): boolean {
  if (shouldApplySpark(workflowId)) return true;
  if (!isCustomGraphId(workflowId)) return false;
  const loaded = loadCustomGraphById(workflowId);
  if (!loaded.ok) return false;
  if (loaded.graph.map.model.length === 0) return false;
  return !graphHasBlockSparseAttention(loaded.graph.nodes);
}

/** Adds the v0.48.0 requirement to graphs that would insert the node. Others stay as they are. */
export function applySparkCheck(checks: readonly ComfyWorkflowCheck[], objectInfo: unknown): ComfyWorkflowCheck[] {
  const issue = checkSparkAttention(objectInfo);
  if (!issue) return [...checks];
  return checks.map((check) => {
    if (!workflowWouldApplySpark(check.id)) return check;
    return {
      ...check,
      ok: false,
      blocksQueue: true,
      missingNodes: [...check.missingNodes, issue],
    };
  });
}
