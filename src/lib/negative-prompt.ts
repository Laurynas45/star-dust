/**
 * Optional ComfyUI negative-prompt overrides on a project and a shot.
 * Null means unset. A shot value replaces the project value.
 * Unset keeps the graph's built-in negative prompt.
 * Blank and whitespace-only text are unset, not a clear.
 * Pure: no disk, no network, no credits.
 */

import { ComfyWorkflowId, isComfyWorkflowId } from "./types";

export const NEGATIVE_PROMPT_MAX = 8000;

export type NegativePromptNode = {
  class_type?: string;
  inputs?: Record<string, unknown>;
  _meta?: { title?: string };
};

export type NegativePromptTarget = {
  node: string;
  input: string;
};

export type NegativePromptApplyResult<T> = {
  /** Same object when nothing was written. */
  workflow: T;
  /** Text written onto the graph. Null when nothing was written. */
  applied: string | null;
  /** Set when a requested override was not written. */
  notes: string[];
};

/** Shipped graphs whose negative CLIPTextEncode text Star Dust can replace. */
const SHIPPED_NEGATIVE: Partial<Record<ComfyWorkflowId, NegativePromptTarget>> = {
  wan: { node: "6", input: "text" },
  "wan-flf": { node: "8", input: "text" },
  ltx: { node: "5", input: "text" },
  ltx25: { node: "6", input: "text" },
};

export const NEGATIVE_UNREAD =
  "Negative prompt was not applied. This graph could not be read, so the sample is unchanged.";

export const NEGATIVE_CUSTOM_UNMAPPED =
  "Negative prompt was not applied. This custom graph's mapping does not name a negativePrompt input.";

/** Shot value replaces the project value. Null on the shot keeps the project value. */
export function effectiveNegativePrompt(
  project: { negativePrompt?: string | null },
  shot?: { negativePrompt?: string | null } | null
): string | null {
  if (shot != null && shot.negativePrompt != null) return shot.negativePrompt;
  return project.negativePrompt ?? null;
}

/** Fields for a manifest. Omitted when unset. */
export function manifestNegativePrompt(value: string | null): { negativePrompt?: string } {
  if (value == null) return {};
  return { negativePrompt: value };
}

/** Token for a content key. Empty when nothing was written, so older keys stay put. */
export function negativePromptKeyToken(applied: string | null): string {
  if (applied == null) return "";
  return `negative=${applied}`;
}

export function shippedNegativeTarget(id: ComfyWorkflowId): NegativePromptTarget | null {
  return SHIPPED_NEGATIVE[id] ?? null;
}

export function shippedGraphAppliesNegative(id: ComfyWorkflowId): boolean {
  return shippedNegativeTarget(id) != null;
}

/**
 * Reads negativePrompt when the key is present.
 * Null, blank, and whitespace-only clear the value back to unset.
 * A missing key is left off the result.
 */
export function readNegativePromptField(
  body: Record<string, unknown>,
  where = "negativePrompt"
): { ok: true; negativePrompt?: string | null } | { ok: false; error: string } {
  if (!Object.prototype.hasOwnProperty.call(body, "negativePrompt")) return { ok: true };
  const parsed = parseNegativePromptValue(body.negativePrompt, where);
  if (!parsed.ok) return parsed;
  return { ok: true, negativePrompt: parsed.value };
}

export function parseNegativePromptValue(
  value: unknown,
  where = "negativePrompt"
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, error: `${where} must be a string or null.` };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > NEGATIVE_PROMPT_MAX) {
    return { ok: false, error: `${where} is longer than ${NEGATIVE_PROMPT_MAX} characters.` };
  }
  return { ok: true, value: trimmed };
}

/** Form text. Empty means inherit or leave unset. */
export function parseNegativePromptForm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parsed = parseNegativePromptValue(value);
  return parsed.ok ? parsed.value : null;
}

export function hostNegativePromptSentence(provider: "mock" | "fal" | "replicate"): string {
  if (provider === "mock") {
    return "Negative prompt is stored. Mock does not use it. The clip is still camera motion on the still.";
  }
  const name = provider === "fal" ? "fal" : "Replicate";
  return `Negative prompt is stored. The ${name} request has no negative-prompt field, so it is not sent.`;
}

export function unsupportedShippedSentence(workflowId: string): string {
  if (workflowId === "svd") {
    return "Negative prompt was not applied. SVD has no negative prompt text input.";
  }
  if (workflowId === "minimax-h3") {
    return "Negative prompt was not applied. MiniMax H3 has no negative prompt text input.";
  }
  return "Negative prompt was not applied. This graph has no negative prompt text input Star Dust can set.";
}

/**
 * Writes the override onto a shipped graph's negative CLIPTextEncode.
 * Null returns the same object. SVD and MiniMax H3 are left alone.
 */
export function applyShippedNegativePrompt<T extends Record<string, NegativePromptNode>>(
  workflow: T,
  workflowId: string,
  override: string | null
): NegativePromptApplyResult<T> {
  if (override == null) return { workflow, applied: null, notes: [] };
  if (!isComfyWorkflowId(workflowId) || !shippedGraphAppliesNegative(workflowId)) {
    return { workflow, applied: null, notes: [unsupportedShippedSentence(workflowId)] };
  }
  const target = shippedNegativeTarget(workflowId);
  if (!target) {
    return { workflow, applied: null, notes: [unsupportedShippedSentence(workflowId)] };
  }
  const next = structuredClone(workflow);
  if (!writeNegative(next, target, override)) {
    return {
      workflow,
      applied: null,
      notes: [
        `Negative prompt was not applied. Node ${target.node} input ${target.input} is not a value this graph can take.`,
      ],
    };
  }
  return { workflow: next, applied: override, notes: [] };
}

/**
 * Writes the override only where the mapping names a target.
 * An unmapped value is left off the graph and named in notes.
 */
export function applyCustomNegativePrompt<T extends Record<string, NegativePromptNode>>(
  workflow: T,
  map: { negativePrompt: NegativePromptTarget | null },
  override: string | null
): NegativePromptApplyResult<T> {
  if (override == null) return { workflow, applied: null, notes: [] };
  if (!map.negativePrompt) {
    return { workflow, applied: null, notes: [NEGATIVE_CUSTOM_UNMAPPED] };
  }
  const next = structuredClone(workflow);
  if (!writeNegative(next, map.negativePrompt, override)) {
    return {
      workflow,
      applied: null,
      notes: [
        `Negative prompt was not applied. The mapped negativePrompt input ${map.negativePrompt.node}.${map.negativePrompt.input} is not a value this graph can take.`,
      ],
    };
  }
  return { workflow: next, applied: override, notes: [] };
}

function writeNegative(
  workflow: Record<string, NegativePromptNode>,
  target: NegativePromptTarget,
  value: string
): boolean {
  const node = workflow[target.node];
  if (!node?.inputs || !Object.prototype.hasOwnProperty.call(node.inputs, target.input)) return false;
  if (Array.isArray(node.inputs[target.input])) return false;
  node.inputs[target.input] = value;
  return true;
}
