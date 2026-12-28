/**
 * Headless ComfyUI readiness check.
 * npm run comfy:check -- --url http://127.0.0.1:8188 [--workflow wan22-14b-flf2v] [--lora file.safetensors] [--sparse spark] [--step-cache forecast]
 * Prints a pass/fail table. Exits non-zero when a checked graph would not run.
 * A Wan VAE pairing note is printed and does not change the exit code.
 * A required input the graph omits is printed. When Star Dust can send a value for it, the exit code does not change.
 * COMFYUI_AUTH_HEADER is sent when set and is never printed.
 */

import { COMFY_CHECK_WORKFLOW_FLAGS, formatComfyCheckTable, workflowIdFromFlag } from "../src/lib/comfy-readiness";
import { MAX_LORAS, parseLoraList } from "../src/lib/loras";
import { COMFY_WORKFLOW_ORDER } from "../src/lib/provider-info";
import { checkComfyServer } from "../src/lib/providers/comfyui";
import { ComfyGraphId, LoraRef } from "../src/lib/types";
import {
  UPSCALE_GRAPH_FILE,
  UPSCALE_GRAPH_TITLE,
  checkUpscaleReadiness,
  parseUpscaleMethod,
  parseUpscaleRadius,
} from "../src/lib/upscale-graph";
import type { RavuRadius, UpscaleMethod } from "../src/lib/types";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const USAGE =
  "Usage: npm run comfy:check -- --url http://127.0.0.1:8188 [--workflow wan22-14b-flf2v|upscale] [--lora file.safetensors] [--sparse spark] [--step-cache off|forecast] [--upscale-model file.safetensors] [--upscale-method model|ravu] [--ravu-radius 2|3|4] [--deflicker-off]";

