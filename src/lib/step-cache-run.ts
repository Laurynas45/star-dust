/**
 * Loads the graph a shot will run and says whether ForecastCache is inserted.
 * Mock, fal, and Replicate record the setting and do not sample with it.
 */

import { loadCustomGraphById } from "./custom-workflow-files";
import { loadShippedWorkflow } from "./comfy-readiness-run";
import { ComfyWorkflowCheck, checkForecastCache } from "./comfy-readiness";
import {
  ForecastApplyResult,
  ForecastGraphNode,
  applyForecastCache,
  graphHasStepCache,
  hostForecastSentence,
  shouldApplyForecast,
  FORECAST_UNREAD,
} from "./step-cache";
import { ComfyGraphId, ProviderId, StepCacheMode, isComfyWorkflowId, isCustomGraphId } from "./types";

export function planForecast(
  provider: ProviderId,
  workflowId: ComfyGraphId | null,
  mode: StepCacheMode
): ForecastApplyResult<Record<string, ForecastGraphNode>> {
  const empty = { workflow: {}, applied: false, notes: [] as string[] };
  if (mode !== "forecast") return empty;
  if (provider !== "comfyui" || !workflowId) {
    if (provider === "mock" || provider === "fal" || provider === "replicate") {
      return { ...empty, notes: [hostForecastSentence(provider)] };
    }
    return empty;
  }
  if (isCustomGraphId(workflowId)) {
    const loaded = loadCustomGraphById(workflowId);
    if (!loaded.ok) return { ...empty, notes: [FORECAST_UNREAD] };
    return applyForecastCache(loaded.graph.nodes, { kind: "custom", anchors: loaded.graph.map.model });
  }
  if (!isComfyWorkflowId(workflowId)) return { ...empty, notes: [FORECAST_UNREAD] };
  return applyForecastCache(loadShippedWorkflow(workflowId) as Record<string, ForecastGraphNode>, {
    kind: "shipped",
    workflowId,
  });
}

/**
 * True when ForecastCache on this id would insert a node.
 * A custom graph that already has ForecastCache, EasyCache, or LazyCache, or that names no model, is false.
 * A graph that cannot be read is false. The queue already refuses that graph.
 */
export function workflowWouldApplyForecast(workflowId: string): boolean {
  if (shouldApplyForecast(workflowId)) return true;
  if (!isCustomGraphId(workflowId)) return false;
  const loaded = loadCustomGraphById(workflowId);
  if (!loaded.ok) return false;
  if (loaded.graph.map.model.length === 0) return false;
  return !graphHasStepCache(loaded.graph.nodes);
}

/** Adds the v0.50.0 requirement to graphs that would insert the node. Others stay as they are. */
export function applyForecastCheck(checks: readonly ComfyWorkflowCheck[], objectInfo: unknown): ComfyWorkflowCheck[] {
  const issue = checkForecastCache(objectInfo);
  if (!issue) return [...checks];
  return checks.map((check) => {
    if (!workflowWouldApplyForecast(check.id)) return check;
    return {
      ...check,
      ok: false,
      blocksQueue: true,
      missingNodes: [...check.missingNodes, issue],
    };
  });
}
