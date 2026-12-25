/**
 * Loads the graph a shot will run and says whether a negative prompt is written.
 * Mock, fal, and Replicate record the text and do not sample with it.
 */

import { loadCustomGraphById } from "./custom-workflow-files";
import { loadShippedWorkflow } from "./providers/comfyui";
import {
  NEGATIVE_UNREAD,
  NegativePromptApplyResult,
  NegativePromptNode,
  applyCustomNegativePrompt,
  applyShippedNegativePrompt,
  hostNegativePromptSentence,
} from "./negative-prompt";
import { ComfyGraphId, ProviderId, isComfyWorkflowId, isCustomGraphId } from "./types";

export function planNegativePrompt(
  provider: ProviderId,
  workflowId: ComfyGraphId | null,
  override: string | null
): NegativePromptApplyResult<Record<string, NegativePromptNode>> {
  const empty = { workflow: {}, applied: null, notes: [] as string[] };
  if (override == null) return empty;
  if (provider !== "comfyui" || !workflowId) {
    if (provider === "mock" || provider === "fal" || provider === "replicate") {
      return { ...empty, notes: [hostNegativePromptSentence(provider)] };
    }
    return empty;
  }
  if (isCustomGraphId(workflowId)) {
    const loaded = loadCustomGraphById(workflowId);
    if (!loaded.ok) return { ...empty, notes: [NEGATIVE_UNREAD] };
    return applyCustomNegativePrompt(loaded.graph.nodes, loaded.graph.map, override);
  }
  if (!isComfyWorkflowId(workflowId)) return { ...empty, notes: [NEGATIVE_UNREAD] };
  return applyShippedNegativePrompt(loadShippedWorkflow(workflowId), workflowId, override);
}