function parseArgs(argv: string[]): {
  url: string;
  workflows: ComfyGraphId[];
  loras: LoraRef[];
  spark: boolean;
  forecast: boolean;
  upscale: boolean;
  upscaleModel: string | null;
  upscaleMethod: UpscaleMethod;
  ravuRadius: RavuRadius;
  deflicker: boolean;
} {
  let url = "";
  let workflow: ComfyGraphId | null = null;
  let upscale = false;
  let upscaleModel: string | null = null;
  let upscaleMethod: UpscaleMethod = "model";
  let ravuRadius: RavuRadius = 3;
  let deflicker = true;
  const loraNames: string[] = [];
  let spark = false;
  let forecast = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--url") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail(USAGE);
      url = value;
      index += 1;
      continue;
    }
    if (arg === "--workflow") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) {
        fail(`--workflow needs one of: ${COMFY_CHECK_WORKFLOW_FLAGS.join(", ")}, upscale, or custom:<slug>`);
      }
      if (value === "upscale") {
        upscale = true;
        index += 1;
        continue;
      }
      const id = workflowIdFromFlag(value);
      if (!id) {
        fail(`Unknown workflow ${value}. Use one of: ${COMFY_CHECK_WORKFLOW_FLAGS.join(", ")}, upscale, or custom:<slug>`);
      }
      workflow = id;
      index += 1;
      continue;
    }
    if (arg === "--upscale-model") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail("--upscale-model needs the file name ComfyUI lists.");
      upscaleModel = value;
      index += 1;
      continue;
    }
    if (arg === "--upscale-method") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail("--upscale-method needs model or ravu.");
      const parsed = parseUpscaleMethod(value);
      if (!parsed.ok) fail("--upscale-method needs model or ravu.");
      upscaleMethod = parsed.method;
      index += 1;
      continue;
    }
    if (arg === "--ravu-radius") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail("--ravu-radius needs 2, 3, or 4.");
      const parsed = parseUpscaleRadius(value);
      if (!parsed.ok) fail("--ravu-radius needs 2, 3, or 4.");
      ravuRadius = parsed.radius;
      index += 1;
      continue;
    }
    if (arg === "--deflicker-off") {
      deflicker = false;
      continue;
    }
    if (arg === "--sparse") {
      const value = argv[index + 1];
      if (value !== "spark") fail("--sparse needs spark. Off is the default and does not check the node.");
      spark = true;
      index += 1;
      continue;
    }
    if (arg === "--step-cache") {
      const value = argv[index + 1];
      if (value !== "off" && value !== "forecast") {
        fail("--step-cache needs off or forecast. Off is the default and does not check the node.");
      }
      forecast = value === "forecast";
      index += 1;
      continue;
    }
    if (arg === "--lora") {
      const value = argv[index + 1];
      if (!value || value.startsWith("--")) fail("--lora needs the file name ComfyUI lists.");
      loraNames.push(value);
      index += 1;
      continue;
    }
    fail(`Unknown argument ${arg}. ${USAGE}`);
  }
  if (!url) fail(USAGE);
  if (loraNames.length > MAX_LORAS) fail(`--lora was given ${loraNames.length} times. The limit is ${MAX_LORAS}.`);
  const parsedLoras = parseLoraList(
    loraNames.map((name) => ({ name })),
    "loras"
  );
  if (!parsedLoras.ok) fail(parsedLoras.error);
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    fail(`--url is not a URL: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    fail("--url must be http or https.");
  }
  if (upscale && workflow) fail("--workflow upscale checks the upscale graph. Do not combine it with another workflow.");
  if (!upscale && upscaleModel) fail("--upscale-model is only used with --workflow upscale.");
  if (!upscale && upscaleMethod !== "model") fail("--upscale-method is only used with --workflow upscale.");
  if (!upscale && ravuRadius !== 3) fail("--ravu-radius is only used with --workflow upscale.");
  if (!upscale && !deflicker) fail("--deflicker-off is only used with --workflow upscale.");
  return {
    url,
    workflows: workflow ? [workflow] : [...COMFY_WORKFLOW_ORDER],
    loras: parsedLoras.loras,
    spark,
    forecast,
    upscale,
    upscaleModel,
    upscaleMethod,
    ravuRadius,
    deflicker,
  };
}

function formatUpscaleTable(
  url: string,
  readiness: ReturnType<typeof checkUpscaleReadiness>
): string {
  const nodes = readiness.missingNodes.length > 0 ? "MISSING" : "pass";
  const models = readiness.missingModels.length > 0 ? "MISSING" : "pass";
  const inputs = readiness.inputBlocks.length > 0 ? "MISSING" : "pass";
  const result = readiness.ok ? "pass" : "fail";
  const lines = [
    "ComfyUI check",
    url,
    "",
    `${UPSCALE_GRAPH_TITLE} (${UPSCALE_GRAPH_FILE})`,
    `Nodes ${nodes}  Models ${models}  Inputs ${inputs}  Result ${result}`,
    "",
  ];
  for (const issue of [...readiness.missingNodes, ...readiness.missingModels, ...readiness.inputBlocks]) {
    lines.push(`- ${issue.nextStep}`);
  }
  for (const note of readiness.inputNotes) lines.push(`- ${note.nextStep}`);
  if (readiness.inputNotes.length > 0) {
    lines.push("A required input Star Dust can fill does not block the queue.");
  }
  lines.push("");
  lines.push(readiness.blocksQueue ? "Result: fail" : "Result: pass");
  return lines.join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.upscale) {
    const report = await checkComfyServer([], { base: args.url, source: "cli" });
    if (!report.reachable || report.objectInfo === undefined) {
      console.log(formatComfyCheckTable(report));
      process.exit(1);
    }
    const readiness = checkUpscaleReadiness(report.objectInfo, {
      modelName: args.upscaleMethod === "ravu" ? null : args.upscaleModel,
      deflicker: args.deflicker,
      method: args.upscaleMethod,
      radius: args.ravuRadius,
    });
    console.log(formatUpscaleTable(report.url, readiness));
    if (readiness.blocksQueue) process.exit(1);
    return;
  }
  const report = await checkComfyServer(
    args.workflows,
    { base: args.url, source: "cli" },
    args.loras,
    args.spark,
    args.forecast
  );
  console.log(formatComfyCheckTable(report));
  if (report.blocksQueue) process.exit(1);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(message);
  process.exit(1);
});
