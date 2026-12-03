/**
 * Inserts core LoraLoaderModelOnly nodes into a ComfyUI API graph.
 * An empty list returns the same object, so the queued prompt stays byte-identical.
 * Shipped graphs rewire UNETLoader and CheckpointLoaderSimple MODEL outputs (slot 0).
 * A custom graph passes the model outputs named in its mapping. Those are the only
 * outputs rewired. Steps, CFG, and every other input stay as they are.
 */

import { LoraRef } from "./types";

export type LoraGraphNode = {
  class_type?: string;
  inputs?: Record<string, unknown>;
  _meta?: { title?: string };
};

/** One MODEL output a LoRA chain is inserted after. */
export type ModelLoraAnchor = {
  node: string;
  output: number;
};

const MODEL_LOADERS = new Set(["UNETLoader", "CheckpointLoaderSimple"]);

function isOutputLink(value: unknown, nodeId: string, output: number): boolean {
  return Array.isArray(value) && value.length >= 2 && value[0] === nodeId && value[1] === output;
}

function outputConsumers(
  workflow: Record<string, LoraGraphNode>,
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

function freshId(workflow: Record<string, LoraGraphNode>, base: string): string {
  if (!Object.prototype.hasOwnProperty.call(workflow, base)) return base;
  let suffix = 2;
  while (Object.prototype.hasOwnProperty.call(workflow, `${base}_${suffix}`)) suffix += 1;
  return `${base}_${suffix}`;
}

function shippedAnchors(workflow: Record<string, LoraGraphNode>): ModelLoraAnchor[] {
  return Object.keys(workflow)
    .filter((id) => {
      const classType = workflow[id]?.class_type;
      return typeof classType === "string" && MODEL_LOADERS.has(classType);
    })
    .map((node) => ({ node, output: 0 }));
}

/**
 * Chains one LoraLoaderModelOnly per entry between each named MODEL output and
 * the nodes that read it. The same list is applied to every anchor. Wan 14B has
 * two loaders, so each gets the same list. No matching output, or an empty list,
 * leaves the graph untouched. An empty anchor list does not fall back to the
 * shipped loaders.
 */
export function injectModelLoras<T extends Record<string, LoraGraphNode>>(
  workflow: T,
  loras: readonly LoraRef[],
  anchors?: readonly ModelLoraAnchor[]
): T {
  if (loras.length === 0) return workflow;
  const targets = anchors ?? shippedAnchors(workflow);
  const planned = targets
    .map((target) => ({ target, consumers: outputConsumers(workflow, target.node, target.output) }))
    .filter((item) => item.consumers.length > 0);
  if (planned.length === 0) return workflow;

  const next = structuredClone(workflow) as T;
  for (const item of planned) {
    let source: [string, number] = [item.target.node, item.target.output];
    loras.forEach((lora, index) => {
      const id = freshId(next, `lora_${item.target.node}_${index + 1}`);
      (next as Record<string, LoraGraphNode>)[id] = {
        class_type: "LoraLoaderModelOnly",
        inputs: {
          model: [source[0], source[1]],
          lora_name: lora.name,
          strength_model: lora.strength,
        },
        _meta: { title: `LoRA ${index + 1}` },
      };
      source = [id, 0];
    });
    for (const consumer of item.consumers) {
      const node = next[consumer.nodeId];
      if (!node?.inputs) continue;
      node.inputs[consumer.input] = [source[0], source[1]];
    }
  }
  return next;
}
