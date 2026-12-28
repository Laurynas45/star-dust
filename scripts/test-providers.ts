import { spawn, spawnSync } from "child_process";
import crypto from "crypto";
import fs from "fs";
import http from "http";
import type { Socket } from "net";
import os from "os";
import path from "path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-test-"));
process.env.STAR_DUST_DATA = dataDir;
delete process.env.FAL_KEY;
delete process.env.REPLICATE_API_TOKEN;
delete process.env.STAR_DUST_LICENSE_KEY;
delete process.env.STAR_DUST_CREDITS_PER_SECOND;
for (const key of Object.keys(process.env)) {
  if (key.startsWith("STRIPE_") || key.startsWith("PAYPAL_")) delete process.env[key];
}
delete process.env.COMFYUI_BASE_URL;
delete process.env.COMFYUI_AUTH_HEADER;
delete process.env.COMFYUI_AUTH_HEADER_NAME;
// This file is the CI provider suite. Mock clips are inspected and not flagged,
// including a flat-color Ken Burns. GitHub Actions sets CI as well.
if (!process.env.CI) process.env.CI = "true";

function assert(cond: unknown, message: string) {
  if (!cond) throw new Error(message);
}

function solidPng(dir: string, name: string, color: string): Buffer {
  const file = path.join(dir, name);
  const made = spawnSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", `color=c=${color}:s=320x180`, "-frames:v", "1", file],
    { encoding: "utf8" }
  );
  if (made.status !== 0) throw new Error(made.stderr || `could not make ${color} still`);
  return fs.readFileSync(file);
}

function averageRgb(file: string): { r: number; g: number; b: number } {
  const probe = spawnSync(
    "ffmpeg",
    ["-v", "error", "-i", file, "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-frames:v", "1", "-"]
  );
  const bytes = probe.stdout;
  if (probe.status !== 0 || !Buffer.isBuffer(bytes) || bytes.length < 3) {
    throw new Error(probe.stderr?.toString() || "color probe failed");
  }
  return { r: bytes[0], g: bytes[1], b: bytes[2] };
}

function isRed(color: { r: number; g: number; b: number }): boolean {
  return color.r > 180 && color.g < 80 && color.b < 80;
}

function isBlue(color: { r: number; g: number; b: number }): boolean {
  return color.b > 180 && color.r < 80 && color.g < 80;
}

function isGreen(color: { r: number; g: number; b: number }): boolean {
  return color.g > 180 && color.r < 80 && color.b < 80;
}

function mediaDuration(file: string): number {
  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      file,
    ],
    { encoding: "utf8" }
  );
  const value = Number(String(probe.stdout).trim());
  if (probe.status !== 0 || !Number.isFinite(value)) {
    throw new Error(probe.stderr || "duration probe failed");
  }
  return value;
}

let probeSeq = 0;

function runFfmpegSync(args: string[]) {
  const made = spawnSync("ffmpeg", args, { encoding: "utf8" });
  if (made.status !== 0) throw new Error(made.stderr || "ffmpeg failed");
}

function hasAudioStream(file: string): boolean {
  const probe = spawnSync(
    "ffprobe",
    ["-v", "error", "-select_streams", "a", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file],
    { encoding: "utf8" }
  );
  return String(probe.stdout).includes("audio");
}

function videoRate(file: string): number {
  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-show_entries",
      "stream=r_frame_rate",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      file,
    ],
    { encoding: "utf8" }
  );
  const [num, den] = String(probe.stdout).trim().split("/").map(Number);
  if (!Number.isFinite(num) || num <= 0) throw new Error(probe.stderr || "fps probe failed");
  return den ? num / den : num;
}

function integratedLufs(file: string): number {
  const probe = spawnSync(
    "ffmpeg",
    ["-hide_banner", "-i", file, "-af", "loudnorm=print_format=json", "-f", "null", "-"],
    { encoding: "utf8" }
  );
  const text = String(probe.stderr);
  const start = text.lastIndexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error(text.slice(-400) || "loudness probe failed");
  const parsed = JSON.parse(text.slice(start, end + 1)) as { input_i?: string };
  const value = Number(parsed.input_i);
  if (!Number.isFinite(value)) throw new Error(`loudness ${parsed.input_i}`);
  return value;
}

function frameCountOf(file: string): number {
  const probe = spawnSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-select_streams",
      "v:0",
      "-count_frames",
      "-show_entries",
      "stream=nb_read_frames",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      file,
    ],
    { encoding: "utf8" }
  );
  const value = Number(String(probe.stdout).trim());
  if (probe.status !== 0 || !Number.isFinite(value)) {
    throw new Error(probe.stderr || "frame count failed");
  }
  return value;
}

function frameRgbAt(file: string, index: number): { r: number; g: number; b: number } {
  const png = path.join(dataDir, `probe-${process.pid}-${probeSeq++}.png`);
  runFfmpegSync(["-y", "-i", file, "-vf", `select=eq(n\\,${index})`, "-frames:v", "1", png]);
  try {
    return averageRgb(png);
  } finally {
    fs.rmSync(png, { force: true });
  }
}

function concatColors(file: string, parts: { color: string; frames: number }[], fps = 24) {
  const dir = fs.mkdtempSync(path.join(dataDir, "segs-"));
  const list = path.join(dir, "list.txt");
  const lines = parts.map((part, index) => {
    const seg = path.join(dir, `seg-${index}.mp4`);
    runFfmpegSync([
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${part.color}:s=160x90:r=${fps}`,
      "-frames:v",
      String(part.frames),
      "-c:v",
      "libx264",
      "-qp",
      "0",
      "-pix_fmt",
      "yuv420p",
      seg,
    ]);
    return `file '${seg.replace(/'/g, "'\\''")}'`;
  });
  fs.writeFileSync(list, lines.join("\n"));
  runFfmpegSync([
    "-y",
    "-f",
    "concat",
    "-safe",
    "0",
    "-i",
    list,
    "-c:v",
    "libx264",
    "-qp",
    "0",
    "-pix_fmt",
    "yuv420p",
    "-r",
    String(fps),
    file,
  ]);
}

function firstFrameRgb(file: string): { r: number; g: number; b: number } {
  const png = path.join(path.dirname(file), `frame-${process.pid}-${Date.now()}.png`);
  const made = spawnSync("ffmpeg", ["-y", "-i", file, "-frames:v", "1", png], { encoding: "utf8" });
  if (made.status !== 0) throw new Error(made.stderr || "could not read the first frame");
  try {
    return averageRgb(png);
  } finally {
    fs.rmSync(png, { force: true });
  }
}

function tinyMp4(): string {
  const file = path.join(dataDir, "tiny.mp4");
  const probe = spawnSync(
    "ffmpeg",
    ["-y", "-f", "lavfi", "-i", "color=c=black:s=160x90:d=0.2", "-c:v", "libx264", "-pix_fmt", "yuv420p", file],
    { encoding: "utf8" }
  );
  if (probe.status !== 0) throw new Error(probe.stderr || "could not make tiny mp4");
  return file;
}

function listen(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

async function checkPreflight() {
  const preflight = await import("../src/lib/preflight");
  const { buildPreflight, formatPreflight, PREFLIGHT_HONESTY, isWanLike } = preflight;

  assert(/do not block a render/.test(PREFLIGHT_HONESTY), "preflight says it does not block");
  assert(/does not lock a character/i.test(PREFLIGHT_HONESTY), "preflight keeps the character lock out");
  assert(/lip-sync/i.test(PREFLIGHT_HONESTY) && /long film/i.test(PREFLIGHT_HONESTY), "preflight keeps lip-sync and long film out");
  assert(/hints about common failure modes/i.test(PREFLIGHT_HONESTY), "preflight calls the notes hints");
  assert(/do not guarantee/i.test(PREFLIGHT_HONESTY), "preflight does not guarantee a result");
  assert(isWanLike("comfyui", "wan") && isWanLike("comfyui", "wan-flf"), "Wan graphs are Wan-like");
  assert(
    !isWanLike("comfyui", "svd") &&
      !isWanLike("comfyui", "ltx") &&
      !isWanLike("comfyui", "ltx25") &&
      !isWanLike("comfyui", "minimax-h3") &&
      !isWanLike("mock", "wan"),
    "SVD, LTX, LTX-2.5, MiniMax H3, and Mock are not Wan-like"
  );

  type ShotPartial = {
    id?: string;
    position?: number;
    prompt?: string;
    presetId?: string;
    chainFromPrevious?: boolean;
    comfyuiWorkflow?: "svd" | "wan" | "wan-flf" | "ltx" | "ltx25" | "minimax-h3" | null;
    comfyLowMemory?: boolean | null;
    width?: number | null;
    height?: number | null;
  };
  function one(partial: ShotPartial) {
    return {
      id: partial.id ?? "s1",
      position: partial.position ?? 1,
      prompt: partial.prompt ?? "A lantern on the pier.",
      presetId: partial.presetId ?? "slow-zoom-in",
      chainFromPrevious: partial.chainFromPrevious ?? false,
      comfyuiWorkflow: partial.comfyuiWorkflow ?? null,
      comfyLowMemory: partial.comfyLowMemory ?? null,
      width: partial.width === undefined ? 1920 : partial.width,
      height: partial.height === undefined ? 1080 : partial.height,
    };
  }
  function base(partial: {
    styleBase?: string;
    provider?: "mock" | "fal" | "replicate" | "comfyui";
    outputWidth?: number | null;
    outputHeight?: number | null;
    settings?: { comfyuiWorkflow: "svd" | "wan" | "wan-flf" | "ltx" | "ltx25" | "minimax-h3"; comfyLowMemory: boolean };
    project?: { comfyuiWorkflow: "svd" | "wan" | "wan-flf" | "ltx" | "ltx25" | "minimax-h3" | null; comfyLowMemory: boolean | null };
    shots: ReturnType<typeof one>[];
  }) {
    return {
      styleBase: partial.styleBase ?? "",
      provider: partial.provider ?? "mock",
      outputWidth: partial.outputWidth ?? null,
      outputHeight: partial.outputHeight ?? null,
      settings: partial.settings ?? { comfyuiWorkflow: "svd" as const, comfyLowMemory: false },
      project: partial.project ?? { comfyuiWorkflow: null, comfyLowMemory: null },
      shots: partial.shots,
    };
  }

  const quiet = buildPreflight(base({ shots: [one({})] }));
  assert(quiet.notes.length === 0, `a 1920×1080 Mock still should be quiet: ${quiet.notes.map((note) => note.note).join(" | ")}`);
  assert(formatPreflight(quiet).includes("Preflight: no notes."), "an empty report says there are no notes");
  assert(quiet.honesty === PREFLIGHT_HONESTY, "the report carries the honesty line");

  const harborShots = [
    one({
      id: "h1",
      position: 1,
      prompt: "Slow push toward the lanterns as the tide slides under the pier.",
      presetId: "slow-zoom-in",
      width: 960,
      height: 540,
    }),
    one({
      id: "h2",
      position: 2,
      prompt: "The camera drifts right along the water as the sky cools.",
      presetId: "pan-right",
      width: 960,
      height: 540,
    }),
  ];
  const harbor = buildPreflight(base({ shots: harborShots }));
  assert(harbor.notes.length === 2, `Harbor should have two size notes: ${harbor.notes.map((note) => note.code + " " + note.note).join(" | ")}`);
  assert(
    harbor.notes.every((note) => note.code === "still-small" && note.note.includes("960×540") && note.note.includes("1280×720")),
    "Harbor notes name the still and Mock's frame"
  );
  assert(harbor.list.length === 0, "Harbor shots are not chained, so the list has no boundary notes");
  assert(harbor.shots[0].notes.length === 1 && harbor.shots[1].notes.length === 1, "each Harbor shot has its own note");
  assert(
    JSON.stringify(harbor) === JSON.stringify(buildPreflight(base({ shots: harborShots }))),
    "the same inputs produce the same report"
  );
  for (const note of harbor.notes) {
    assert(/hint/i.test(note.reason) && /not a guarantee/i.test(note.reason), `reason stays a hint: ${note.reason}`);
    assert(note.fix.length > 0, "each note suggests a fix");
    assert(!/FAL_KEY|REPLICATE_API_TOKEN|was not started/.test(`${note.note} ${note.reason} ${note.fix}`), "a note does not mention a key or block the job");
  }
  const harborText = formatPreflight(harbor);
  assert(harborText.startsWith("Preflight\n"), "the cli text starts with Preflight");
  assert(harborText.includes("Reason:") && harborText.includes("Fix:") && harborText.includes("960×540"), "the cli text has the reason, the fix, and the size");

  const square = buildPreflight(base({ shots: [one({ width: 1000, height: 1000 })] }));
  assert(square.notes.some((note) => note.code === "still-small"), "a small square still is scaled up");
  assert(square.notes.some((note) => note.code === "aspect" && /cropped/i.test(note.note)), "a square still is cropped to fill 16:9");

  const padded = buildPreflight(
    base({ outputWidth: 1080, outputHeight: 1080, shots: [one({ width: 1920, height: 1080 })] })
  );
  assert(!padded.notes.some((note) => note.code === "still-small"), "a 1920×1080 still is not too small for Mock");
  assert(
    padded.notes.some((note) => note.code === "aspect" && /1080×1080/.test(note.note) && /pads/i.test(note.reason)),
    "a square project output pads the Mock clip"
  );
  assert(!padded.notes.some((note) => /cropped/i.test(note.note)), "a 16:9 still is not cropped by Mock");

  function at(
    provider: "mock" | "fal" | "replicate" | "comfyui",
    workflow: "svd" | "wan" | "wan-flf" | "ltx" | "ltx25" | "minimax-h3",
    width: number,
    height: number
  ) {
    return buildPreflight(
      base({
        provider,
        settings: { comfyuiWorkflow: workflow, comfyLowMemory: false },
        shots: [one({ width, height })],
      })
    );
  }
  assert(!at("mock", "svd", 960, 540).notes.some((note) => note.code === "divisible-16"), "Mock does not warn about multiples of 16");
  assert(!at("comfyui", "svd", 960, 540).notes.some((note) => note.code === "divisible-16"), "SVD does not warn about multiples of 16");
  assert(!at("comfyui", "ltx", 960, 540).notes.some((note) => note.code === "divisible-16"), "LTX does not warn about multiples of 16");
  assert(!at("comfyui", "ltx25", 960, 540).notes.some((note) => note.code === "divisible-16"), "LTX-2.5 does not warn about multiples of 16");
  const ltx25Small = at("comfyui", "ltx25", 320, 180);
  assert(
    ltx25Small.notes.some((note) => note.code === "still-small" && /960×512/.test(note.note)),
    "LTX-2.5 names its fit box"
  );
  const h3Still = at("comfyui", "minimax-h3", 960, 540);
  assert(!h3Still.notes.some((note) => note.code === "divisible-16"), "MiniMax H3 does not warn about multiples of 16");
  assert(
    h3Still.notes.some((note) => note.code === "still-small" && /1344×768/.test(note.note)),
    `960×540 is smaller than the MiniMax H3 box: ${h3Still.notes.map((note) => note.note).join(" | ")}`
  );
  assert(!at("fal", "wan", 960, 540).notes.some((note) => note.code === "divisible-16"), "fal does not warn about multiples of 16");
  const wan = at("comfyui", "wan", 960, 540);
  assert(
    wan.notes.some(
      (note) =>
        note.code === "divisible-16" &&
        /540/.test(note.note) &&
        /multiple of 32/.test(note.reason) &&
        /does not mean the job will fail/.test(note.reason)
    ),
    `Wan names the snap: ${wan.notes.map((note) => note.reason).join(" | ")}`
  );
  assert(!wan.notes.some((note) => note.code === "still-small"), "960×540 is not smaller than the Wan box");
  assert(at("comfyui", "wan-flf", 960, 540).notes.some((note) => note.code === "divisible-16"), "first-last Wan uses the same divisible-by-16 note");
  const fitted = at("comfyui", "wan", 832, 480);
  assert(fitted.notes.length === 0, `832×480 on Wan should be quiet: ${fitted.notes.map((note) => note.note).join(" | ")}`);
  const shotWan = buildPreflight(
    base({
      provider: "comfyui",
      settings: { comfyuiWorkflow: "svd", comfyLowMemory: false },
      shots: [one({ width: 960, height: 540, comfyuiWorkflow: "wan" })],
    })
  );
  assert(shotWan.notes.some((note) => note.code === "divisible-16"), "a shot Wan graph overrides the SVD default");
  const shotSvd = buildPreflight(
    base({
      provider: "comfyui",
      settings: { comfyuiWorkflow: "svd", comfyLowMemory: false },
      project: { comfyuiWorkflow: "wan", comfyLowMemory: null },
      shots: [one({ width: 960, height: 540, comfyuiWorkflow: "svd" })],
    })
  );
  assert(!shotSvd.notes.some((note) => note.code === "divisible-16"), "a shot SVD graph does not get the Wan note");
  const tinyWan = at("comfyui", "wan", 320, 240);
  assert(tinyWan.notes.some((note) => note.code === "still-small" && /832×480/.test(note.note)), "a small still is under the Wan box");
  assert(!tinyWan.notes.some((note) => note.code === "divisible-16"), "320×240 is divisible by 16");

  const falQuiet = buildPreflight(base({ provider: "fal", shots: [one({ width: 960, height: 540 })] }));
  assert(falQuiet.notes.length === 0, "fal with no project size does not invent a frame");
  const falSmall = buildPreflight(
    base({ provider: "fal", outputWidth: 1920, outputHeight: 1080, shots: [one({ width: 960, height: 540 })] })
  );
  assert(falSmall.notes.some((note) => note.code === "still-small" && /1920×1080/.test(note.note)), "fal compares the still with the project output");
  assert(!falSmall.notes.some((note) => note.code === "aspect"), "960×540 and 1920×1080 share an aspect");

  function prompted(prompt: string, styleBase = "") {
    return buildPreflight(base({ styleBase, shots: [one({ prompt, width: 1920, height: 1080 })] })).notes;
  }
  assert(prompted("The camera orbits the lantern.").some((note) => note.code === "orbit" && /orbit/i.test(note.note)), "orbit is a prompt note");
  assert(prompted("A fly-through of the harbor at dusk.").some((note) => note.code === "orbit"), "fly-through is the same kind of note");
  assert(prompted("Slow push toward the lanterns as the tide slides under the pier.").length === 0, "a slow push is not a prompt risk");
  assert(prompted("The camera drifts right along the water as the sky cools.").length === 0, "a drift is not a prompt risk");
  assert(prompted("Two boats fight in the channel.").some((note) => note.code === "fast-action"), "a fight is a prompt note");
  assert(!prompted("A punch in toward the lantern.").some((note) => note.code === "fast-action"), "punch in is a camera move, not a fight");
  assert(prompted("A close-up of her hands on the rope.").some((note) => note.code === "hands"), "hands in close-up are a prompt note");
  assert(!prompted("Her hand rests on the rope.").some((note) => note.code === "hands"), "a hand that is not in close-up is quiet");
  assert(!prompted("A close-up handheld view of the pier.").some((note) => note.code === "hands"), "handheld is not a hand");
  assert(prompted("An animated logo on the sail.").some((note) => note.code === "moving-text"), "an animated logo is a prompt note");
  assert(!prompted("The logo on the sail stays put.").some((note) => note.code === "moving-text"), "a still logo is quiet");
  assert(prompted("She lifts the lantern. She turns toward the water.").some((note) => note.code === "several-actions"), "two sentences are several actions");
  assert(prompted("She lifts the lantern then turns toward the water.").some((note) => note.code === "several-actions"), "then splits an action");
  assert(!prompted("Slow push toward the lanterns as the tide slides under the pier.").some((note) => note.code === "several-actions"), "one sentence is one action");
  assert(prompted("A lantern on the pier.", "orbit the harbor").some((note) => note.code === "orbit"), "the style base is part of the prompt the provider sees");
  const missingStill = buildPreflight(
    base({ shots: [one({ prompt: "The camera orbits the lantern.", width: null, height: null })] })
  );
  assert(missingStill.notes.length === 1 && missingStill.notes[0].code === "orbit", "a missing still still checks the prompt");

  function pair(left: ShotPartial, right: ShotPartial) {
    return buildPreflight(
      base({
        shots: [
          one({ id: "a", position: 1, width: 1920, height: 1080, ...left }),
          one({ id: "b", position: 2, width: 1920, height: 1080, chainFromPrevious: true, ...right }),
        ],
      })
    );
  }
  const sizeJump = pair({ prompt: "A wide shot of the pier." }, { prompt: "A close-up of the lantern." });
  assert(sizeJump.list.some((note) => note.code === "chain-shot-size"), "a chained wide shot into a close-up is a list note");
  assert(sizeJump.shots[1].notes.some((note) => note.code === "chain-shot-size"), "the boundary note sits on the later shot");
  assert(!sizeJump.shots[0].notes.some((note) => note.code === "chain-shot-size"), "the earlier shot does not repeat the boundary");
  assert(!sizeJump.notes.some((note) => note.code === "chain-camera"), "the same zoom preset is not a camera mismatch");
  const loose = buildPreflight(
    base({
      shots: [
        one({ id: "a", position: 1, prompt: "A wide shot of the pier.", width: 1920, height: 1080 }),
        one({ id: "b", position: 2, prompt: "A close-up of the lantern.", width: 1920, height: 1080 }),
      ],
    })
  );
  assert(!loose.notes.some((note) => note.code === "chain-shot-size" || note.code === "chain-camera"), "an unchained pair is not a boundary");
  const cameraJump = pair(
    { prompt: "Slow push toward the lanterns.", presetId: "slow-zoom-in" },
    { prompt: "The camera drifts right along the water.", presetId: "pan-right" }
  );
  assert(
    cameraJump.notes.some((note) => note.code === "chain-camera" && /push toward/i.test(note.note) && /drifts right/i.test(note.note)),
    "a chained push into a drift is a camera mismatch"
  );
  const agreed = pair(
    { prompt: "dolly in toward the boat", presetId: "pan-right" },
    { prompt: "the camera pushes in", presetId: "slow-zoom-out" }
  );
  assert(!agreed.notes.some((note) => note.code === "chain-camera"), "matching camera phrases ignore the presets");
  const presetJump = pair(
    { prompt: "A lantern.", presetId: "slow-zoom-in" },
    { prompt: "A lantern.", presetId: "pan-right" }
  );
  assert(
    presetJump.notes.some((note) => note.code === "chain-camera" && /Slow Zoom In/.test(note.note) && /Drift Right/.test(note.note)),
    "presets stand in when the prompt names no camera"
  );
  const held = pair(
    { prompt: "A wide shot as the camera drifts right.", presetId: "pan-right" },
    { prompt: "A wide shot as the camera drifts right.", presetId: "pan-right" }
  );
  assert(!held.notes.some((note) => note.code === "chain-camera" || note.code === "chain-shot-size"), "the same wording is quiet");
  const medium = pair({ prompt: "A medium close-up of the face." }, { prompt: "A medium close-up of the cup." });
  assert(!medium.notes.some((note) => note.code === "chain-shot-size"), "medium close-up matches medium close-up");
}

async function checkComfyObjectInfo() {
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const comfy = await import("../src/lib/providers/comfyui");
  const storage = await import("../src/lib/storage");
  const info = await import("../src/lib/provider-info");
  const { SAMPLE_PROJECT_ID } = await import("../src/lib/types");
  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-shipped.json");
  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const secret = "super-secret-header-value";

  assert(
    readiness.modelChoicesFromInput(["MODEL", {}]) === null,
    "a MODEL socket is not a file list"
  );
  assert(
    JSON.stringify(readiness.modelChoicesFromInput([["svd_xt_1_1.safetensors"], { tooltip: "checkpoint" }])) ===
      JSON.stringify(["svd_xt_1_1.safetensors"]),
    "classic object_info lists files in the first element"
  );
  assert(
    JSON.stringify(
      readiness.modelChoicesFromInput(["COMBO", { options: ["gemma_3_12B_it_fp4_mixed.safetensors"] }])
    ) === JSON.stringify(["gemma_3_12B_it_fp4_mixed.safetensors"]),
    "schema nodes list files on COMBO options"
  );
  assert(JSON.stringify(readiness.modelChoicesFromInput([[], {}])) === "[]", "an empty combo is a real list");
  assert(readiness.workflowIdFromFlag("wan22-14b-flf2v") === "wan-flf", "cli workflow flag");
  assert(readiness.workflowIdFromFlag("minimax-h3-i2v") === "minimax-h3", "minimax cli workflow flag");
  assert(readiness.workflowIdFromFlag("ltx25-i2v") === "ltx25", "ltx25 cli workflow flag");
  assert(readiness.workflowIdFromFlag("ltx-2.5") === "ltx25", "ltx 2.5 alias");
  assert(/does not promise quality/i.test(readiness.COMFY_CHECK_HONESTY), "the check does not promise quality");
  assert(/character lock/i.test(readiness.COMFY_CHECK_HONESTY), "the check keeps character lock out");
  assert(/lip-sync/i.test(readiness.COMFY_CHECK_HONESTY), "the check keeps lip-sync out");

  const empty = readiness.checkComfyReadiness({}, null, []);
  assert(empty.invalid && empty.blocksQueue, "a bad object_info body blocks the queue");

  function written(
    workflow: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>,
    slot: { classType: string; title?: string; input: string; filename: string }
  ) {
    const node = Object.values(workflow).find(
      (item) => item.class_type === slot.classType && (!slot.title || item._meta?.title === slot.title)
    );
    assert(Boolean(node), `patched graph is missing ${slot.classType} ${slot.title ?? ""}`);
    assert(
      node?.inputs?.[slot.input] === slot.filename,
      `${slot.classType}.${slot.input} patched ${String(node?.inputs?.[slot.input])}`
    );
  }
  written(
    comfy.patchWorkflow(comfy.loadWorkflow(), { imageName: "start.png", seed: 1, frames: 14, fps: 6 }),
    readiness.modelSlotsFor("svd")[0]
  );
  for (const slot of readiness.modelSlotsFor("wan")) {
    written(
      comfy.patchWanWorkflow(comfy.loadWanWorkflow(), {
        imageName: "start.png",
        prompt: "a harbor",
        seed: 1,
        frames: 17,
        width: 832,
        height: 480,
        fps: 16,
      }),
      slot
    );
  }
  for (const slot of readiness.modelSlotsFor("wan-flf")) {
    written(
      comfy.patchWanFlfWorkflow(comfy.loadWanFlfWorkflow(), {
        startImageName: "start.png",
        endImageName: "end.png",
        prompt: "a harbor",
        seed: 1,
        frames: 17,
        width: 640,
        height: 640,
        fps: 16,
      }),
      slot
    );
  }
  for (const slot of readiness.modelSlotsFor("minimax-h3")) {
    written(
      comfy.patchMinimaxH3Workflow(comfy.loadMinimaxH3Workflow(), {
        imageName: "start.png",
        prompt: "a harbor",
        seed: 1,
        frames: 124,
        width: 1344,
        height: 768,
        fps: 24,
      }),
      slot
    );
  }
  for (const slot of readiness.modelSlotsFor("ltx25")) {
    written(
      comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
        imageName: "start.png",
        prompt: "a harbor",
        seed: 1,
        frames: 25,
        width: 960,
        height: 512,
        fps: 24,
      }),
      slot
    );
  }
  for (const slot of readiness.modelSlotsFor("ltx")) {
    written(
      comfy.patchLtxWorkflow(comfy.loadLtxWorkflow(), {
        imageName: "start.png",
        prompt: "a harbor",
        seed: 1,
        frames: 25,
        width: 960,
        height: 544,
        fps: 24,
      }),
      slot
    );
  }

  const ltx25Mod = await import("../src/lib/ltx25");
  const ltx25Plain = comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
    imageName: "start.png",
    prompt: "a harbor at dusk",
    seed: 17,
    frames: ltx25Mod.ltx25FrameCount(4, false),
    width: 960,
    height: 512,
    fps: ltx25Mod.LTX25_FPS,
  });
  const ltx25PlainNodes = Object.values(ltx25Plain);
  const ltx25Stage = ltx25Mod.ltx25StageSize(960, 512);
  const ltx25PlainLatent = ltx25PlainNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(ltx25PlainLatent?.inputs?.width === ltx25Stage.width && ltx25PlainLatent?.inputs?.height === ltx25Stage.height, "ltx25 first stage is half the fitted size");
  assert(ltx25PlainLatent?.inputs?.length === ltx25Mod.ltx25FrameCount(4, false), "ltx25 frame count");
  assert(
    ltx25PlainNodes.some((node) => node.class_type === "LoadImage" && node._meta?.title === "Start image" && node.inputs?.image === "start.png"),
    "ltx25 injects the start image"
  );
  assert(
    !ltx25PlainNodes.some((node) => node.class_type === "LTXVAddGuide" || node.class_type === "LoadImage" && node._meta?.title === "End image"),
    "ltx25 without an end still is plain image-to-video"
  );
  assert(ltx25PlainNodes.some((node) => node.class_type === "LatentUpscaleModelLoader"), "ltx25 two-stage path keeps the upscaler");
  assert(ltx25PlainNodes.filter((node) => node.class_type === "SamplerCustomAdvanced").length === 2, "ltx25 image-to-video samples twice");
  assert(
    ltx25PlainNodes.some((node) => node.class_type === "CLIPTextEncode" && node._meta?.title === "Positive prompt" && node.inputs?.text === "a harbor at dusk"),
    "ltx25 injects the prompt"
  );
  assert(
    ltx25PlainNodes.some((node) => node.class_type === "RandomNoise" && node._meta?.title === "First stage noise" && node.inputs?.noise_seed === 17),
    "ltx25 injects the seed on the first stage"
  );
  assert(
    ltx25PlainNodes.some((node) => node.class_type === "RandomNoise" && node._meta?.title === "Second stage noise" && node.inputs?.noise_seed === 42),
    "ltx25 second stage keeps the template seed"
  );
  assert(
    ltx25PlainNodes.some((node) => node.class_type === "LTXVEmptyLatentAudio" && node.inputs?.frames_number === ltx25Mod.ltx25FrameCount(4, false)),
    "ltx25 audio latent matches the frame count"
  );
  const ltx25Video = ltx25PlainNodes.find((node) => node.class_type === "CreateVideo");
  assert(ltx25Video?.inputs?.fps === ltx25Mod.LTX25_FPS, "ltx25 fps");
  assert(!Object.prototype.hasOwnProperty.call(ltx25Video?.inputs || {}, "audio"), "ltx25 with generated audio off does not write audio into the file");
  assert(!ltx25PlainNodes.some((node) => node.class_type === "LTXVAudioVAEDecode"), "ltx25 with generated audio off does not decode the audio latent");
  const ltx25Audio = comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
    imageName: "start.png",
    prompt: "a harbor at dusk",
    seed: 17,
    frames: ltx25Mod.ltx25FrameCount(4, false),
    width: 960,
    height: 512,
    fps: ltx25Mod.LTX25_FPS,
    generatedAudio: true,
  });
  const ltx25AudioNodes = Object.values(ltx25Audio);
  const ltx25Decode = ltx25AudioNodes.find((node) => node.class_type === "LTXVAudioVAEDecode");
  const ltx25AudioVideo = ltx25AudioNodes.find((node) => node.class_type === "CreateVideo");
  const ltx25FinalSeparate = ltx25AudioNodes.find((node) => node.class_type === "LTXVSeparateAVLatent" && node._meta?.title === "Second stage separate");
  assert(ltx25Decode?.inputs?.samples?.[0] && ltx25Audio["29"]?.class_type === "LTXVSeparateAVLatent", "ltx25 audio decode reads the final separate");
  assert(
    Array.isArray(ltx25Decode?.inputs?.samples) && ltx25Decode.inputs.samples[0] === "29" && ltx25Decode.inputs.samples[1] === 1,
    "ltx25 audio decode uses separate output 1"
  );
  assert(
    Array.isArray(ltx25Decode?.inputs?.audio_vae) && ltx25Decode.inputs.audio_vae[0] === "4" && ltx25Decode.inputs.audio_vae[1] === 0,
    "ltx25 audio decode uses the audio VAE loader"
  );
  assert(
    Array.isArray(ltx25AudioVideo?.inputs?.audio) && ltx25Audio[String(ltx25AudioVideo.inputs.audio[0])]?.class_type === "LTXVAudioVAEDecode",
    "ltx25 CreateVideo receives the decoded audio"
  );
  assert(ltx25FinalSeparate, "the second-stage separate stays in the two-stage graph");
  const ltx25LowAudio = comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
    imageName: "start.png",
    prompt: "a harbor at dusk",
    seed: 17,
    frames: ltx25Mod.ltx25FrameCount(4, true),
    width: ltx25Mod.ltx25FrameSize(960, 512, true).width,
    height: ltx25Mod.ltx25FrameSize(960, 512, true).height,
    fps: ltx25Mod.LTX25_FPS,
    generatedAudio: true,
  });
  const ltx25LowAudioNodes = Object.values(ltx25LowAudio);
  const ltx25LowLatentAudio = ltx25LowAudioNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  const ltx25LowBox = ltx25Mod.ltx25StageSize(ltx25Mod.ltx25FrameSize(960, 512, true).width, ltx25Mod.ltx25FrameSize(960, 512, true).height);
  assert(ltx25LowLatentAudio?.inputs?.width === ltx25LowBox.width && ltx25LowLatentAudio?.inputs?.height === ltx25LowBox.height, "low memory still fits the first stage");
  assert(ltx25LowLatentAudio?.inputs?.length === ltx25Mod.ltx25FrameCount(4, true), "low memory still caps the frame count");
  assert(ltx25LowAudioNodes.some((node) => node.class_type === "LTXVAudioVAEDecode"), "low memory still decodes generated audio");
  const ltx25AudioFlf = comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
    imageName: "start.png",
    endImageName: "end.png",
    prompt: "a harbor at dusk",
    seed: 17,
    frames: ltx25Mod.ltx25FrameCount(4, false),
    width: 960,
    height: 512,
    fps: ltx25Mod.LTX25_FPS,
    generatedAudio: true,
  });
  const ltx25FlfDecode = Object.values(ltx25AudioFlf).find((node) => node.class_type === "LTXVAudioVAEDecode");
  assert(
    Array.isArray(ltx25FlfDecode?.inputs?.samples) && ltx25FlfDecode.inputs.samples[0] === "18" && ltx25FlfDecode.inputs.samples[1] === 1,
    "ltx25 first-last decodes the single sample's audio latent"
  );
  assert(!ltx25AudioFlf["29"], "first-last still drops the second stage when audio is on");
  const ltxModForAudio = await import("../src/lib/ltx");
  const ltxSilent = comfy.patchLtxWorkflow(comfy.loadLtxWorkflow(), {
    imageName: "start.png",
    prompt: "a harbor at dusk",
    seed: 3,
    frames: ltxModForAudio.ltxFrameCount(4, false),
    width: 960,
    height: 544,
    fps: ltxModForAudio.LTX_FPS,
    generatedAudio: false,
  });
  assert(!Object.values(ltxSilent).some((node) => node.class_type === "LTXVAudioVAEDecode"), "ltx off stays silent");
  const ltxHeard = comfy.patchLtxWorkflow(comfy.loadLtxWorkflow(), {
    imageName: "start.png",
    prompt: "a harbor at dusk",
    seed: 3,
    frames: ltxModForAudio.ltxFrameCount(4, true),
    width: ltxModForAudio.ltxFrameSize(960, 544, true).width,
    height: ltxModForAudio.ltxFrameSize(960, 544, true).height,
    fps: ltxModForAudio.LTX_FPS,
    generatedAudio: true,
  });
  const ltxHeardNodes = Object.values(ltxHeard);
  const ltxHeardDecode = ltxHeardNodes.find((node) => node.class_type === "LTXVAudioVAEDecode");
  const ltxHeardVideo = ltxHeardNodes.find((node) => node.class_type === "CreateVideo");
  const ltxHeardLatent = ltxHeardNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(
    Array.isArray(ltxHeardDecode?.inputs?.samples) && ltxHeardDecode.inputs.samples[0] === "19" && ltxHeardDecode.inputs.samples[1] === 1,
    "ltx audio decode uses the separate node's audio output"
  );
  assert(
    Array.isArray(ltxHeardDecode?.inputs?.audio_vae) && ltxHeardDecode.inputs.audio_vae[0] === "3",
    "ltx audio decode uses the checkpoint audio VAE"
  );
  assert(Array.isArray(ltxHeardVideo?.inputs?.audio), "ltx CreateVideo receives the decoded audio");
  assert(
    ltxHeardLatent?.inputs?.width === ltxModForAudio.LTX_LOW_WIDTH && ltxHeardLatent?.inputs?.length === ltxModForAudio.LTX_LOW_MAX_FRAMES,
    "ltx low-memory size stays in place when audio is on"
  );
  assert(!ltx25PlainNodes.some((node) => node.class_type === "TextGenerateLTX2Prompt"), "ltx25 leaves the prompt enhancer out");

  const ltx25Flf = comfy.patchLtx25Workflow(comfy.loadLtx25Workflow(), {
    imageName: "start.png",
    endImageName: "end.png",
    prompt: "a harbor at dusk",
    seed: 17,
    frames: 97,
    width: 960,
    height: 512,
    fps: 24,
  });
  const ltx25FlfNodes = Object.values(ltx25Flf);
  const ltx25FlfLatent = ltx25FlfNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(ltx25FlfLatent?.inputs?.width === 960 && ltx25FlfLatent?.inputs?.height === 512, "ltx25 first-last uses the fitted size");
  assert(
    ltx25FlfNodes.some((node) => node.class_type === "LoadImage" && node._meta?.title === "End image" && node.inputs?.image === "end.png"),
    "ltx25 injects the end still"
  );
  const ltx25Last = ltx25FlfNodes.find((node) => node.class_type === "LTXVAddGuide" && node._meta?.title === "Last frame guide");
  assert(ltx25Last?.inputs?.frame_idx === -1 && ltx25Last?.inputs?.strength === 1, "ltx25 last-frame guide is index -1 at strength 1");
  const ltx25First = ltx25FlfNodes.find((node) => node.class_type === "LTXVAddGuide" && node._meta?.title === "First frame guide");
  assert(ltx25First?.inputs?.frame_idx === 0 && ltx25First?.inputs?.strength === 0.7, "ltx25 first-frame guide matches the template strength");
  assert(ltx25FlfNodes.some((node) => node.class_type === "LTXVCropGuides"), "ltx25 first-last crops the guides");
  assert(!ltx25FlfNodes.some((node) => node.class_type === "LatentUpscaleModelLoader" || node.class_type === "LTXVLatentUpsampler"), "ltx25 first-last does not load the upscaler");
  assert(ltx25FlfNodes.filter((node) => node.class_type === "SamplerCustomAdvanced").length === 1, "ltx25 first-last samples once");
  const ltx25FlfSampler = ltx25FlfNodes.find((node) => node.class_type === "SamplerCustomAdvanced");
  assert(
    Array.isArray(ltx25FlfSampler?.inputs?.sampler) && ltx25FlfSampler?.inputs?.sampler[0] === "38",
    "ltx25 first-last uses SamplerEulerAncestral"
  );
  assert(ltx25FlfNodes.some((node) => node.class_type === "SamplerEulerAncestral"), "the euler ancestral sampler stays in the first-last prompt");

  const ltx25MissingNodeInfo = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;
  delete ltx25MissingNodeInfo.LTXVAddGuide;
  const ltx25MissingNode = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("ltx25"),
    ltx25MissingNodeInfo,
    readiness.modelSlotsFor("ltx25")
  );
  assert(
    ltx25MissingNode.blocksQueue && ltx25MissingNode.missingNodes.some((item) => item.classType === "LTXVAddGuide"),
    "a missing LTXVAddGuide blocks ltx25"
  );
  const ltx25MissingFileInfo = JSON.parse(JSON.stringify(fixture)) as {
    LatentUpscaleModelLoader?: { input?: { required?: { model_name?: unknown } } };
  };
  if (ltx25MissingFileInfo.LatentUpscaleModelLoader?.input?.required) {
    ltx25MissingFileInfo.LatentUpscaleModelLoader.input.required.model_name = [[], {}];
  }
  const ltx25MissingFile = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("ltx25"),
    ltx25MissingFileInfo,
    readiness.modelSlotsFor("ltx25")
  );
  assert(
    ltx25MissingFile.blocksQueue &&
      ltx25MissingFile.missingModels.some((item) => item.filename === info.LTX25_UPSCALER),
    "a missing LTX-2.5 upscaler blocks the graph"
  );
  assert(/latent_upscale_models/.test(ltx25MissingFile.missingModels.find((item) => item.filename === info.LTX25_UPSCALER)?.nextStep || ""), "the upscaler note names its folder");

  const audioNodeMissingInfo = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;
  delete audioNodeMissingInfo.LTXVAudioVAEDecode;
  for (const id of ["ltx", "ltx25"] as const) {
    const quiet = readiness.checkComfyReadiness(run.loadShippedWorkflow(id), audioNodeMissingInfo, readiness.modelSlotsFor(id));
    assert(quiet.ok && !quiet.blocksQueue, `${id} still runs when only the audio decode node is missing`);
    assert(quiet.audioNotes.some((item) => item.classType === "LTXVAudioVAEDecode"), `${id} reports the missing audio decode node`);
    assert(/Generated audio will be off/.test(quiet.audioNotes[0]?.nextStep || ""), `${id} says generated audio will be off`);
    assert(!/does not block/.test(quiet.audioNotes[0]?.nextStep || "") || /does not block the queue/.test(quiet.audioNotes[0]?.nextStep || ""), `${id} note`);
  }
  const audioTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      workflows: run.assessShippedWorkflows(["ltx", "ltx25"], audioNodeMissingInfo),
      timedOut: false,
      httpStatus: 200,
      detail: "",
    })
  );
  assert(/Generated audio will be off/.test(audioTable), "comfy:check says generated audio will be off");
  assert(/Result: pass/.test(audioTable), "a missing audio decode node does not fail comfy:check");
  const audioVaeMissingInfo = JSON.parse(JSON.stringify(fixture)) as {
    VAELoader?: { input?: { required?: { vae_name?: unknown } } };
  };
  if (audioVaeMissingInfo.VAELoader?.input?.required) {
    audioVaeMissingInfo.VAELoader.input.required.vae_name = [[info.LTX25_VIDEO_VAE], {}];
  }
  const audioVaeMissing = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("ltx25"),
    audioVaeMissingInfo,
    readiness.modelSlotsFor("ltx25")
  );
  const audioVaeIssue = audioVaeMissing.missingModels.find((item) => item.filename === info.LTX25_AUDIO_VAE);
  assert(audioVaeMissing.blocksQueue && Boolean(audioVaeIssue), "a missing LTX-2.5 audio VAE still blocks the render");
  assert(/does not start/.test(audioVaeIssue?.nextStep || ""), "the audio VAE note says the render does not start");
  assert(/Generated audio is off|Turning Generated audio off/.test(audioVaeIssue?.nextStep || ""), "the audio VAE note says the option does not skip the file");
  const wanAudio = readiness.checkComfyReadiness(run.loadShippedWorkflow("wan"), audioNodeMissingInfo, readiness.modelSlotsFor("wan"));
  assert(wanAudio.audioNotes.length === 0, "Wan does not report an LTX audio note");

  const shipped = run.assessShippedWorkflows(["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"], fixture);
  assert(shipped.every((item) => item.ok), `fixture should pass: ${JSON.stringify(shipped.filter((item) => !item.ok))}`);
  assert(
    shipped.every((item) => item.inputNotes.length === 0 && item.inputBlocks.length === 0),
    "the older object_info fixture still has no input findings"
  );
  assert(
    shipped.every((item) => item.missingModels.length === 0),
    "LoadImage filenames are not treated as missing models"
  );
  assert(
    shipped.every((item) => item.vaeWarnings.length === 0),
    `shipped graphs should not warn about the VAE: ${shipped
      .flatMap((item) => item.vaeWarnings.map((note) => note.nextStep))
      .join(" | ")}`
  );
  const swapped5 = readiness.modelSlotsFor("wan").map((slot) =>
    slot.input === "vae_name" ? { ...slot, filename: info.WAN_FLF_VAE } : slot
  );
  const mismatch5 = readiness.checkComfyReadiness(run.loadShippedWorkflow("wan"), fixture, swapped5);
  assert(mismatch5.ok && !mismatch5.blocksQueue, "a 5B graph with the 14B VAE still lists the file, so it does not block");
  assert(mismatch5.vaeWarnings.length === 1, "5B paired with wan_2.1_vae warns");
  assert(/wan2\.2_vae/.test(mismatch5.vaeWarnings[0]?.nextStep || ""), "the 5B note names wan2.2_vae");
  assert(/wan_2\.1_vae/.test(mismatch5.vaeWarnings[0]?.nextStep || ""), "the 5B note names the file that was sent");
  assert(/does not block the queue/.test(mismatch5.vaeWarnings[0]?.nextStep || ""), "the VAE note does not block");
  assert(!/character lock|lip-sync|api[_ ]?key/i.test(mismatch5.vaeWarnings[0]?.nextStep || ""), "the VAE note stays plain");
  const swapped14 = readiness.modelSlotsFor("wan-flf").map((slot) =>
    slot.input === "vae_name" ? { ...slot, filename: info.WAN_VAE } : slot
  );
  const mismatch14 = readiness.checkComfyReadiness(run.loadShippedWorkflow("wan-flf"), fixture, swapped14);
  assert(
    mismatch14.ok && !mismatch14.blocksQueue && mismatch14.vaeWarnings.length === 1,
    "14B paired with wan2.2_vae warns and does not block"
  );
  assert(/wan_2\.1_vae/.test(mismatch14.vaeWarnings[0]?.nextStep || ""), "the 14B note names wan_2.1_vae");
  assert(readiness.wanVaePairingWarnings(readiness.modelSlotsFor("svd")).length === 0, "SVD has no Wan VAE note");
  assert(readiness.wanVaePairingWarnings(readiness.modelSlotsFor("ltx")).length === 0, "LTX has no Wan VAE note");
  assert(readiness.wanVaePairingWarnings(readiness.modelSlotsFor("ltx25")).length === 0, "LTX-2.5 has no Wan VAE note");
  assert(readiness.wanVaePairingWarnings(readiness.modelSlotsFor("minimax-h3")).length === 0, "MiniMax H3 has no Wan VAE note");
  const wanGraph = JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows/comfyui-wan22-ti2v-5b.api.json"), "utf8")) as {
    [id: string]: { class_type?: string; inputs?: Record<string, string> };
  };
  const wanNodes = Object.values(wanGraph);
  const wanUnet = wanNodes.find((node) => node.class_type === "UNETLoader")?.inputs?.unet_name || "";
  const wanVae = wanNodes.find((node) => node.class_type === "VAELoader")?.inputs?.vae_name || "";
  assert(readiness.wanVariantFromDiffusion(wanUnet) === "5b", "the shipped 5B file is the 5B variant");
  assert(readiness.vaeMatchesWanVariant(wanVae, "5b"), "the shipped 5B graph uses wan2.2_vae");
  assert(!readiness.vaeMatchesWanVariant(wanVae, "14b"), "wan2.2_vae is not the 14B pair");
  const flfGraph = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "workflows/comfyui-wan22-14b-flf2v.api.json"), "utf8")
  ) as { [id: string]: { class_type?: string; inputs?: Record<string, string> } };
  const flfNodes = Object.values(flfGraph);
  const flfUnet = flfNodes.find((node) => node.class_type === "UNETLoader")?.inputs?.unet_name || "";
  const flfVae = flfNodes.find((node) => node.class_type === "VAELoader")?.inputs?.vae_name || "";
  assert(readiness.wanVariantFromDiffusion(flfUnet) === "14b", "the shipped 14B file is the 14B variant");
  assert(readiness.vaeMatchesWanVariant(flfVae, "14b"), "the shipped 14B graph uses wan_2.1_vae");
  const vaeTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: 200,
      detail: "",
      workflows: [readiness.workflowCheckFromReadiness("wan", mismatch5)],
    })
  );
  assert(/Result: pass/.test(vaeTable), "a VAE note does not fail comfy:check");
  assert(/does not block the queue/.test(vaeTable), "the table says the VAE note does not block");

  const missingNodeInfo = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;
  delete missingNodeInfo.WanFirstLastFrameToVideo;
  const missingNode = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("wan-flf"),
    missingNodeInfo,
    readiness.modelSlotsFor("wan-flf")
  );
  const nodeIssue = missingNode.missingNodes.find((item) => item.classType === "WanFirstLastFrameToVideo");
  assert(missingNode.blocksQueue && nodeIssue, "a removed node blocks the queue");
  assert(/Update ComfyUI/.test(nodeIssue?.nextStep || ""), "missing node says to update ComfyUI");
  assert(/Block Swap/.test(nodeIssue?.nextStep || ""), "missing node names a renamed node");
  assert(/does not install nodes/.test(nodeIssue?.nextStep || ""), "missing node does not offer to install it");
  assert(!/quality|character lock|lip-sync/i.test(nodeIssue?.nextStep || ""), "missing node makes no quality claim");

  const missingFileInfo = JSON.parse(JSON.stringify(fixture)) as {
    UNETLoader: { input: { required: { unet_name: [string[], Record<string, unknown>] } } };
  };
  missingFileInfo.UNETLoader.input.required.unet_name[0] = missingFileInfo.UNETLoader.input.required.unet_name[0].map(
    (name) => (name === info.WAN_FLF_HIGH_NOISE ? `nested/${name}` : name)
  );
  const missingFile = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("wan-flf"),
    missingFileInfo,
    readiness.modelSlotsFor("wan-flf")
  );
  const fileIssue = missingFile.missingModels.find((item) => item.filename === info.WAN_FLF_HIGH_NOISE);
  assert(missingFile.blocksQueue && fileIssue, "a subfolder listing does not match the filename Star Dust sends");
  assert(/models\/diffusion_models/.test(fileIssue?.nextStep || ""), "missing file names the diffusion folder");
  assert(/does not download weights/.test(fileIssue?.nextStep || ""), "missing file does not offer to download it");
  assert(
    !missingFile.missingModels.some((item) => item.filename === info.WAN_FLF_LOW_NOISE),
    "the low-noise file that is listed is not reported"
  );

  const newerPath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-newer.json");
  const newer = JSON.parse(fs.readFileSync(newerPath, "utf8")) as Record<string, unknown>;
  const newerChecks = run.assessShippedWorkflows(["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"], newer);
  const newerById = Object.fromEntries(newerChecks.map((item) => [item.id, item]));
  assert(newerById.svd?.ok && newerById.svd.inputNotes.length === 0, "SVD has no CreateVideo input to fill");
  assert(newerById.wan?.ok && newerById.wan.inputNotes.length === 0, "Wan 5B has no CreateVideo input to fill");
  for (const id of ["wan-flf", "ltx", "ltx25", "minimax-h3"] as const) {
    const row = newerById[id];
    assert(row?.ok && !row.blocksQueue && row.inputBlocks.length === 0, `${id} can still run after the fill`);
    assert(row.inputNotes.length === 1, `${id} reports the omitted chroma input`);
    const note = row.inputNotes[0];
    assert(note?.classType === "CreateVideo" && note.input === "chroma_subsampling", `${id} names CreateVideo.chroma_subsampling`);
    assert(note?.fill === "auto", `${id} will send auto`);
    assert(
      JSON.stringify(note?.allowed) === JSON.stringify(["auto", "444", "422", "420"]),
      `${id} lists the server's allowed values`
    );
    assert(/does not block the queue/.test(note?.nextStep || ""), `${id} note does not block`);
    assert(!/https?:\/\//.test(note?.nextStep || ""), `${id} note does not print a URL`);
    assert(!/authorization|bearer|api[_ ]?key/i.test(note?.nextStep || ""), `${id} note does not print auth`);
  }
  const flfApi = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "workflows/comfyui-wan22-14b-flf2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const flfBefore = JSON.stringify(flfApi);
  const flfFilled = readiness.fillMissingRequiredInputs(flfApi, newer, readiness.modelSlotsFor("wan-flf"));
  assert(JSON.stringify(flfApi) === flfBefore, "fill does not mutate the shipped graph");
  assert(flfFilled.blocked.length === 0, "the newer fixture has a safe chroma value");
  const flfVideo = Object.values(flfFilled.workflow).find((node) => node.class_type === "CreateVideo");
  assert(flfVideo?.inputs?.chroma_subsampling === "auto", "fill writes auto");
  assert(flfVideo?.inputs?.fps === 16, "fill does not replace the fps already in the graph");
  assert(
    !Object.prototype.hasOwnProperty.call(flfVideo?.inputs || {}, "audio"),
    "an omitted optional input is not filled"
  );
  assert(Array.isArray(flfVideo?.inputs?.images), "a linked images input stays a link");
  const kept = structuredClone(flfApi);
  const keptVideo = Object.values(kept).find((node) => node.class_type === "CreateVideo");
  if (keptVideo?.inputs) keptVideo.inputs.chroma_subsampling = "444";
  const keptFill = readiness.fillMissingRequiredInputs(kept, newer, readiness.modelSlotsFor("wan-flf"));
  const keptAfter = Object.values(keptFill.workflow).find((node) => node.class_type === "CreateVideo");
  assert(keptAfter?.inputs?.chroma_subsampling === "444", "fill does not replace a value the graph already sets");
  const rejected = structuredClone(flfApi);
  const rejectedVideo = Object.values(rejected).find((node) => node.class_type === "CreateVideo");
  if (rejectedVideo?.inputs) rejectedVideo.inputs.chroma_subsampling = "none";
  const rejectedCheck = readiness.checkComfyReadiness(rejected, newer, readiness.modelSlotsFor("wan-flf"));
  const rejectedIssue = rejectedCheck.inputBlocks.find((item) => item.input === "chroma_subsampling");
  assert(rejectedCheck.blocksQueue && rejectedIssue, "a combo value outside the list blocks");
  assert(/'none'/.test(rejectedIssue?.nextStep || ""), "the block names the rejected value");
  assert(/auto, 444, 422, 420/.test(rejectedIssue?.nextStep || ""), "the block names the allowed values");
  assert(!/https?:\/\//.test(rejectedIssue?.nextStep || ""), "the block does not print a URL");
  const rejectedFill = readiness.fillMissingRequiredInputs(rejected, newer, readiness.modelSlotsFor("wan-flf"));
  const rejectedAfter = Object.values(rejectedFill.workflow).find((node) => node.class_type === "CreateVideo");
  assert(rejectedAfter?.inputs?.chroma_subsampling === "none", "fill does not rewrite a value the graph set");
  assert(rejectedFill.filled.length === 0, "a blocked graph is not partly filled");

  const optionalInfo = structuredClone(newer) as {
    CreateVideo: { input: { required: Record<string, unknown>; optional: Record<string, unknown> } };
  };
  const moved = optionalInfo.CreateVideo.input.required.chroma_subsampling;
  delete optionalInfo.CreateVideo.input.required.chroma_subsampling;
  optionalInfo.CreateVideo.input.optional.chroma_subsampling = moved;
  const optionalCheck = readiness.checkComfyReadiness(
    run.loadShippedWorkflow("ltx"),
    optionalInfo,
    readiness.modelSlotsFor("ltx")
  );
  assert(
    optionalCheck.ok && optionalCheck.inputNotes.length === 0 && optionalCheck.inputBlocks.length === 0,
    "an omitted optional input is not a finding"
  );
  const optionalFill = readiness.fillMissingRequiredInputs(
    run.loadShippedWorkflow("ltx"),
    optionalInfo,
    readiness.modelSlotsFor("ltx")
  );
  assert(
    !Object.values(optionalFill.workflow).some(
      (node) => node.class_type === "CreateVideo" && Object.prototype.hasOwnProperty.call(node.inputs || {}, "chroma_subsampling")
    ),
    "an omitted optional input is not filled"
  );

  const preferDefault = {
    CreateVideo: {
      input: {
        required: {
          chroma_subsampling: ["COMBO", { options: ["auto", "444", "422", "420"], default: "420" }],
        },
      },
    },
  };
  const preferred = readiness.fillMissingRequiredInputs(
    { "1": { class_type: "CreateVideo", inputs: { fps: 24 } } },
    preferDefault,
    []
  );
  assert(preferred.workflow["1"]?.inputs?.chroma_subsampling === "420", "a default that is in the list wins over auto");
  assert(preferred.workflow["1"]?.inputs?.fps === 24, "a set fps stays");
  const staleDefault = {
    CreateVideo: {
      input: {
        required: {
          chroma_subsampling: ["COMBO", { options: ["auto", "444", "422", "420"], default: "none" }],
        },
      },
    },
  };
  const stale = readiness.fillMissingRequiredInputs(
    { "1": { class_type: "CreateVideo", inputs: {} } },
    staleDefault,
    []
  );
  assert(stale.workflow["1"]?.inputs?.chroma_subsampling === "auto", "a default outside the list is not sent");
  const classic = readiness.fillMissingRequiredInputs(
    { "1": { class_type: "CreateVideo", inputs: {} } },
    { CreateVideo: { input: { required: { chroma_subsampling: [["auto", "444", "422", "420"], {}] } } } },
    []
  );
  assert(classic.workflow["1"]?.inputs?.chroma_subsampling === "auto", "a classic combo list uses auto");
  const firstAllowed = readiness.fillMissingRequiredInputs(
    { "1": { class_type: "CreateVideo", inputs: {} } },
    { CreateVideo: { input: { required: { chroma_subsampling: [["444", "422", "420"], {}] } } } },
    []
  );
  assert(firstAllowed.workflow["1"]?.inputs?.chroma_subsampling === "444", "without auto, the first allowed value is sent");
  const falsy = readiness.fillMissingRequiredInputs(
    { "1": { class_type: "CreateVideo", inputs: { fps: 24 } } },
    {
      CreateVideo: {
        input: {
          required: {
            hold: ["BOOLEAN", { default: false }],
            seed: ["INT", { default: 0 }],
          },
        },
      },
    },
    []
  );
  assert(falsy.workflow["1"]?.inputs?.hold === false, "a false default is sent");
  assert(falsy.workflow["1"]?.inputs?.seed === 0, "a zero default is sent");
  assert(falsy.workflow["1"]?.inputs?.fps === 24, "falsy defaults do not clear fps");
  const noDefault = readiness.checkComfyReadiness(
    { "4": { class_type: "CreateVideo", inputs: { fps: 24 }, _meta: { title: "Create Video" } } },
    { CreateVideo: { input: { required: { mystery: ["STRING", {}] } } } },
    []
  );
  assert(noDefault.blocksQueue && noDefault.inputBlocks.length === 1, "a required input with no default blocks");
  assert(/CreateVideo/.test(noDefault.inputBlocks[0]?.nextStep || ""), "the block names the node");
  assert(/mystery/.test(noDefault.inputBlocks[0]?.nextStep || ""), "the block names the input");
  assert(/not queued/.test(noDefault.inputBlocks[0]?.nextStep || ""), "the block says the shot is not queued");
  assert(!/https?:\/\//.test(noDefault.inputBlocks[0]?.nextStep || ""), "the block does not print a URL");
  const unchanged = readiness.fillMissingRequiredInputs(flfApi, null, []);
  assert(
    !Object.values(unchanged.workflow).some(
      (node) => node.class_type === "CreateVideo" && Object.prototype.hasOwnProperty.call(node.inputs || {}, "chroma_subsampling")
    ),
    "no object_info means the graph is not filled"
  );
  const publicCheck = readiness.toPublicCheck(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "settings",
      timedOut: false,
      httpStatus: 200,
      detail: "",
      workflows: newerChecks,
    })
  );
  const leaked = publicCheck as typeof publicCheck & { objectInfo?: unknown };
  leaked.objectInfo = { authorization: secret };
  const stripped = readiness.toPublicCheck(leaked);
  assert(!("objectInfo" in stripped), "the UI payload drops object_info");
  assert(!JSON.stringify(stripped).includes(secret), "the UI payload does not include an auth value");
  const newerTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: 200,
      detail: "",
      workflows: newerChecks,
    })
  );
  assert(/Result: pass/.test(newerTable), "a fillable input does not fail comfy:check");
  assert(/chroma_subsampling/.test(newerTable), "comfy:check shows the omitted input");
  assert(/auto, 444, 422, 420/.test(newerTable), "comfy:check shows the allowed values");
  assert(/CreateVideo/.test(newerTable), "comfy:check names the node");
  const findingLines = newerTable.split("\n").filter((line) => line.includes("chroma_subsampling"));
  assert(findingLines.length > 0 && findingLines.every((line) => !/https?:/.test(line)), "the finding line has no URL");

  const before = storage.getSettings();
  const prevTimeout = process.env.STAR_DUST_COMFY_OBJECT_INFO_MS;
  const prevBase = process.env.COMFYUI_BASE_URL;
  const prevAuth = process.env.COMFYUI_AUTH_HEADER;
  delete process.env.COMFYUI_BASE_URL;
  delete process.env.COMFYUI_AUTH_HEADER;

  function serve(handler: http.RequestListener): Promise<{ url: string; close: () => Promise<void> }> {
    const server = http.createServer(handler);
    const sockets = new Set<import("net").Socket>();
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    return new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const address = server.address();
        const port = typeof address === "object" && address ? address.port : 0;
        resolve({
          url: `http://127.0.0.1:${port}`,
          close: () =>
            new Promise((done) => {
              for (const socket of sockets) socket.destroy();
              server.close(() => done());
            }),
        });
      });
    });
  }

  const servers: Array<{ close: () => Promise<void> }> = [];
  try {
    assert((await comfy.guardComfyWorkflows([])) === null, "nothing to queue does not call the server");
    storage.saveSettings({ provider: "mock" });
    assert(
      (await import("../src/lib/render")).comfyWorkflowsBeforeRenderAll(SAMPLE_PROJECT_ID).length === 0,
      "Mock does not ask for a ComfyUI workflow"
    );

    let sawAuth = "";
    const ready = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (typeof req.headers.authorization === "string") sawAuth = req.headers.authorization;
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(fixture));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(ready);
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: ready.url, comfyuiWorkflow: "wan-flf" });
    assert(
      (await comfy.guardComfyWorkflows(["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"])) === null,
      "a ready server does not block"
    );

    const broken = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(missingNodeInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(broken);
    storage.saveSettings({ comfyuiBaseUrl: broken.url });
    const blocked = await comfy.guardComfyWorkflows(["wan-flf"]);
    assert(blocked?.status === 400, "missing node refuses the queue");
    assert(/WanFirstLastFrameToVideo/.test(blocked?.error || ""), "the refusal names the node");
    assert(/was not queued/.test(blocked?.error || ""), "the refusal says the render was not queued");
    assert(/Update ComfyUI/.test(blocked?.error || ""), "the refusal says to update ComfyUI");
    assert(!blocked?.error?.includes(secret), "the refusal does not print a secret");

    const denied = await serve((_req, res) => {
      res.writeHead(401, { "Content-Type": "text/plain" });
      res.end(`token ${secret}`);
    });
    servers.push(denied);
    storage.saveSettings({ comfyuiBaseUrl: denied.url });
    const authBlock = await comfy.guardComfyWorkflows(["svd"]);
    assert(/HTTP 401/.test(authBlock?.error || ""), `401 message: ${authBlock?.error}`);
    assert(/COMFYUI_AUTH_HEADER/.test(authBlock?.error || ""), "401 names the env var");
    assert(!authBlock?.error?.includes(secret), "401 does not echo the header value");
    assert(/was not queued/.test(authBlock?.error || ""), "401 does not queue");

    process.env.STAR_DUST_COMFY_OBJECT_INFO_MS = "400";
    const hanging = await serve((_req, res) => {
      void res;
    });
    servers.push(hanging);
    storage.saveSettings({ comfyuiBaseUrl: hanging.url });
    const started = Date.now();
    const hung = await comfy.guardComfyWorkflows(["svd"]);
    const elapsed = Date.now() - started;
    assert(elapsed < 5000, `object_info hang took ${elapsed}ms`);
    assert(/did not answer GET \/api\/object_info/.test(hung?.error || ""), `hang message: ${hung?.error}`);
    assert(/was not queued/.test(hung?.error || ""), "a hang does not queue");
    delete process.env.STAR_DUST_COMFY_OBJECT_INFO_MS;

    const shot = storage.listShots(SAMPLE_PROJECT_ID)[0];
    assert(shot?.startImagePath, "sample shot has a still");
    const missingSvd = JSON.parse(JSON.stringify(fixture)) as Record<string, unknown>;
    delete missingSvd.SVD_img2vid_Conditioning;
    let posted = false;
    const worker = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(missingSvd));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        posted = true;
        req.resume();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "should-not-queue" }));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(worker);
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: worker.url, comfyuiWorkflow: "svd" });
    const queued = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "comfyui",
      imagePath: shot.startImagePath!,
      modelName: info.COMFY_MODEL_NAME,
      status: "queued",
    });
    await comfy.runComfyuiGenerate(queued.id).catch(() => undefined);
    const failedJob = storage.getJob(queued.id);
    assert(failedJob?.status === "failed", `missing node job status ${failedJob?.status}`);
    assert(failedJob?.status !== "running", "missing node job is not left running");
    assert(!posted, "a missing node is not posted to /api/prompt");
    assert(/SVD_img2vid_Conditioning/.test(failedJob?.error || ""), `job error: ${failedJob?.error}`);
    assert(/not left running/.test(failedJob?.error || ""), "the job says it was not left running");

    const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
    const cliEnv = { ...process.env };
    delete cliEnv.COMFYUI_BASE_URL;
    delete cliEnv.COMFYUI_AUTH_HEADER;
    delete cliEnv.STAR_DUST_COMFY_OBJECT_INFO_MS;
    const runCli = (args: string[], env: NodeJS.ProcessEnv) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
        const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], { cwd: process.cwd(), env });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => {
          stdout += String(chunk);
        });
        child.stderr.on("data", (chunk) => {
          stderr += String(chunk);
        });
        child.on("error", reject);
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
    const passCli = await runCli(
      ["--url", ready.url, "--workflow", "wan22-14b-flf2v"],
      { ...cliEnv, COMFYUI_AUTH_HEADER: secret }
    );
    assert(passCli.status === 0, `comfy:check pass failed\n${passCli.stdout}\n${passCli.stderr}`);
    assert(/Result: pass/.test(passCli.stdout || ""), "the table says pass");
    assert(/Wan 2\.2 14B FLF2V/.test(passCli.stdout || ""), "the table names the workflow");
    assert(/does not promise quality/.test(passCli.stdout || ""), "the table keeps the honesty line");
    assert(!(passCli.stdout || "").includes(secret) && !(passCli.stderr || "").includes(secret), "comfy:check does not print the auth header");
    assert(sawAuth === secret, "comfy:check sends the auth header");
    const ltx25Cli = await runCli(["--url", ready.url, "--workflow", "ltx25-i2v"], cliEnv);
    assert(ltx25Cli.status === 0, `comfy:check LTX-2.5 failed\n${ltx25Cli.stdout}\n${ltx25Cli.stderr}`);
    assert(/LTX-2\.5/.test(ltx25Cli.stdout || ""), "the table names LTX-2.5");
    assert(/Result: pass/.test(ltx25Cli.stdout || ""), "LTX-2.5 comfy:check passes the fixture");
    const h3Cli = await runCli(["--url", ready.url, "--workflow", "minimax-h3-i2v"], cliEnv);
    assert(h3Cli.status === 0, `comfy:check MiniMax H3 failed\n${h3Cli.stdout}\n${h3Cli.stderr}`);
    assert(/MiniMax H3/.test(h3Cli.stdout || ""), "the table names MiniMax H3");
    assert(/Result: pass/.test(h3Cli.stdout || ""), "MiniMax H3 comfy:check passes the fixture");

    const failCli = await runCli(["--url", broken.url, "--workflow", "wan22-14b-flf2v"], cliEnv);
    assert(failCli.status !== 0, "comfy:check exits non-zero on a missing node");
    assert(/Result: fail/.test(failCli.stdout || ""), "the table says fail");
    assert(/models\/diffusion_models|Update ComfyUI/.test(failCli.stdout || ""), "the table includes a next step");
    assert(!(failCli.stdout || "").includes(secret), "the failing table does not print a secret");

    const downCli = await runCli(["--url", hanging.url], { ...cliEnv, STAR_DUST_COMFY_OBJECT_INFO_MS: "400" });
    assert(downCli.status !== 0, "comfy:check exits non-zero when the server does not answer");
    assert(/did not answer GET \/api\/object_info/.test(downCli.stdout || ""), `cli hang:\n${downCli.stdout}\n${downCli.stderr}`);

    const chromaServer = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(newer));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(chromaServer);
    const chromaCli = await runCli(["--url", chromaServer.url, "--workflow", "wan22-14b-flf2v"], {
      ...cliEnv,
      COMFYUI_AUTH_HEADER: secret,
    });
    assert(chromaCli.status === 0, `comfy:check on a newer server failed\n${chromaCli.stdout}\n${chromaCli.stderr}`);
    assert(/chroma_subsampling/.test(chromaCli.stdout || ""), "npm run comfy:check shows chroma_subsampling");
    assert(/auto, 444, 422, 420/.test(chromaCli.stdout || ""), "npm run comfy:check shows the allowed values");
    assert(/CreateVideo/.test(chromaCli.stdout || ""), "npm run comfy:check names CreateVideo");
    assert(/Result: pass/.test(chromaCli.stdout || ""), "a fillable input does not fail the command");
    assert(!(chromaCli.stdout || "").includes(secret) && !(chromaCli.stderr || "").includes(secret), "the finding does not print the auth header");
    const chromaLines = (chromaCli.stdout || "").split("\n").filter((line) => line.includes("chroma_subsampling"));
    assert(chromaLines.length > 0 && chromaLines.every((line) => !line.includes(chromaServer.url)), "the finding does not print the server URL");

    const bare = structuredClone(newer) as {
      CreateVideo: { input: { required: Record<string, unknown> } };
    };
    bare.CreateVideo.input.required.mystery = ["STRING", {}];
    let mysteryPosted = false;
    const mysteryServer = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(bare));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        mysteryPosted = true;
        req.resume();
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "should-not-queue" }));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(mysteryServer);
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: mysteryServer.url, comfyuiWorkflow: "ltx" });
    const mysteryGuard = await comfy.guardComfyWorkflows(["ltx"]);
    assert(mysteryGuard?.status === 400, "an input with no safe value refuses the queue");
    assert(/CreateVideo/.test(mysteryGuard?.error || "") && /mystery/.test(mysteryGuard?.error || ""), "the refusal names the node and input");
    assert(/was not queued/.test(mysteryGuard?.error || ""), "the refusal says the render was not queued");
    assert(!mysteryGuard?.error?.includes(mysteryServer.url), "the refusal does not print the server URL");
    assert(!mysteryGuard?.error?.includes(secret), "the refusal does not print a secret");
    const mysteryJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "comfyui",
      imagePath: shot.startImagePath!,
      modelName: info.LTX_MODEL_NAME,
      status: "queued",
    });
    await comfy.runComfyuiGenerate(mysteryJob.id).catch(() => undefined);
    const mysteryFailed = storage.getJob(mysteryJob.id);
    assert(mysteryFailed?.status === "failed" && mysteryFailed.status !== "running", "an unfilled required input is not left running");
    assert(!mysteryPosted, "an unfilled required input is not posted to /api/prompt");
    assert(/CreateVideo/.test(mysteryFailed?.error || "") && /mystery/.test(mysteryFailed?.error || ""), `job error: ${mysteryFailed?.error}`);
    assert(/not left running/.test(mysteryFailed?.error || ""), "the job says it was not left running");

    const mp4 = fs.readFileSync(tinyMp4());
    let postedPrompt = "";
    const fillServer = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(newer));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "filled-start.png", subfolder: "", type: "input" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          postedPrompt = body;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "filled-1", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/history/filled-1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "filled-1": {
              status: { status_str: "success", completed: true },
              outputs: { "22": { images: [{ filename: "filled.mp4", subfolder: "", type: "output" }] } },
            },
          })
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(fillServer);
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: fillServer.url, comfyuiWorkflow: "ltx" });
    const ltxMod = await import("../src/lib/ltx");
    const fillJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "comfyui",
      imagePath: shot.startImagePath!,
      modelName: info.LTX_MODEL_NAME,
      durationSec: 2,
      status: "queued",
    });
    await comfy.runComfyuiGenerate(fillJob.id);
    const fillDone = storage.getJob(fillJob.id);
    assert(fillDone?.status === "completed", `chroma fill job: ${fillDone?.status} ${fillDone?.error}`);
    const fillPosted = JSON.parse(postedPrompt) as {
      prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
    };
    const fillNodes = Object.values(fillPosted.prompt || {});
    const fillVideo = fillNodes.find((node) => node.class_type === "CreateVideo");
    assert(fillVideo?.inputs?.chroma_subsampling === "auto", "the queued prompt sends auto");
    assert(fillVideo?.inputs?.fps === ltxMod.LTX_FPS, "the queued prompt keeps the fps Star Dust set");
    assert(Array.isArray(fillVideo?.inputs?.images), "the queued prompt keeps the images link");
    assert(
      !Object.prototype.hasOwnProperty.call(fillVideo?.inputs || {}, "audio"),
      "the queued prompt does not add the optional audio input"
    );
    assert(
      fillNodes.some((node) => node.class_type === "LoadImage" && node.inputs?.image === "filled-start.png"),
      "the queued prompt keeps the uploaded image name"
    );
    assert(!postedPrompt.includes(secret), "the queued prompt does not include the auth header");

    postedPrompt = "";
    const heardJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "comfyui",
      imagePath: shot.startImagePath!,
      modelName: info.comfyModelName("ltx", true, true),
      durationSec: 10,
      status: "queued",
    });
    await comfy.runComfyuiGenerate(heardJob.id);
    const heardDone = storage.getJob(heardJob.id);
    assert(heardDone?.status === "completed", `generated audio job: ${heardDone?.status} ${heardDone?.error}`);
    const heardPosted = JSON.parse(postedPrompt) as {
      prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
    };
    const heardNodes = Object.values(heardPosted.prompt || {});
    const heardDecode = heardNodes.find((node) => node.class_type === "LTXVAudioVAEDecode");
    const heardVideo = heardNodes.find((node) => node.class_type === "CreateVideo");
    const heardLatent = heardNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
    assert(heardDecode && Array.isArray(heardDecode.inputs?.samples) && heardDecode.inputs.samples[1] === 1, "the queued LTX graph decodes audio");
    assert(Array.isArray(heardVideo?.inputs?.audio), "the queued LTX graph passes audio to CreateVideo");
    assert(heardLatent?.inputs?.length === ltxMod.ltxFrameCount(10, true), "low memory still caps frames when audio is on");
    assert(heardVideo?.inputs?.chroma_subsampling === "auto", "generated audio still fills the required video input");

    const noDecodeInfo = JSON.parse(JSON.stringify(newer)) as Record<string, unknown>;
    delete noDecodeInfo.LTXVAudioVAEDecode;
    let quietPosted = "";
    const quietServer = await serve((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(noDecodeInfo));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "quiet-start.png", subfolder: "", type: "input" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          quietPosted = body;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "quiet-1", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/history/quiet-1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "quiet-1": {
              status: { status_str: "success", completed: true },
              outputs: { "22": { images: [{ filename: "quiet.mp4", subfolder: "", type: "output" }] } },
            },
          })
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    servers.push(quietServer);
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: quietServer.url, comfyuiWorkflow: "ltx" });
    const quietJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "comfyui",
      imagePath: shot.startImagePath!,
      modelName: info.comfyModelName("ltx", false, true),
      durationSec: 2,
      status: "queued",
    });
    await comfy.runComfyuiGenerate(quietJob.id);
    const quietDone = storage.getJob(quietJob.id);
    assert(quietDone?.status === "completed", `missing decode node still finishes: ${quietDone?.status} ${quietDone?.error}`);
    const quietNodes = Object.values(
      (JSON.parse(quietPosted) as { prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown> }> }).prompt || {}
    );
    assert(!quietNodes.some((node) => node.class_type === "LTXVAudioVAEDecode"), "a missing decode node leaves the graph silent");
    const quietVideo = quietNodes.find((node) => node.class_type === "CreateVideo");
    assert(!Object.prototype.hasOwnProperty.call(quietVideo?.inputs || {}, "audio"), "the silent fallback does not set CreateVideo.audio");
  } finally {
    if (prevTimeout === undefined) delete process.env.STAR_DUST_COMFY_OBJECT_INFO_MS;
    else process.env.STAR_DUST_COMFY_OBJECT_INFO_MS = prevTimeout;
    if (prevBase === undefined) delete process.env.COMFYUI_BASE_URL;
    else process.env.COMFYUI_BASE_URL = prevBase;
    if (prevAuth === undefined) delete process.env.COMFYUI_AUTH_HEADER;
    else process.env.COMFYUI_AUTH_HEADER = prevAuth;
    storage.saveSettings({
      provider: before.provider,
      comfyuiBaseUrl: before.comfyuiBaseUrl,
      comfyuiWorkflow: before.comfyuiWorkflow,
    });
    for (const server of servers) await server.close();
  }
}

async function checkBrokenClips() {
  const clip = await import("../src/lib/clip-check");
  const storage = await import("../src/lib/storage");
  const mock = await import("../src/lib/providers/mock");
  const stitch = await import("../src/lib/stitch");
  const edit = await import("../src/lib/edit-export");
  const { CLIP_CHECK_HONESTY } = await import("../src/lib/types");
  assert(/does not promise picture quality/.test(CLIP_CHECK_HONESTY), "clip check does not promise quality");
  assert(/character lock/.test(CLIP_CHECK_HONESTY), "clip check keeps character lock out");
  assert(/lip-sync/.test(CLIP_CHECK_HONESTY) && /long film/.test(CLIP_CHECK_HONESTY), "clip check keeps lip-sync and long film out");
  assert(clip.BLACK_FRAME_FRACTION >= 0.95, "black detection stays at nearly all frames");
  assert(clip.BLACK_YAVG_MAX <= 18 && clip.BLACK_YMAX_MAX <= 20, "black stays at black level, not a dark picture");
  assert(clip.BLACK_RUN_MIN_SEC === 0.5 && clip.BLACK_RUN_MIN_FRAMES === 12, "a flat-black run uses 0.5s or 12 frames, whichever is shorter");
  assert(clip.blackRunBarFrames(96, 24) === 12, "at 24 fps the bar is 12 frames");
  assert(clip.blackRunBarFrames(80, 8) === 4, "at 8 fps 0.5 seconds is the shorter bar");
  assert(clip.blackRunBarFrames(120, 60) === 12, "at 60 fps 12 frames is the shorter bar");
  assert(clip.blackRunBarFrames(10, 24) > 10, "a clip shorter than the bar stays on the 95% check");
  assert(/17618/.test(clip.LTX_BLACK_OPENING_NOTE) && /not a certainty/.test(clip.LTX_BLACK_OPENING_NOTE), "the LTX note names the issue as one possible cause");
  assert(clip.FROZEN_MEAN_YDIF_MAX <= 0.02 && clip.FROZEN_MAX_YDIF_MAX <= 0.04, "motion stays under a slow pan");
  assert(clip.COMFY_BLACK_FRAME_HINTS.length === 4, "ComfyUI hints stay in one order");
  assert(/--use-sage-attention/.test(clip.COMFY_BLACK_FRAME_HINTS[0]) && /fp16_accumulation/.test(clip.COMFY_BLACK_FRAME_HINTS[0]), "hint 1 is the launch flags");
  assert(/--fp32-vae/.test(clip.COMFY_BLACK_FRAME_HINTS[1]), "hint 2 is the fp16 VAE");
  assert(/wan2\.2_vae/.test(clip.COMFY_BLACK_FRAME_HINTS[2]) && /wan_2\.1_vae/.test(clip.COMFY_BLACK_FRAME_HINTS[2]), "hint 3 is the VAE pair");
  assert(/VAE Decode \(Tiled\)/.test(clip.COMFY_BLACK_FRAME_HINTS[3]), "hint 4 is VAE Decode Tiled");

  const dir = fs.mkdtempSync(path.join(dataDir, "clip-check-"));
  const harbor = path.join(process.cwd(), "samples", "harbor-dusk.png");
  const black = path.join(dir, "black.mp4");
  const frozen = path.join(dir, "frozen.mp4");
  const slow = path.join(dir, "slow.mp4");
  const darkMove = path.join(dir, "dark-move.mp4");
  const darkStill = path.join(dir, "dark-still.mp4");
  const mostly = path.join(dir, "mostly-black.mp4");
  const partly = path.join(dir, "partly-black.mp4");
  runFfmpegSync(["-y", "-f", "lavfi", "-i", "color=c=black:s=160x90:r=24:d=0.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", black]);
  runFfmpegSync([
    "-y",
    "-loop",
    "1",
    "-i",
    harbor,
    "-vf",
    "scale=160:90:force_original_aspect_ratio=increase,crop=160:90,fps=24,format=yuv420p",
    "-t",
    "0.5",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    frozen,
  ]);
  runFfmpegSync([
    "-y",
    "-loop",
    "1",
    "-i",
    harbor,
    "-vf",
    "scale=320:180:force_original_aspect_ratio=increase,crop=320:180,zoompan=z='1.02':x='(iw-iw/zoom)*on/96':y='(ih-ih/zoom)/2':d=96:s=160x90:fps=24,format=yuv420p",
    "-t",
    "4",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    slow,
  ]);
  runFfmpegSync([
    "-y",
    "-loop",
    "1",
    "-i",
    harbor,
    "-vf",
    "scale=160:90:force_original_aspect_ratio=increase,crop=160:90,eq=brightness=-0.35:saturation=0.4,zoompan=z='min(1+(1.15-1)*on/48,1.15)':x='(iw-iw/zoom)/2':y='(ih-ih/zoom)/2':d=48:s=160x90:fps=24,format=yuv420p",
    "-t",
    "2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    darkMove,
  ]);
  runFfmpegSync([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x303030:s=160x90:r=24:d=0.5",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    darkStill,
  ]);
  concatColors(mostly, [
    { color: "black", frames: 19 },
    { color: "red", frames: 1 },
  ]);
  concatColors(partly, [
    { color: "black", frames: 18 },
    { color: "red", frames: 2 },
  ]);
  const opening = path.join(dir, "opening.mp4");
  const ending = path.join(dir, "ending.mp4");
  const middle = path.join(dir, "middle.mp4");
  const bothEnds = path.join(dir, "both-ends.mp4");
  const shortOpen = path.join(dir, "short-open.mp4");
  const barOpen = path.join(dir, "bar-open.mp4");
  const lowOpen = path.join(dir, "low-open.mp4");
  const fade = path.join(dir, "fade.mp4");
  const darkHighlight = path.join(dir, "dark-highlight.mp4");
  concatColors(opening, [
    { color: "black", frames: 36 },
    { color: "red", frames: 48 },
  ]);
  concatColors(ending, [
    { color: "red", frames: 48 },
    { color: "black", frames: 36 },
  ]);
  concatColors(middle, [
    { color: "red", frames: 24 },
    { color: "black", frames: 36 },
    { color: "red", frames: 24 },
  ]);
  concatColors(bothEnds, [
    { color: "black", frames: 36 },
    { color: "red", frames: 48 },
    { color: "black", frames: 36 },
  ]);
  concatColors(shortOpen, [
    { color: "black", frames: 7 },
    { color: "red", frames: 48 },
  ]);
  concatColors(barOpen, [
    { color: "black", frames: 12 },
    { color: "red", frames: 48 },
  ]);
  concatColors(
    lowOpen,
    [
      { color: "black", frames: 4 },
      { color: "red", frames: 20 },
    ],
    8
  );
  runFfmpegSync([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=160x90:r=24:d=2",
    "-vf",
    "fade=t=in:st=0:d=0.3,format=yuv420p",
    "-c:v",
    "libx264",
    "-qp",
    "0",
    "-pix_fmt",
    "yuv420p",
    fade,
  ]);
  runFfmpegSync([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "color=c=0x181820:s=160x90:r=24:d=2",
    "-vf",
    "drawbox=x=12:y=24:w=20:h=20:color=white:t=fill,fade=t=in:st=0:d=1,format=yuv420p",
    "-c:v",
    "libx264",
    "-qp",
    "0",
    "-pix_fmt",
    "yuv420p",
    darkHighlight,
  ]);

  const prevCi = process.env.CI;
  try {
    process.env.CI = "true";
    const suppressed = clip.inspectClipFile(black, { provider: "mock" });
    assert(!suppressed.flagged && suppressed.status === "", "Mock in CI is not flagged");
    assert(suppressed.blackFraction >= 0.95 && suppressed.frames >= 4, "Mock in CI is still measured");
    delete process.env.CI;
    const open = clip.inspectClipFile(black, { provider: "mock" });
    assert(open.flagged && open.black, `Mock outside CI flags a black clip (${open.blackFraction})`);
    const comfyBlack = clip.inspectClipFile(black, { provider: "comfyui" });
    assert(comfyBlack.flagged && comfyBlack.black && comfyBlack.blackRuns.length === 0, "ComfyUI flags a black clip");
    assert(comfyBlack.hints.length === 4, "ComfyUI shows the four hints");
    assert(!/17618/.test(comfyBlack.status), "an all-black clip does not cite the LTX opening issue");
    assert(comfyBlack.hints[0] === clip.COMFY_BLACK_FRAME_HINTS[0], "hints stay in order");
    assert(/not a promise/.test(comfyBlack.status), "the status does not promise the cause");
    assert(!/api[_ ]?key/i.test(comfyBlack.status), "the status names no key");
    const falBlack = clip.inspectClipFile(black, { provider: "fal" });
    assert(falBlack.flagged && falBlack.hints.length === 0, "fal has no ComfyUI hints");
  } finally {
    if (prevCi == null) process.env.CI = "true";
    else process.env.CI = prevCi;
  }

  const frozenCheck = clip.inspectClipFile(frozen, { provider: "comfyui" });
  assert(frozenCheck.flagged && frozenCheck.frozen && !frozenCheck.black, `a still is no motion, not black (${frozenCheck.meanMotion})`);
  assert(/does not move/.test(frozenCheck.status), "the frozen status is plain");
  const slowCheck = clip.inspectClipFile(slow, { provider: "comfyui" });
  assert(!slowCheck.flagged, `a slow pan is not flagged (mean ${slowCheck.meanMotion}, black ${slowCheck.blackFraction})`);
  const darkMoveCheck = clip.inspectClipFile(darkMove, { provider: "comfyui" });
  assert(!darkMoveCheck.flagged, `a dark moving shot is not flagged (black ${darkMoveCheck.blackFraction}, mean ${darkMoveCheck.meanMotion})`);
  const darkStillCheck = clip.inspectClipFile(darkStill, { provider: "comfyui" });
  assert(darkStillCheck.flagged && darkStillCheck.frozen && !darkStillCheck.black, "a dark gray still is no motion, not black");
  const mostlyCheck = clip.inspectClipFile(mostly, { provider: "replicate" });
  assert(mostlyCheck.flagged && mostlyCheck.black && mostlyCheck.blackRuns.length === 0, `19 of 20 black frames is nearly all black (${mostlyCheck.blackFraction})`);
  assert(clip.clipFlagLabel(mostlyCheck) === "nearly all black", clip.clipFlagLabel(mostlyCheck));
  const partlyCheck = clip.inspectClipFile(partly, { provider: "replicate" });
  assert(!partlyCheck.black && partlyCheck.blackFraction < clip.BLACK_FRAME_FRACTION, `18 of 20 is not nearly all black (${partlyCheck.blackFraction})`);
  assert(partlyCheck.flagged && partlyCheck.blackRuns.length === 1 && partlyCheck.blackRuns[0].frames === 18, "18 flat-black frames at the start is a black opening");
  assert(clip.clipFlagLabel(partlyCheck) === "black opening 0.75 s (18 frames)", clip.clipFlagLabel(partlyCheck));
  assert(!clip.inspectClipFile(path.join(dir, "missing.mp4"), { provider: "comfyui" }).flagged, "an unreadable file is not flagged");

  const info = await import("../src/lib/provider-info");
  const openingCheck = clip.inspectClipFile(opening, { provider: "comfyui", modelName: info.LTX_MODEL_NAME });
  assert(openingCheck.flagged && !openingCheck.black && !openingCheck.frozen, `1.5s of black then colour is an opening (${openingCheck.blackFraction})`);
  assert(openingCheck.blackRuns.length === 1 && openingCheck.blackRuns[0].frames === 36, "the opening is 36 frames");
  assert(openingCheck.blackRuns[0].sec === 1.5, `the opening is 1.5 seconds (${openingCheck.blackRuns[0].sec})`);
  assert(/The first 1\.5 s \(36 frames\) are flat black/.test(openingCheck.status), openingCheck.status);
  assert(/render the shot again/.test(openingCheck.status), "the note names a new take");
  assert(/start-frame trim drops at most 4 frames/.test(openingCheck.status) && /does not remove this run/.test(openingCheck.status), openingCheck.status);
  assert(openingCheck.status.endsWith(clip.LTX_BLACK_OPENING_NOTE), "LTX-2.3 names issue 17618 as one possible cause");
  assert(openingCheck.hints.length === 0, "a black opening does not use the Wan hint list");
  assert(!/api[_ ]?key/i.test(openingCheck.status), "the opening note names no key");
  const ltx25Opening = clip.inspectClipFile(opening, { provider: "comfyui", modelName: info.LTX25_MODEL_NAME });
  assert(ltx25Opening.status.endsWith(clip.LTX_BLACK_OPENING_NOTE), "LTX-2.5 names the same possible cause");
  const wanOpening = clip.inspectClipFile(opening, { provider: "comfyui", modelName: info.WAN_MODEL_NAME });
  assert(wanOpening.flagged && wanOpening.hints.length === 0 && !/17618/.test(wanOpening.status), "a Wan opening does not cite the LTX issue");
  const falOpening = clip.inspectClipFile(opening, { provider: "fal" });
  assert(falOpening.flagged && falOpening.hints.length === 0 && !/17618/.test(falOpening.status), "fal flags the run with no ComfyUI note");
  assert(clip.clipFlagLabel(falOpening) === "black opening 1.5 s (36 frames)", clip.clipFlagLabel(falOpening));
  const endingCheck = clip.inspectClipFile(ending, { provider: "comfyui", modelName: info.LTX_MODEL_NAME });
  assert(endingCheck.flagged && !endingCheck.black && endingCheck.blackRuns[0]?.startFrame === 48, "a trailing run is flagged");
  assert(clip.clipFlagLabel(endingCheck) === "black ending 1.5 s (36 frames)", clip.clipFlagLabel(endingCheck));
  assert(!/17618|start-frame trim/.test(endingCheck.status), endingCheck.status);
  const middleCheck = clip.inspectClipFile(middle, { provider: "replicate" });
  assert(!middleCheck.black && clip.clipFlagLabel(middleCheck) === "black run 1.5 s (36 frames) at frame 25", clip.clipFlagLabel(middleCheck));
  assert(/starting at frame 25/.test(middleCheck.status) && !/start-frame trim/.test(middleCheck.status), middleCheck.status);
  const bothCheck = clip.inspectClipFile(bothEnds, { provider: "fal" });
  assert(clip.clipFlagLabel(bothCheck) === "black opening 1.5 s (36 frames), black ending 1.5 s (36 frames)", clip.clipFlagLabel(bothCheck));
  assert(/The first 1\.5 s \(36 frames\) are flat black, and the last 1\.5 s \(36 frames\) are flat black/.test(bothCheck.status), bothCheck.status);
  const shortCheck = clip.inspectClipFile(shortOpen, { provider: "comfyui", modelName: info.LTX_MODEL_NAME });
  assert(!shortCheck.flagged && shortCheck.blackRuns.length === 0, `7 black frames is under the bar (${shortCheck.frames} frames)`);
  const barCheck = clip.inspectClipFile(barOpen, { provider: "replicate" });
  assert(barCheck.flagged && !barCheck.black && clip.clipFlagLabel(barCheck) === "black opening 0.5 s (12 frames)", clip.clipFlagLabel(barCheck));
  const lowCheck = clip.inspectClipFile(lowOpen, { provider: "fal" });
  assert(lowCheck.flagged && lowCheck.blackRuns[0]?.frames === 4 && lowCheck.blackRuns[0]?.sec === 0.5, `4 frames at 8 fps is 0.5s (${lowCheck.blackRuns[0]?.sec})`);
  assert(/can drop those frames/.test(lowCheck.status) && !/does not remove this run/.test(lowCheck.status), lowCheck.status);
  const fadeCheck = clip.inspectClipFile(fade, { provider: "comfyui", modelName: info.LTX_MODEL_NAME });
  assert(!fadeCheck.flagged && fadeCheck.blackRuns.length === 0, `a 0.3s fade from black is not flagged (black ${fadeCheck.blackFraction}, frozen ${fadeCheck.frozen})`);
  assert(!/17618/.test(fadeCheck.status), "a short fade does not cite the LTX issue");
  const darkHighlightCheck = clip.inspectClipFile(darkHighlight, { provider: "comfyui", modelName: info.LTX25_MODEL_NAME });
  assert(!darkHighlightCheck.flagged, `a one-second fade on a dark scene with a highlight is not flagged (black ${darkHighlightCheck.blackFraction}, frozen ${darkHighlightCheck.frozen}, mean ${darkHighlightCheck.meanMotion})`);
  assert(darkHighlightCheck.blackFraction < 0.2, "the highlight leaves flat black quickly");
  process.env.CI = "true";
  const mockOpening = clip.inspectClipFile(opening, { provider: "mock" });
  assert(!mockOpening.flagged && mockOpening.blackRuns.length === 0 && mockOpening.blackFraction > 0.3, "Mock in CI measures a black opening and does not flag it");

  const project = storage.createProject("Broken clip");
  const still = storage.saveUpload(project.id, "harbor.png", fs.readFileSync(harbor));
  const goodShot = storage.createShot({
    projectId: project.id,
    prompt: "Harbor dusk, slow.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: still,
  });
  const badShot = storage.createShot({
    projectId: project.id,
    prompt: "Broken black clip.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: still,
  });
  const goodJob = storage.createJob({
    projectId: project.id,
    shotId: goodShot.id,
    prompt: goodShot.prompt,
    presetId: goodShot.presetId,
    provider: "mock",
    imagePath: still,
    durationSec: 1,
    status: "queued",
  });
  await mock.runMockGenerate(goodJob.id);
  const goodDone = storage.getJob(goodJob.id);
  assert(goodDone?.status === "completed" && goodDone.clipCheck && !goodDone.clipCheck.flagged, "Harbor Mock is not flagged in CI");
  const badJob = storage.createJob({
    projectId: project.id,
    shotId: badShot.id,
    prompt: badShot.prompt,
    presetId: badShot.presetId,
    provider: "comfyui",
    imagePath: still,
    modelName: "ComfyUI Wan 2.2 TI2V-5B",
    durationSec: 1,
    status: "running",
  });
  const badOut = storage.absoluteOutputPath(project.id, `${badJob.id}.mp4`);
  fs.copyFileSync(black, badOut.abs);
  clip.finishRenderedClip(badJob.id, badOut.rel);
  const badDone = storage.getJob(badJob.id);
  assert(badDone?.status === "completed" && badDone.clipCheck?.flagged && badDone.clipCheck.hints.length === 4, "the ComfyUI hook flags the black file");
  const leftOut = await stitch.stitchProject(project.id);
  assert(leftOut.includedShotIds.length === 1 && leftOut.includedShotIds[0] === goodShot.id, "the stitch leaves the flagged clip out");
  assert(/flagged clip: all black/.test(leftOut.warning || ""), `warning names the clip: ${leftOut.warning}`);
  const packed = await edit.buildEditExport(project.id);
  const badManifest = packed.manifests.find((item) => item.shot === "SH020");
  const goodManifest = packed.manifests.find((item) => item.shot === "SH010");
  assert(goodManifest?.clipFlag == null, "a clean take has no clip flag");
  assert(badManifest?.clipFlag && /all black/.test(badManifest.clipFlag), "the edit manifest names the flagged clip");
  const included = clip.setClipIncludeAnyway(badJob.id, true);
  assert(included?.clipCheck?.includeAnyway, "include anyway is stored");
  const joined = await stitch.stitchProject(project.id);
  assert(joined.includedShotIds.includes(badShot.id) && joined.includedShotIds.includes(goodShot.id), "include anyway puts the clip in the stitch");
  assert(!/flagged clip/.test(joined.warning || ""), "an included clip is not listed as left out");

  const openingShot = storage.createShot({
    projectId: project.id,
    prompt: "Black opening then colour.",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: still,
  });
  const openingJob = storage.createJob({
    projectId: project.id,
    shotId: openingShot.id,
    prompt: openingShot.prompt,
    presetId: openingShot.presetId,
    provider: "comfyui",
    imagePath: still,
    modelName: info.LTX_MODEL_NAME,
    durationSec: 4,
    status: "running",
  });
  const openingOut = storage.absoluteOutputPath(project.id, `${openingJob.id}.mp4`);
  fs.copyFileSync(opening, openingOut.abs);
  clip.finishRenderedClip(openingJob.id, openingOut.rel);
  const openingDone = storage.getJob(openingJob.id);
  assert(openingDone?.status === "completed" && openingDone.clipCheck?.flagged && !openingDone.clipCheck.black, "the LTX hook stores the black opening");
  assert(openingDone.clipCheck.blackRuns[0]?.frames === 36 && openingDone.clipCheck.blackRuns[0]?.sec === 1.5, "the stored run keeps seconds and frames");
  assert(openingDone.clipCheck.status.includes(clip.LTX_BLACK_OPENING_NOTE), "the stored note names issue 17618");
  const heldOpening = await stitch.stitchProject(project.id);
  assert(!heldOpening.includedShotIds.includes(openingShot.id) && heldOpening.includedShotIds.includes(goodShot.id), "the stitch leaves the black opening out");
  assert(/flagged clip: black opening 1\.5 s \(36 frames\)/.test(heldOpening.warning || ""), heldOpening.warning || "");
  const packedOpening = await edit.buildEditExport(project.id);
  const openingManifest = packedOpening.manifests.find((item) => item.shot === "SH030");
  assert(openingManifest?.clipFlag === "black opening 1.5 s (36 frames)", openingManifest?.clipFlag || "");
  const opened = clip.setClipIncludeAnyway(openingJob.id, true);
  assert(opened?.clipCheck?.includeAnyway && opened.clipCheck.blackRuns[0]?.frames === 36, "include anyway keeps the run");
  const withOpening = await stitch.stitchProject(project.id);
  assert(withOpening.includedShotIds.includes(openingShot.id), "include anyway puts the opening in the stitch");
  assert(!/black opening/.test(withOpening.warning || ""), "an included opening is not listed as left out");
}

function wsServerText(text: string): Buffer {
  const payload = Buffer.from(text);
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload]);
  const header = Buffer.alloc(4);
  header[0] = 0x81;
  header[1] = 126;
  header.writeUInt16BE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function openServer(
  handler: http.RequestListener
): Promise<{ url: string; server: http.Server; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  const sockets = new Set<import("net").Socket>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        server,
        close: () =>
          new Promise((done) => {
            for (const socket of sockets) socket.destroy();
            server.close(() => done());
          }),
      });
    });
  });
}

async function checkComfyProgress() {
  const progress = await import("../src/lib/comfy-progress");
  const activity = await import("../src/lib/job-activity");
  const comfy = await import("../src/lib/providers/comfyui");
  const socketMod = await import("../src/lib/comfy-socket");
  const storage = await import("../src/lib/storage");
  const { SAMPLE_PROJECT_ID } = await import("../src/lib/types");

  assert(progress.formatElapsed(0) === "0s", "zero elapsed");
  assert(progress.formatElapsed(41_000) === "41s", "seconds elapsed");
  assert(progress.formatElapsed(60_000) === "1m 0s", "one minute");
  assert(progress.formatElapsed(3 * 60_000 + 41_000) === "3m 41s", "minutes and seconds");
  assert(progress.formatElapsed(3_600_000 + 2 * 60_000 + 3_000) === "1h 2m 3s", "hours");
  assert(progress.formatElapsed(-50) === "0s", "negative elapsed clamps");

  const frameBody = Buffer.from('{"type":"progress","data":{"value":1,"max":2}}');
  const frame = Buffer.concat([Buffer.from([0x81, frameBody.length]), frameBody]);
  const whole = socketMod.readWsFrames(frame);
  assert(whole.frames.length === 1 && whole.frames[0].payload.toString() === frameBody.toString(), "websocket text frame");
  assert(whole.rest.length === 0, "frame consumed");
  const partial = socketMod.readWsFrames(frame.subarray(0, 4));
  assert(partial.frames.length === 0 && partial.rest.length === 4, "partial frame waits");

  const nodes = progress.nodesFromWorkflow(comfy.loadWanFlfWorkflow());
  const ltxNodes = progress.nodesFromWorkflow(comfy.loadLtxWorkflow());
  let snap = progress.emptyComfySnapshot();
  snap = progress.applyComfyMessage(
    snap,
    { type: "progress", data: { value: 99, max: 100, prompt_id: "other-prompt", node: "12" } },
    "ours",
    nodes
  );
  assert(!snap.seenExecution && snap.step == null, "other prompt progress is ignored");
  snap = progress.applyComfyMessage(
    snap,
    { type: "executing", data: { node: "12", prompt_id: "other-prompt" } },
    "ours",
    nodes
  );
  assert(snap.phase === "running" && snap.stage == null, "other prompt executing is ignored");
  snap = progress.applyComfyMessage(
    snap,
    { type: "executing", data: { node: "12", prompt_id: "ours" } },
    "ours",
    nodes
  );
  assert(snap.phase === "sampling" && snap.stage === "stage 1", "high-noise sampler is stage 1");
  snap = progress.applyComfyMessage(
    snap,
    { type: "progress", data: { value: 3, max: 20, prompt_id: "ours", node: "12" } },
    "ours",
    nodes
  );
  assert(snap.step === 3 && snap.stepMax === 20, "our prompt step is kept");
  snap = progress.applyComfyMessage(
    snap,
    { type: "executing", data: { node: "13", prompt_id: "ours" } },
    "ours",
    nodes
  );
  snap = progress.applyComfyMessage(
    snap,
    { type: "progress", data: { value: 12, max: 20, prompt_id: "ours", node: "13" } },
    "ours",
    nodes
  );
  assert(snap.phase === "sampling" && snap.stage === "stage 2" && snap.step === 12, "low-noise sampler is stage 2");
  assert(
    progress.formatComfySnapshot(snap, "3m 41s") === "Sampling 12/20 · stage 2 · 3m 41s",
    "sampling line"
  );
  assert(progress.samplingPercent(snap) === 60, "sampling percent is the step ratio");
  snap = progress.applyComfyMessage(
    snap,
    { type: "progress", data: { value: 99, max: 100, prompt_id: "other-prompt", node: "12" } },
    "ours",
    nodes
  );
  assert(snap.step === 12 && snap.stage === "stage 2", "a later other prompt does not replace our step");
  snap = progress.applyComfyMessage(
    snap,
    {
      type: "progress_state",
      data: {
        prompt_id: "ours",
        nodes: {
          "13": { value: 8, max: 20, state: "running", prompt_id: "ours", real_node_id: "13" },
          "12": { value: 1, max: 20, state: "running", prompt_id: "other-prompt", node_id: "12" },
        },
      },
    },
    "ours",
    nodes
  );
  assert(snap.step === 8 && snap.stage === "stage 2", "progress_state keeps our prompt and skips the other");
  snap = progress.applyComfyMessage(
    snap,
    { type: "executing", data: { node: "14", prompt_id: "ours" } },
    "ours",
    nodes
  );
  snap = progress.applyComfyMessage(
    snap,
    { type: "progress", data: { value: 4, max: 8, prompt_id: "ours", node: "14" } },
    "ours",
    nodes
  );
  assert(snap.phase === "decoding" && snap.step == null, "decode stays decoding without a step counter");
  assert(progress.formatComfySnapshot(snap, "4m 2s") === "Decoding · 4m 2s", "decoding line");
  snap = progress.applyComfyMessage(
    snap,
    { type: "executing", data: { node: "3", prompt_id: "ours" } },
    "ours",
    nodes
  );
  assert(progress.formatComfySnapshot(snap, "12s") === "Load CLIP · 12s", "other nodes show their title");

  const swapped = {
    "2": { classType: "KSamplerAdvanced", title: "Low-noise sampler" },
    "9": { classType: "KSamplerAdvanced", title: "High-noise sampler" },
  };
  let ordered = progress.emptyComfySnapshot();
  ordered = progress.applyComfyMessage(
    ordered,
    { type: "executing", data: { node: "9", prompt_id: "ours" } },
    "ours",
    swapped
  );
  assert(ordered.stage === "stage 1", "high-noise is stage 1 even when it is the later node");
  ordered = progress.applyComfyMessage(
    ordered,
    { type: "executing", data: { node: "2", prompt_id: "ours" } },
    "ours",
    swapped
  );
  assert(ordered.stage === "stage 2", "low-noise is stage 2");

  const plain = {
    a: { classType: "KSampler", title: "First" },
    b: { classType: "KSampler", title: "Second" },
  };
  let plainSnap = progress.applyComfyMessage(
    progress.emptyComfySnapshot(),
    { type: "executing", data: { node: "b" } },
    "ours",
    plain
  );
  assert(plainSnap.stage === "stage 2", "sampler order is the stage when the title does not say");
  plainSnap = progress.applyComfyMessage(
    plainSnap,
    { type: "progress", data: { value: 1, max: 4, node: "b" } },
    "ours",
    plain
  );
  assert(plainSnap.step === 1, "a progress message with no prompt_id is kept on our socket");

  const ltxSampler = Object.entries(ltxNodes).find(([, node]) => node.classType === "SamplerCustomAdvanced");
  const ltxDecode = Object.entries(ltxNodes).find(([, node]) => node.classType === "VAEDecodeTiled");
  assert(ltxSampler && ltxDecode, "ltx graph has a sampler and a tiled decode");
  let ltxSnap = progress.applyComfyMessage(
    progress.emptyComfySnapshot(),
    { type: "progress", data: { value: 2, max: 8, prompt_id: "ours", node: ltxSampler?.[0] } },
    "ours",
    ltxNodes
  );
  assert(ltxSnap.phase === "sampling" && ltxSnap.stage == null, "one sampler has no stage");
  ltxSnap = progress.applyComfyMessage(
    ltxSnap,
    { type: "executing", data: { node: ltxDecode?.[0], prompt_id: "ours" } },
    "ours",
    ltxNodes
  );
  assert(progress.formatComfySnapshot(ltxSnap, "5s") === "Decoding · 5s", "tiled decode reads as decoding");

  const hidden = progress.applyComfyMessage(
    progress.emptyComfySnapshot(),
    { type: "executing", data: { node: "1", prompt_id: "ours" } },
    "ours",
    { "1": { classType: "http://secret.example/node", title: "http://secret.example/title" } }
  );
  assert(progress.formatComfySnapshot(hidden, "1s") === "1s", "a node label with a URL is not shown");

  const queueBody = {
    queue_running: [[0, "running-id"]],
    queue_pending: [[1, "first"], [2, "ours"], [3, "third"]],
  };
  const pending = progress.queuePlacement(queueBody, "ours");
  assert(pending?.where === "pending" && pending.position === 2, "queue position is 1-based");
  assert(progress.queuePlacement(queueBody, "running-id")?.where === "running", "running queue entry");
  assert(progress.queuePlacement(queueBody, "missing")?.where === "absent", "prompt not in the queue");
  assert(progress.queuePlacement(null, "ours") === null, "queue body that is not a queue");
  const queuedSnap = { ...progress.emptyComfySnapshot(), phase: "queued" as const, queuePosition: 2 };
  assert(
    progress.formatComfySnapshot(queuedSnap, "8s") === "Queued · position 2 · 8s",
    "queued line"
  );

  const started = 1_700_000_000_000;
  const mockId = "elapsed-only-mock";
  activity.noteRunStarted(mockId, started);
  const mockView = activity.presentJob(
    {
      id: mockId,
      projectId: "p",
      prompt: "p",
      presetId: "slow-zoom-in",
      provider: "mock",
      kind: "take",
      status: "running",
      imagePath: "x",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      inputKey: "same-key",
    },
    started + 221_000
  );
  assert(mockView.activity?.label === "3m 41s", "mock shows elapsed only");
  assert(mockView.activity?.percent == null, "mock does not invent a step percent");
  assert(mockView.inputKey === "same-key", "presenting activity does not change the content key");
  activity.clearJobActivity(mockId);

  const comfyId = "elapsed-comfy";
  activity.noteRunStarted(comfyId, started);
  activity.setComfyLive(comfyId, {
    wsOpen: false,
    socketDown: true,
    snapshot: progress.emptyComfySnapshot(),
  });
  const downView = activity.presentJob(
    {
      id: comfyId,
      projectId: "p",
      prompt: "p",
      presetId: "slow-zoom-in",
      provider: "comfyui",
      kind: "take",
      status: "running",
      imagePath: "x",
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
      inputKey: "same-key",
    },
    started + 5_000
  );
  assert(downView.activity?.label === "5s", "socket down with no queue is elapsed only");
  assert(downView.inputKey === "same-key", "comfy activity leaves the content key");
  activity.clearJobActivity(comfyId);

  const shot = storage.listShots(SAMPLE_PROJECT_ID).find((item) => item.startImagePath);
  assert(shot?.startImagePath, "progress test needs a still");
  const prevBase = process.env.COMFYUI_BASE_URL;
  const prevAuth = process.env.COMFYUI_AUTH_HEADER;
  const prevName = process.env.COMFYUI_AUTH_HEADER_NAME;
  const prevSettings = storage.getSettings();
  const mp4 = fs.readFileSync(tinyMp4());
  const secret = "progress-secret-value";
  const promptId = "progress-ours";
  try {
    let sawWs = false;
    let sawQueue = false;
    let progressSocket: Socket | null = null;
    let jobId = "";
    let observed = "";
    const wsServer = await openServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const authed = req.headers["x-comfy-token"] === secret;
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(authed ? 200 : 401, { "Content-Type": "application/json" });
        res.end(authed ? JSON.stringify({ ok: true }) : "unauthorized");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/queue") {
        sawQueue = req.headers["x-comfy-token"] === secret;
        res.writeHead(authed ? 200 : 401, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            queue_running: [],
            queue_pending: [[1, "someone-else"], [2, promptId]],
          })
        );
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(authed ? 200 : 401, { "Content-Type": "application/json" });
          res.end(authed ? JSON.stringify({ name: "start.png", subfolder: "", type: "input" }) : "unauthorized");
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        req.resume();
        req.on("end", () => {
          if (!authed) {
            res.writeHead(401);
            res.end("unauthorized");
            return;
          }
          if (progressSocket) {
            const messages = [
              { type: "executing", data: { node: "13", prompt_id: promptId } },
              { type: "progress", data: { value: 12, max: 20, prompt_id: promptId, node: "13" } },
              { type: "executing", data: { node: "12", prompt_id: "progress-other" } },
              { type: "progress", data: { value: 99, max: 100, prompt_id: "progress-other", node: "12" } },
            ];
            for (const message of messages) progressSocket.write(wsServerText(JSON.stringify(message)));
          }
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: promptId, node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname === `/api/history/${promptId}`) {
        const deadline = Date.now() + 2000;
        const wait = () => {
          const job = jobId ? storage.getJob(jobId) : undefined;
          const label = job ? activity.presentJob(job).activity?.label ?? "" : "";
          if ((label.includes("Sampling 12/20") && label.includes("stage 2")) || Date.now() >= deadline) {
            observed = label;
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(
              JSON.stringify({
                [promptId]: {
                  status: { status_str: "success", completed: true },
                  outputs: { "16": { images: [{ filename: "wan.mp4", subfolder: "", type: "output" }] } },
                },
              })
            );
            return;
          }
          setTimeout(wait, 20);
        };
        wait();
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    wsServer.server.on("upgrade", (req, socket) => {
      const upgradePath = new URL(req.url || "/", "http://127.0.0.1").pathname;
      sawWs = req.headers["x-comfy-token"] === secret && upgradePath === "/ws";
      const key = String(req.headers["sec-websocket-key"] || "");
      const accept = crypto
        .createHash("sha1")
        .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
          accept +
          "\r\n\r\n"
      );
      progressSocket = socket;
      socket.on("error", () => undefined);
    });
    process.env.COMFYUI_BASE_URL = wsServer.url;
    process.env.COMFYUI_AUTH_HEADER = secret;
    process.env.COMFYUI_AUTH_HEADER_NAME = "X-Comfy-Token";
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: "http://127.0.0.1:9", comfyuiWorkflow: "wan-flf" });
    const wsJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot!.id,
      prompt: shot!.prompt,
      presetId: shot!.presetId,
      provider: "comfyui",
      imagePath: shot!.startImagePath!,
      endImagePath: shot!.startImagePath,
      durationSec: 2,
      inputKey: "reuse-key-stays",
      status: "queued",
    });
    jobId = wsJob.id;
    await comfy.runComfyuiGenerate(wsJob.id);
    const wsDone = storage.getJob(wsJob.id);
    assert(wsDone?.status === "completed", `progress socket run: ${wsDone?.error}`);
    assert(wsDone?.inputKey === "reuse-key-stays", "progress does not change the content key");
    assert(sawWs, "progress socket sent the auth header");
    assert(sawQueue, "queue call sent the auth header");
    assert(observed.includes("Sampling 12/20") && observed.includes("stage 2"), `live line: ${observed}`);
    assert(!observed.includes("99/100"), "other prompt step is not shown");
    assert(!observed.includes(secret), "live line does not include the auth header");
    assert(!observed.includes("127.0.0.1"), "live line does not include the server URL");
    assert(!wsDone?.error?.includes(secret), "job error does not include the auth header");
    await wsServer.close();

    const fallbackSecret = "fallback-secret-value";
    let fallbackWs = false;
    let fallbackQueue = false;
    let fallbackLabel = "";
    let fallbackJobId = "";
    const fallback = await openServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      const authed = req.headers.authorization === fallbackSecret;
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(authed ? 200 : 401, { "Content-Type": "application/json" });
        res.end(authed ? JSON.stringify({ ok: true }) : "unauthorized");
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/queue") {
        fallbackQueue = req.headers.authorization === fallbackSecret;
        res.writeHead(404);
        res.end("no queue");
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "start.png", subfolder: "", type: "input" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "fallback-1", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/history/fallback-1") {
        const job = fallbackJobId ? storage.getJob(fallbackJobId) : undefined;
        fallbackLabel = job ? activity.presentJob(job).activity?.label ?? "" : "";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "fallback-1": {
              status: { status_str: "success", completed: true },
              outputs: { "7": { images: [{ filename: "fallback.mp4", subfolder: "", type: "output" }] } },
            },
          })
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    fallback.server.on("upgrade", (req, socket) => {
      const upgradePath = new URL(req.url || "/", "http://127.0.0.1").pathname;
      fallbackWs = req.headers.authorization === fallbackSecret && upgradePath === "/ws";
      socket.destroy();
    });
    process.env.COMFYUI_BASE_URL = fallback.url;
    process.env.COMFYUI_AUTH_HEADER = fallbackSecret;
    delete process.env.COMFYUI_AUTH_HEADER_NAME;
    storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: "http://127.0.0.1:9", comfyuiWorkflow: "svd" });
    const fallbackJob = storage.createJob({
      projectId: SAMPLE_PROJECT_ID,
      shotId: shot!.id,
      prompt: shot!.prompt,
      presetId: shot!.presetId,
      provider: "comfyui",
      imagePath: shot!.startImagePath!,
      durationSec: 2,
      inputKey: "reuse-key-stays",
      status: "queued",
    });
    fallbackJobId = fallbackJob.id;
    await comfy.runComfyuiGenerate(fallbackJob.id);
    const fallbackDone = storage.getJob(fallbackJob.id);
    assert(fallbackDone?.status === "completed", `socket fallback still finishes: ${fallbackDone?.error}`);
    assert(fallbackDone?.inputKey === "reuse-key-stays", "fallback does not change the content key");
    assert(fallbackWs, "fallback still sends the auth header on the socket attempt");
    assert(fallbackQueue, "fallback still sends the auth header on the queue call");
    assert(/^\d+s$|^\d+m \d+s$|^\d+h \d+m \d+s$/.test(fallbackLabel), `fallback line: ${fallbackLabel}`);
    assert(!/sampling|decoding|queued|stage/i.test(fallbackLabel), `fallback does not invent a phase: ${fallbackLabel}`);
    assert(!fallbackLabel.includes(fallbackSecret) && !fallbackLabel.includes("127.0.0.1"), "fallback line has no secret or URL");
    await fallback.close();
  } finally {
    if (prevBase === undefined) delete process.env.COMFYUI_BASE_URL;
    else process.env.COMFYUI_BASE_URL = prevBase;
    if (prevAuth === undefined) delete process.env.COMFYUI_AUTH_HEADER;
    else process.env.COMFYUI_AUTH_HEADER = prevAuth;
    if (prevName === undefined) delete process.env.COMFYUI_AUTH_HEADER_NAME;
    else process.env.COMFYUI_AUTH_HEADER_NAME = prevName;
    storage.saveSettings({
      provider: prevSettings.provider,
      comfyuiBaseUrl: prevSettings.comfyuiBaseUrl,
      comfyuiWorkflow: prevSettings.comfyuiWorkflow,
      comfyLowMemory: prevSettings.comfyLowMemory,
    });
  }
}

async function checkCustomGraphs() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const info = await import("../src/lib/provider-info");
  const types = await import("../src/lib/types");
  const wan = await import("../src/lib/wan");
  const storage = await import("../src/lib/storage");
  const comfy = await import("../src/lib/providers/comfyui");
  const shotlist = await import("../src/lib/shotlist");
  const before = storage.getSettings();
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const exampleGraph = JSON.parse(fs.readFileSync(path.join(exampleDir, "wan22-ti2v-5b.api.json"), "utf8")) as Record<
    string,
    { class_type?: string; inputs?: Record<string, unknown> }
  >;
  const exampleMap = JSON.parse(fs.readFileSync(path.join(exampleDir, "wan22-ti2v-5b.map.json"), "utf8")) as Record<
    string,
    unknown
  >;
  try {
    assert(types.isComfyGraphId("custom:wan22-ti2v-5b"), "custom id is a graph id");
    assert(types.isComfyGraphId("custom:hunyuan-video-1.5-720p-i2v"), "custom id allows a dot in a version");
    assert(!types.isComfyWorkflowId("custom:wan22-ti2v-5b"), "custom id is not a shipped id");
    assert(types.isComfyWorkflowId("wan"), "shipped wan id stays shipped");
    assert(!types.isComfyGraphId("custom:../x"), "custom id rejects a path");
    assert(!types.isComfyGraphId("custom:"), "custom id rejects an empty slug");
    assert(!types.isComfyGraphId("custom:Wan"), "custom id rejects uppercase");
    assert(!types.isComfyGraphId("custom:foo-"), "custom id rejects a trailing hyphen");
    assert(!types.isComfyGraphId("custom:foo."), "custom id rejects a trailing dot");
    assert(!types.isComfyGraphId("custom:foo..bar"), "custom id rejects a double dot");
    assert(!types.isComfyGraphId("custom:foo-.bar"), "custom id rejects a dot after a hyphen");
    assert(readiness.workflowIdFromFlag("wan22-ti2v-5b") === "wan", "shipped cli flag stays on the shipped graph");
    assert(
      readiness.workflowIdFromFlag("custom:wan22-ti2v-5b") === "custom:wan22-ti2v-5b",
      "cli accepts custom:<slug>"
    );
    assert(readiness.workflowIdFromFlag("custom:Nope") === null, "cli rejects a bad custom slug");
    assert(
      info.comfyModelName("custom:wan22-ti2v-5b", false) === "ComfyUI custom:wan22-ti2v-5b",
      "custom model name is the id"
    );
    assert(
      info.comfyModelName("custom:wan22-ti2v-5b", true) === "ComfyUI custom:wan22-ti2v-5b · low-memory preset",
      "custom low-memory mark stays on the id"
    );
    assert(
      info.comfyWorkflowFromModelName("ComfyUI custom:wan22-ti2v-5b · low-memory preset") === "custom:wan22-ti2v-5b",
      "a custom model name routes back to that id"
    );
    assert(
      info.comfyWorkflowFromModelName("ComfyUI custom:hunyuan-video-1.5-720p-i2v") ===
        "custom:hunyuan-video-1.5-720p-i2v",
      "a dotted custom id round-trips from the model name"
    );
    assert(info.comfyWorkflowFromModelName(info.WAN_MODEL_NAME) === "wan", "shipped wan model name is unchanged");

    const valid = custom.validateCustomGraph(exampleGraph, exampleMap);
    assert(valid.ok, `example mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
    if (!valid.ok) throw new Error("unreachable");
    assert(
      valid.map.model.length === 1 && valid.map.model[0]?.node === "1" && valid.map.model[0]?.output === 0,
      "the example names UNETLoader node 1"
    );
    assert(exampleGraph["1"]?.class_type === "UNETLoader", "node 1 is the diffusion loader");
    for (const seconds of [1, 2, 4, 5, 10]) {
      assert(
        custom.snapFrameCount(seconds, valid.map.frames!, valid.map.frames!.max) === wan.wanFrameCount(seconds),
        `custom 4n+1 count for ${seconds}s matches Wan`
      );
      assert(
        custom.snapFrameCount(seconds, valid.map.frames!, 17) === wan.wanFrameCount(seconds, wan.WAN_LOW_MAX_FRAMES),
        `custom low-memory count for ${seconds}s matches Wan`
      );
    }
    for (const [width, height] of [
      [320, 180],
      [1920, 1080],
      [100, 100],
      [832, 480],
    ] as const) {
      const fitted = custom.fitInsideBox(width, height, { maxWidth: 832, maxHeight: 480, snap: 32 });
      const expected = wan.wanFrameSize(width, height);
      assert(
        fitted.width === expected.width && fitted.height === expected.height,
        `custom fit ${width}x${height} -> ${fitted.width}x${fitted.height}, wan ${expected.width}x${expected.height}`
      );
    }
    const emptyFit = custom.fitInsideBox(0, 0, { maxWidth: 832, maxHeight: 480, snap: 32 });
    assert(emptyFit.width === 832 && emptyFit.height === 480, "an unknown still uses the max box");
    const eight = custom.parseFrameRule("8n+1");
    assert(eight && eight.step === 8 && eight.offset === 1, "8n+1 parses");
    assert(
      custom.snapFrameCount(1, { node: "1", input: "length", fps: 24, rule: eight, min: 9, max: 121 }, 121) === 25,
      "8n+1 snaps one second at 24 fps to 25"
    );
    assert(custom.parseFrameRule("4n+4") === null, "4n+4 is not a rule, B must be smaller than A");
    assert(custom.parseFrameRule("nope") === null, "a word is not a length rule");
    const low = custom.lowMemorySummary({ ...valid.map, lowMemory: null });
    assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing when the mapping sets no caps");
    const capped = custom.lowMemorySummary(valid.map);
    assert(capped.changes && /17/.test(capped.text), "the example low-memory cap is 17 frames");

    const negativeBefore = exampleGraph["6"]?.inputs?.text;
    const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
      imageName: "start.png",
      prompt: "a lantern over the water",
      seed: 4242,
      durationSec: 4,
      width: 320,
      height: 180,
      lowMemory: false,
    });
    assert(injected["7"]?.inputs?.image === "start.png", "custom injection writes the start image");
    assert(injected["5"]?.inputs?.text === "a lantern over the water", "custom injection writes the prompt");
    assert(injected["9"]?.inputs?.seed === 4242, "custom injection writes the seed");
    assert(injected["6"]?.inputs?.text === negativeBefore, "a mapped negative prompt is left as exported when no override is set");
    const injectedNegative = custom.injectCustomWorkflow(valid.nodes, valid.map, {
      imageName: "start.png",
      prompt: "a lantern over the water",
      seed: 4242,
      durationSec: 4,
      width: 320,
      height: 180,
      lowMemory: false,
      negativePrompt: "no watermark",
    });
    assert(injectedNegative["6"]?.inputs?.text === "no watermark", "a mapped negative prompt is written when an override is set");
    const fitted = wan.wanFrameSize(320, 180);
    assert(injected["8"]?.inputs?.width === fitted.width, "custom width matches the Wan fit");
    assert(injected["8"]?.inputs?.height === fitted.height, "custom height matches the Wan fit");
    assert(
      injected["8"]?.inputs?.length === wan.wanFrameCount(4),
      `custom length ${String(injected["8"]?.inputs?.length)} matches Wan`
    );
    assert(
      injected["1"]?.inputs?.unet_name === exampleGraph["1"]?.inputs?.unet_name,
      "custom injection does not rewrite model filenames"
    );
    const lowInjected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
      imageName: "start.png",
      prompt: "a lantern",
      seed: 1,
      durationSec: 10,
      width: 1920,
      height: 1080,
      lowMemory: true,
    });
    assert(lowInjected["8"]?.inputs?.length === wan.WAN_LOW_MAX_FRAMES, "low memory caps the example at 17 frames");
    assert(
      lowInjected["8"]?.inputs?.width === wan.wanFrameSize(1920, 1080).width,
      "the example low-memory mapping does not shrink the box"
    );
    const uncapped = custom.injectCustomWorkflow(
      valid.nodes,
      { ...valid.map, lowMemory: null },
      {
        imageName: "start.png",
        prompt: "a lantern",
        seed: 1,
        durationSec: 10,
        width: 320,
        height: 180,
        lowMemory: true,
      }
    );
    const uncappedOff = custom.injectCustomWorkflow(
      valid.nodes,
      { ...valid.map, lowMemory: null },
      {
        imageName: "start.png",
        prompt: "a lantern",
        seed: 1,
        durationSec: 10,
        width: 320,
        height: 180,
        lowMemory: false,
      }
    );
    assert(
      uncapped["8"]?.inputs?.length === uncappedOff["8"]?.inputs?.length,
      "low memory does not change the frame count when the mapping sets no cap"
    );

    const brokenGraph = structuredClone(exampleGraph);
    const promptNode = brokenGraph["5"];
    if (!promptNode?.inputs) throw new Error("example prompt node missing");
    brokenGraph["5"] = { ...promptNode, inputs: { ...promptNode.inputs, text: ["2", 0] } };
    const frameMap = exampleMap.frames;
    if (!frameMap || typeof frameMap !== "object") throw new Error("example frames missing");
    const brokenMap = {
      ...exampleMap,
      colour: true,
      prompt: { node: "999", input: "text" },
      frames: { ...frameMap, rule: "nope", node: "8", input: "missing" },
      output: { node: "nope" },
    };
    const broken = custom.validateCustomGraph(brokenGraph, brokenMap);
    assert(!broken.ok, "a broken mapping is not ok");
    if (broken.ok) throw new Error("unreachable");
    const brokenText = broken.errors.join("\n");
    for (const piece of [
      'Unknown mapping field "colour"',
      'frames rule "nope"',
      'prompt node "999" is not in the graph',
      'frames node "8" has no input "missing"',
      'output node "nope" is not in the graph',
    ]) {
      assert(brokenText.includes(piece), `broken mapping did not list: ${piece}\n${brokenText}`);
    }
    const wired = custom.validateCustomGraph(brokenGraph, exampleMap);
    assert(!wired.ok, "a wired prompt input is refused");
    if (wired.ok) throw new Error("unreachable");
    assert(
      wired.errors.some((error) => error.includes("wired to another node")),
      `wired input was not reported\n${wired.errors.join("\n")}`
    );

    const renamed = structuredClone(valid.nodes);
    const unet = renamed["1"];
    if (!unet?.inputs) throw new Error("example unet missing");
    renamed["1"] = { ...unet, inputs: { ...unet.inputs, unet_name: "other.safetensors" } };
    const kept = custom.injectCustomWorkflow(renamed, valid.map, {
      imageName: "start.png",
      prompt: "keep",
      seed: 3,
      durationSec: 4,
      width: 320,
      height: 180,
      lowMemory: false,
    });
    assert(kept["1"]?.inputs?.unet_name === "other.safetensors", "a filename already in the graph stays");

    const classes = [
      "UNETLoader",
      "CLIPLoader",
      "VAELoader",
      "ModelSamplingSD3",
      "CLIPTextEncode",
      "LoadImage",
      "Wan22ImageToVideoLatent",
      "KSampler",
      "VAEDecode",
      "SaveAnimatedWEBP",
    ];
    const objectInfo: Record<string, unknown> = {};
    for (const name of classes) objectInfo[name] = { input: { required: {}, optional: {} } };
    objectInfo.UNETLoader = {
      input: {
        required: {
          unet_name: [["wan2.2_ti2v_5B_fp16.safetensors"], {}],
          weight_dtype: [["default"], {}],
        },
      },
      output: ["MODEL"],
    };
    objectInfo.LoadImage = { input: { required: {} }, output: ["IMAGE", "MASK"] };
    objectInfo.CLIPLoader = {
      input: {
        required: {
          clip_name: [["umt5_xxl_fp8_e4m3fn_scaled.safetensors"], {}],
          type: [["wan"], {}],
          device: [["default"], {}],
        },
      },
    };
    objectInfo.VAELoader = {
      input: { required: { vae_name: [["wan2.2_vae.safetensors", "wan_2.1_vae.safetensors"], {}] } },
    };
    objectInfo.KSampler = {
      input: { required: { sampler_name: [["uni_pc"], {}], scheduler: [["simple"], {}] } },
    };
    objectInfo.SaveAnimatedWEBP = {
      input: {
        required: {
          method: [["default"], {}],
          custom_flag: ["BOOLEAN", { default: true }],
        },
      },
    };
    const slots = readiness.literalModelSlots(valid.nodes);
    assert(
      slots.some((slot) => slot.filename === "wan2.2_ti2v_5B_fp16.safetensors"),
      "literal slots read the diffusion file"
    );
    const ready = readiness.checkComfyReadiness(valid.nodes, objectInfo, slots, {
      source: "custom",
      modelAnchors: valid.map.model,
    });
    assert(
      ready.ok,
      `example graph should pass the fixture: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
    );
    const imageAnchor = readiness.checkComfyReadiness(valid.nodes, objectInfo, slots, {
      source: "custom",
      modelAnchors: [{ node: "7", output: 0 }],
    });
    assert(!imageAnchor.ok && imageAnchor.blocksQueue, "a named image output blocks the custom graph");
    assert(
      /not MODEL/.test(imageAnchor.missingNodes.map((issue) => issue.nextStep).join("\n")) &&
        /IMAGE/.test(imageAnchor.missingNodes.map((issue) => issue.nextStep).join("\n")),
      `the image output is named\n${imageAnchor.missingNodes.map((issue) => issue.nextStep).join("\n")}`
    );
    assert(ready.inputNotes.some((note) => note.input === "custom_flag"), "an omitted required input is a note");
    const filled = readiness.fillMissingRequiredInputs(valid.nodes, objectInfo, slots);
    assert(filled.blocked.length === 0, "the fill is not blocked");
    assert(filled.workflow["11"]?.inputs?.custom_flag === true, "the fill writes the default");
    assert(
      filled.workflow["7"]?.inputs?.image === exampleGraph["7"]?.inputs?.image,
      "the fill does not replace the image"
    );
    const missingNodeInfo = { ...objectInfo };
    delete missingNodeInfo.UNETLoader;
    const missingNode = readiness.checkComfyReadiness(valid.nodes, missingNodeInfo, [], { source: "custom" });
    assert(!missingNode.ok && /UNETLoader/.test(missingNode.missingNodes[0]?.nextStep ?? ""), "a missing class blocks");
    assert(
      /does not install nodes/.test(missingNode.missingNodes[0]?.nextStep ?? ""),
      "a custom missing node does not offer to install it"
    );
    assert(/custom graph/.test(missingNode.missingNodes[0]?.nextStep ?? ""), "the missing-node line names a custom graph");
    const missingFileInfo = structuredClone(objectInfo) as {
      UNETLoader: { input: { required: { unet_name: [string[], Record<string, unknown>] } } };
    };
    missingFileInfo.UNETLoader.input.required.unet_name = [[], {}];
    const missingFile = readiness.checkComfyReadiness(valid.nodes, missingFileInfo, slots, { source: "custom" });
    assert(!missingFile.ok, "a filename missing from the loader list blocks");
    assert(
      /wan2\.2_ti2v_5B_fp16\.safetensors/.test(missingFile.missingModels[0]?.nextStep ?? "") &&
        /does not download weights/.test(missingFile.missingModels[0]?.nextStep ?? ""),
      "the missing file names the filename and does not offer a download"
    );
    const badComboInfo = structuredClone(objectInfo) as {
      KSampler: { input: { required: { sampler_name: [string[], Record<string, unknown>] } } };
    };
    badComboInfo.KSampler.input.required.sampler_name = [["euler"], {}];
    const badCombo = readiness.checkComfyReadiness(valid.nodes, badComboInfo, slots, { source: "custom" });
    assert(
      !badCombo.ok && /uni_pc/.test(badCombo.inputBlocks.map((issue) => issue.nextStep).join(" ")),
      "a combo value outside the list blocks"
    );
    const mismatch = structuredClone(valid.nodes);
    const vae = mismatch["3"];
    if (!vae?.inputs) throw new Error("example vae missing");
    mismatch["3"] = { ...vae, inputs: { ...vae.inputs, vae_name: "wan_2.1_vae.safetensors" } };
    const mismatchSlots = readiness.literalModelSlots(mismatch);
    const mismatchCheck = readiness.checkComfyReadiness(mismatch, objectInfo, mismatchSlots, { source: "custom" });
    assert(mismatchCheck.ok && mismatchCheck.vaeWarnings.length > 0, "a Wan VAE mismatch is a note and does not block");

    const workflowDir = path.join(dataDir, "workflows");
    fs.mkdirSync(workflowDir, { recursive: true });
    fs.copyFileSync(path.join(exampleDir, "wan22-ti2v-5b.api.json"), path.join(workflowDir, "wan22-ti2v-5b.api.json"));
    fs.copyFileSync(path.join(exampleDir, "wan22-ti2v-5b.map.json"), path.join(workflowDir, "wan22-ti2v-5b.map.json"));
    const loaded = files.loadCustomGraph("wan22-ti2v-5b");
    assert(loaded.ok, `example files should load: ${loaded.ok ? "" : loaded.errors.join(" | ")}`);
    const gone = files.loadCustomGraph("gone");
    assert(!gone.ok, "a missing pair does not load");
    if (gone.ok) throw new Error("unreachable");
    assert(
      gone.errors.some((error) => error.includes("gone.api.json")),
      `a missing pair names the file\n${gone.errors.join("\n")}`
    );

    storage.saveSettings({ comfyuiWorkflow: "custom:gone" });
    assert(storage.getSettings().comfyuiWorkflow === "custom:gone", "settings keep a missing custom id");
    const keptProject = storage.createProject("Custom hold", "");
    storage.updateProject(keptProject.id, { comfyuiWorkflow: "custom:gone" });
    assert(
      storage.getProject(keptProject.id)?.comfyuiWorkflow === "custom:gone",
      "a project keeps a removed custom graph"
    );

    const still = solidPng(dataDir, "custom-still.png", "navy");
    const shotDoc = {
      schema: "stardust.shotlist/1",
      name: "Custom list",
      description: "",
      styleBase: "",
      provider: "comfyui",
      comfyuiWorkflow: "custom:gone",
      comfyLowMemory: false,
      output: { fps: null, width: null, height: null },
      transition: { mode: "cut", fadeSec: 0.5, fadeUnit: "seconds", fadeFrames: 4 },
      chainTrimStartFrames: 1,
      evenColour: false,
      smoothFps: false,
      shots: [
        {
          prompt: "A lantern",
          durationSec: 4,
          preset: "slow-zoom-in",
          enabled: true,
          seed: 7,
          seedPinned: false,
          images: [{ file: "stills/custom.png", role: "start" }],
          chainFromPrevious: false,
          chainFrameBack: 0,
          chainTrimStartFrames: null,
          transition: null,
          evenColour: null,
          comfyuiWorkflow: null,
          comfyLowMemory: null,
        },
      ],
    };
    const idsBefore = storage.listProjects().map((project) => project.id).sort();
    const missingImport = shotlist.importShotList({
      json: JSON.stringify(shotDoc),
      files: new Map([["stills/custom.png", still]]),
      source: "json",
    });
    assert(!missingImport.ok, "a shot list does not import a missing custom graph");
    if (missingImport.ok) throw new Error("unreachable");
    assert(missingImport.errors.join("\n").includes("gone"), "the import error names the slug");
    assert(
      JSON.stringify(storage.listProjects().map((project) => project.id).sort()) === JSON.stringify(idsBefore),
      "a missing custom graph creates no project"
    );
    const goodDoc = { ...shotDoc, comfyuiWorkflow: "custom:wan22-ti2v-5b" };
    const goodImport = shotlist.importShotList({
      json: JSON.stringify(goodDoc),
      files: new Map([["stills/custom.png", still]]),
      source: "json",
    });
    assert(goodImport.ok, `custom shot list import failed: ${goodImport.ok ? "" : goodImport.errors.join(" | ")}`);
    if (!goodImport.ok) throw new Error("unreachable");
    assert(goodImport.project.comfyuiWorkflow === "custom:wan22-ti2v-5b", "import stores the custom id");
    const exported = shotlist.renderSettingsOf(goodImport.project.id);
    assert(exported.comfyuiWorkflow === "custom:wan22-ti2v-5b", "export writes custom:<slug>, not the display name");

    const described = info.describeProviderUse({
      provider: "comfyui",
      settings: storage.getSettings(),
      hasCharacterSheet: false,
      hasEndImage: false,
      comfy: {
        workflow: "custom:wan22-ti2v-5b",
        lowMemory: true,
        custom: files.describeCustomGraph("custom:wan22-ti2v-5b"),
      },
    });
    assert(/does not install custom nodes/.test(described.providerNote), "the custom note does not offer to install nodes");
    assert(/does not download weights/.test(described.providerNote), "the custom note does not offer to download weights");
    assert(/licence/.test(described.providerNote), "the custom note says the licence is the user's");
    assert(/4n\+1/.test(described.providerNote), "the custom note names the length rule");
    assert(/mapped model output/.test(described.providerNote), "the custom note says a LoRA list is inserted");
    assert(!/does not read the text prompt/.test(described.providerNote), "the example is not described as SVD");
    const bareNote = info.describeProviderUse({
      provider: "comfyui",
      settings: { ...storage.getSettings(), comfyuiWorkflow: "custom:gone" },
      hasCharacterSheet: false,
      hasEndImage: false,
    });
    assert(/custom:gone/.test(bareNote.providerNote), "an unloaded custom graph is named");
    assert(!/SVD/.test(bareNote.providerNote), "an unloaded custom graph is not described as SVD");

    const removedProject = storage.createProject("Removed graph", "");
    const removedStill = storage.saveUpload(removedProject.id, "still.png", still);
    storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd", comfyuiBaseUrl: "http://127.0.0.1:9" });
    const removedJob = storage.createJob({
      projectId: removedProject.id,
      prompt: "A lantern",
      presetId: "slow-zoom-in",
      provider: "comfyui",
      imagePath: removedStill,
      durationSec: 4,
      modelName: "ComfyUI custom:gone",
      status: "queued",
    });
    await comfy.runComfyuiGenerate(removedJob.id).catch(() => undefined);
    const removed = storage.getJob(removedJob.id);
    assert(removed?.status === "failed", "a removed custom graph fails the job");
    assert(/custom:gone/.test(removed?.error ?? ""), "the failure names the slug");
    assert(/does not fall back/.test(removed?.error ?? ""), "the failure says there is no fallback");
    assert(!/svd_xt|Stable Video Diffusion/.test(removed?.error ?? ""), "the failure does not switch to SVD");

    let sawAuth = false;
    let posted = "";
    const secret = "secret-custom-header";
    process.env.COMFYUI_AUTH_HEADER = secret;
    const mp4 = fs.readFileSync(tinyMp4());
    const standin = await listen((req, res) => {
      if (req.headers.authorization === secret) sawAuth = true;
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "custom-start.png", subfolder: "", type: "input" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk;
        });
        req.on("end", () => {
          posted = body;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "custom-prompt", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/history/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "custom-prompt": {
              status: { status_str: "success", completed: true },
              outputs: {
                "11": { images: [{ filename: "custom.mp4", subfolder: "", type: "output" }] },
              },
            },
          })
        );
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    storage.saveSettings({
      provider: "comfyui",
      comfyuiBaseUrl: standin.url,
      comfyuiWorkflow: "custom:wan22-ti2v-5b",
    });
    const runJob = storage.createJob({
      projectId: removedProject.id,
      prompt: "A lantern over the water",
      presetId: "slow-zoom-in",
      provider: "comfyui",
      imagePath: removedStill,
      durationSec: 4,
      seed: 11,
      modelName: info.comfyModelName("custom:wan22-ti2v-5b", false),
      status: "queued",
    });
    await comfy.runComfyuiGenerate(runJob.id);
    assert(
      storage.getJob(runJob.id)?.status === "completed",
      `custom render failed: ${storage.getJob(runJob.id)?.error}`
    );
    assert(sawAuth, "the custom render sends COMFYUI_AUTH_HEADER");
    assert(!posted.includes(secret), "the queued prompt does not contain the auth header");
    const postedPrompt = JSON.parse(posted) as {
      prompt?: Record<string, { inputs?: Record<string, unknown> }>;
    };
    assert(postedPrompt.prompt?.["7"]?.inputs?.image === "custom-start.png", "the stand-in received the uploaded image");
    assert(postedPrompt.prompt?.["5"]?.inputs?.text === "A lantern over the water", "the stand-in received the prompt");
    assert(postedPrompt.prompt?.["9"]?.inputs?.seed === 11, "the stand-in received the seed");
    await standin.close();

    let wrongPosted = false;
    const wrong = await listen((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end("{}");
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "custom-start.png" }));
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/prompt") {
        wrongPosted = true;
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "wrong-node", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && url.pathname.startsWith("/api/history/")) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "wrong-node": {
              status: { status_str: "success", completed: true },
              outputs: { "99": { images: [{ filename: "other.mp4", subfolder: "", type: "output" }] } },
            },
          })
        );
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    storage.saveSettings({ comfyuiBaseUrl: wrong.url });
    const wrongJob = storage.createJob({
      projectId: removedProject.id,
      prompt: "A lantern",
      presetId: "slow-zoom-in",
      provider: "comfyui",
      imagePath: removedStill,
      durationSec: 4,
      modelName: info.comfyModelName("custom:wan22-ti2v-5b", false),
      status: "queued",
    });
    await comfy.runComfyuiGenerate(wrongJob.id).catch(() => undefined);
    const wrongDone = storage.getJob(wrongJob.id);
    assert(wrongPosted, "the graph was posted");
    assert(wrongDone?.status === "failed", "a file on another node is not the output");
    assert(/output node 11/.test(wrongDone?.error ?? ""), "the failure names the mapped output node");
    await wrong.close();

    delete process.env.COMFYUI_AUTH_HEADER;
    const cli = spawnSync(
      "npm",
      ["run", "comfy:check", "--", "--url", "http://127.0.0.1:9", "--workflow", "custom:gone"],
      { encoding: "utf8", cwd: process.cwd(), env: { ...process.env, STAR_DUST_DATA: dataDir } }
    );
    assert(cli.status !== 0, "comfy:check fails for a missing custom graph");
    const cliText = `${cli.stdout}\n${cli.stderr}`;
    assert(cliText.includes("custom:gone"), `comfy:check names the slug\n${cliText}`);
    assert(/does not fall back/.test(cliText), "comfy:check says there is no fallback");
    assert(!cliText.includes(secret), "comfy:check does not print the auth header");
  } finally {
    delete process.env.COMFYUI_AUTH_HEADER;
    storage.saveSettings({
      provider: before.provider,
      comfyuiBaseUrl: before.comfyuiBaseUrl,
      comfyuiWorkflow: before.comfyuiWorkflow,
      comfyLowMemory: before.comfyLowMemory,
    });
  }
}


async function checkSpark() {
  const sparse = await import("../src/lib/sparse-attention");
  const sparseRun = await import("../src/lib/sparse-run");
  const readiness = await import("../src/lib/comfy-readiness");
  const graphRun = await import("../src/lib/comfy-readiness-run");
  const loraGraph = await import("../src/lib/lora-graph");
  const keys = await import("../src/lib/input-key");
  const storage = await import("../src/lib/storage");
  const shotlist = await import("../src/lib/shotlist");
  const renderLib = await import("../src/lib/render");
  const comfy = await import("../src/lib/providers/comfyui");

  type Node = { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } };
  const load = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows", name), "utf8")) as Record<string, Node>;
  const files = {
    svd: "comfyui-svd-i2v.api.json",
    wan: "comfyui-wan22-ti2v-5b.api.json",
    "wan-flf": "comfyui-wan22-14b-flf2v.api.json",
    ltx: "comfyui-ltx23-i2v.api.json",
    ltx25: "comfyui-ltx25-i2v.api.json",
    "minimax-h3": "comfyui-minimax-h3-i2v.api.json",
  } as const;
  const sparseNodes = (workflow: Record<string, Node>) =>
    Object.values(workflow).filter((node) => node.class_type === "BlockSparseAttention");
  const link = (node: Node | undefined) => (Array.isArray(node?.inputs?.model) ? node.inputs.model : null);

  assert(sparse.effectiveSparseAttention({ sparseAttention: null }, { sparseAttention: null }) === "off", "unset is off");
  assert(sparse.effectiveSparseAttention({ sparseAttention: "spark" }, { sparseAttention: null }) === "spark", "a shot inherits spark");
  assert(sparse.effectiveSparseAttention({ sparseAttention: "spark" }, { sparseAttention: "off" }) === "off", "a shot can turn spark off");
  assert(sparse.effectiveSparseAttention({ sparseAttention: null }, { sparseAttention: "spark" }) === "spark", "a shot can turn spark on");
  const badSparse = sparse.parseSparseValue("vsa");
  assert(!badSparse.ok && /off", "spark"/.test(badSparse.ok ? "" : badSparse.error), "vsa is not a setting");

  for (const id of ["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"] as const) {
    const graph = load(files[id]);
    const off = sparse.applySparseMode(graph, "off", { kind: "shipped", workflowId: id });
    assert(off.workflow === graph && off.applied === false && off.notes.length === 0, `${id} off is the same object`);
    assert(JSON.stringify(off.workflow) === JSON.stringify(graph), `${id} off stays byte-for-byte`);
  }

  const wan = sparse.applySparseMode(load(files.wan), "spark", { kind: "shipped", workflowId: "wan" });
  assert(wan.applied && wan.notes.length === 0, "Wan 2.2 TI2V-5B gets spark");
  assert(sparseNodes(wan.workflow).length === 1, "Wan 5B inserts one node");
  const wanSparse = sparseNodes(wan.workflow)[0];
  assert(link(wanSparse)?.[0] === "1" && link(wanSparse)?.[1] === 0, "Wan 5B spark reads the loader");
  assert(link(wan.workflow["4"])?.[0] !== "1", "Wan 5B sampling no longer reads the loader");
  assert(wan.workflow["4"] && link(wan.workflow["4"])?.[0] === Object.keys(wan.workflow).find((id) => wan.workflow[id] === wanSparse), "Wan 5B sampling reads spark");
  assert(wanSparse?.inputs?.selection === "spark-attn", "the method is spark-attn");
  assert(wanSparse?.inputs?.["selection.keep_percent"] === 20, "spark keep_percent stays 20");
  assert(wanSparse?.inputs?.start_percent === 0 && wanSparse?.inputs?.end_percent === 1, "the sigma window stays 0 to 1");
  assert(wanSparse?.inputs?.dense_blocks === "" && wanSparse?.inputs?.min_tokens === 12288, "dense blocks and min_tokens stay at the node default");
  assert(wanSparse?.inputs?.extra_tokens === 256 && wanSparse?.inputs?.verbose === false, "extra tokens and verbose stay at the node default");
  assert(wanSparse?.inputs?.sink_conditioning === "exact_kv_and_rows", "sink conditioning stays at the node default");

  const wanLora = loraGraph.injectModelLoras(load(files.wan), [{ name: "style.safetensors", strength: 0.5 }]);
  const wanAfter = sparse.applySparseMode(wanLora, "spark", { kind: "shipped", workflowId: "wan" });
  const wanAfterNode = sparseNodes(wanAfter.workflow)[0];
  const wanLoraId = link(wanAfterNode)?.[0];
  assert(wanLoraId && wanAfter.workflow[String(wanLoraId)]?.class_type === "LoraLoaderModelOnly", "spark sits after the LoRA");
  assert(link(wanAfter.workflow[String(wanLoraId)])?.[0] === "1", "the LoRA still reads the loader");
  assert(link(wanAfter.workflow["4"])?.[0] === Object.keys(wanAfter.workflow).find((id) => wanAfter.workflow[id] === wanAfterNode), "sampling reads spark after the LoRA");

  const flf = sparse.applySparseMode(load(files["wan-flf"]), "spark", { kind: "shipped", workflowId: "wan-flf" });
  assert(sparseNodes(flf.workflow).length === 2, "Wan 14B inserts spark on both stages");
  const flfIds = Object.entries(flf.workflow)
    .filter(([, node]) => node.class_type === "BlockSparseAttention")
    .map(([id]) => id);
  assert(link(flf.workflow["5"])?.[0] !== "1" && flfIds.includes(String(link(flf.workflow["5"])?.[0])), "high-noise sampling reads spark");
  assert(link(flf.workflow["6"])?.[0] !== "2" && flfIds.includes(String(link(flf.workflow["6"])?.[0])), "low-noise sampling reads spark");
  assert(link(flf.workflow[String(link(flf.workflow["5"])?.[0])])?.[0] === "1", "high-noise spark reads the high-noise loader");
  assert(link(flf.workflow[String(link(flf.workflow["6"])?.[0])])?.[0] === "2", "low-noise spark reads the low-noise loader");

  const ltx = sparse.applySparseMode(load(files.ltx), "spark", { kind: "shipped", workflowId: "ltx" });
  assert(ltx.applied && sparseNodes(ltx.workflow).length === 1, "LTX-2.3 gets one spark node");
  assert(link(ltx.workflow["13"])?.[0] !== "1", "LTX-2.3 sampling reads spark, not the checkpoint");

  const ltx25 = sparse.applySparseMode(load(files.ltx25), "spark", { kind: "shipped", workflowId: "ltx25" });
  assert(sparseNodes(ltx25.workflow).length === 1, "LTX-2.5 uses one spark node for both stages");
  const ltx25Id = Object.keys(ltx25.workflow).find((id) => ltx25.workflow[id]?.class_type === "BlockSparseAttention");
  assert(link(ltx25.workflow["15"])?.[0] === ltx25Id && link(ltx25.workflow["27"])?.[0] === ltx25Id, "both LTX-2.5 guiders read spark");

  const h3 = sparse.applySparseMode(load(files["minimax-h3"]), "spark", { kind: "shipped", workflowId: "minimax-h3" });
  assert(sparseNodes(h3.workflow).length === 1, "MiniMax H3 gets one spark node");
  const h3Id = Object.keys(h3.workflow).find((id) => h3.workflow[id]?.class_type === "BlockSparseAttention");
  assert(link(h3.workflow["8"])?.[0] === h3Id && link(h3.workflow["9"])?.[0] === h3Id, "the H3 scheduler and guider read spark");
  assert(h3.workflow[h3Id || ""]?.inputs?.sink_conditioning === "exact_kv_and_rows", "H3 keeps the node default for sink conditioning");

  const svd = sparse.applySparseMode(load(files.svd), "spark", { kind: "shipped", workflowId: "svd" });
  assert(svd.workflow === load(files.svd) || JSON.stringify(svd.workflow) === JSON.stringify(load(files.svd)), "SVD spark does not change the graph");
  assert(svd.applied === false && /head size 64/.test(svd.notes.join(" ")), `SVD note: ${svd.notes.join(" ")}`);
  assert(sparseNodes(svd.workflow).length === 0, "SVD gains no sparse node");

  const custom: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "x.safetensors" } },
    "9": { class_type: "KSampler", inputs: { model: ["1", 0], steps: 20, cfg: 5 } },
  };
  const mapped = sparse.applySparseMode(custom, "spark", { kind: "custom", anchors: [{ node: "1" }] });
  assert(mapped.applied && link(mapped.workflow["9"])?.[0] !== "1", "a mapped custom graph inserts spark");
  const unmapped = sparse.applySparseMode(custom, "spark", { kind: "custom", anchors: [] });
  assert(unmapped.workflow === custom && /does not name a diffusion model/.test(unmapped.notes.join(" ")), "an unmapped custom graph is unchanged");
  const fastpan = JSON.parse(fs.readFileSync(path.join(process.cwd(), "examples/workflows/fastpan2-i2v.api.json"), "utf8")) as Record<string, Node>;
  const beforeFast = sparseNodes(fastpan).length;
  const fast = sparse.applySparseMode(fastpan, "spark", { kind: "custom", anchors: [{ node: "1", output: 0 }] });
  assert(fast.workflow === fastpan && sparseNodes(fast.workflow).length === beforeFast, "an existing BlockSparseAttention node is left alone");
  assert(/already has a BlockSparseAttention/.test(fast.notes.join(" ")), fast.notes.join(" "));

  const shippedInfo = JSON.parse(fs.readFileSync(path.join(process.cwd(), "fixtures/comfyui/object-info-shipped.json"), "utf8"));
  const missingSpark = readiness.checkSparkAttention(shippedInfo);
  assert(missingSpark && /v0\.48\.0/.test(missingSpark.nextStep) && /comfy-kitchen/.test(missingSpark.nextStep), missingSpark?.nextStep || "missing spark check");
  const piInfo = JSON.parse(fs.readFileSync(path.join(process.cwd(), "fixtures/comfyui/object-info-pi-h3-15.json"), "utf8"));
  const oldMethod = readiness.checkSparkAttention(piInfo);
  assert(oldMethod && /spark-attn/.test(oldMethod.nextStep) && /v0\.48\.0/.test(oldMethod.nextStep), oldMethod?.nextStep || "old method check");
  const sparkInfo = {
    ...shippedInfo,
    BlockSparseAttention: {
      input: {
        required: {
          model: ["MODEL", {}],
          selection: [["spark-attn", "sol-attn", "sla", "vsa"], {}],
          start_percent: ["FLOAT", { default: 0 }],
          end_percent: ["FLOAT", { default: 1 }],
        },
      },
      output: ["MODEL"],
      name: "BlockSparseAttention",
    },
  };
  assert(readiness.checkSparkAttention(sparkInfo) === null, "spark-attn in the method list passes");
  const flagged = sparseRun.applySparkCheck(graphRun.assessWorkflows(["svd", "wan"], shippedInfo), shippedInfo);
  assert(flagged.find((row) => row.id === "svd")?.ok === true, "SVD does not fail the spark check");
  const wanRow = flagged.find((row) => row.id === "wan");
  assert(wanRow && wanRow.ok === false && wanRow.missingNodes.some((issue) => /v0\.48\.0/.test(issue.nextStep)), "Wan fails when spark-attn is missing");
  const cleared = sparseRun.applySparkCheck(graphRun.assessWorkflows(["wan", "ltx", "ltx25", "minimax-h3", "wan-flf"], sparkInfo), sparkInfo);
  assert(cleared.every((row) => row.ok), `spark-attn should pass supported graphs\n${cleared.map((row) => row.title + row.missingNodes.map((issue) => issue.nextStep).join(";")).join("\n")}`);

  const settingsBefore = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "wan" });
  const project = storage.createProject("Spark");
  const still = storage.saveUpload(project.id, "spark.png", solidPng(dataDir, "spark.png", "teal"));
  storage.updateProject(project.id, { sparseAttention: "spark", comfyuiWorkflow: "svd" });
  const svdShot = storage.createShot({
    projectId: project.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: still,
    comfyuiWorkflow: "svd",
  });
  const svdKey = keys.desiredClipKey(svdShot);
  storage.updateProject(project.id, { sparseAttention: null });
  assert(keys.desiredClipKey(storage.getShot(svdShot.id)!) === svdKey, "skipped spark does not change the content key");
  storage.updateProject(project.id, { sparseAttention: "spark", comfyuiWorkflow: "wan" });
  storage.updateShot(svdShot.id, { comfyuiWorkflow: "wan" });
  assert(keys.desiredClipKey(storage.getShot(svdShot.id)!) !== svdKey, "applied spark changes the content key");
  storage.updateShot(svdShot.id, { comfyuiWorkflow: "svd" });
  const skippedRender = renderLib.renderShot(svdShot.id);
  assert(skippedRender.ok, `svd spark render failed: ${skippedRender.ok ? "" : skippedRender.error}`);
  if (skippedRender.ok) {
    assert(/head size 64/.test(skippedRender.jobs[0]?.providerNote ?? ""), skippedRender.jobs[0]?.providerNote || "missing svd note");
  }
  const mockShot = storage.createShot({
    projectId: project.id,
    prompt: "A second lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: still,
  });
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "wan" });
  const mockRender = renderLib.renderShot(mockShot.id);
  assert(mockRender.ok && /Mock does not use it/.test(mockRender.ok ? mockRender.jobs[0]?.providerNote ?? "" : ""), mockRender.ok ? mockRender.jobs[0]?.providerNote : mockRender.error);

  storage.updateProject(project.id, { sparseAttention: "spark" });
  storage.updateShot(svdShot.id, { sparseAttention: "off", comfyuiWorkflow: null });
  const built = shotlist.buildShotList(project.id);
  assert(built.document.sparseAttention === "spark", "export writes project spark");
  assert(built.document.shots[0]?.sparseAttention === "off", "export writes the shot override");
  const imported = shotlist.importShotList({ json: shotlist.shotListJson(built.document), files: built.files, source: "json" });
  assert(imported.ok, `spark import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(storage.getProject(imported.project.id)?.sparseAttention === "spark", "import keeps project spark");
  assert(storage.listShots(imported.project.id)[0]?.sparseAttention === "off", "import keeps the shot override");
  const omitted = JSON.parse(shotlist.shotListJson(built.document)) as { sparseAttention?: string; shots: { sparseAttention?: string }[] };
  delete omitted.sparseAttention;
  delete omitted.shots[0]?.sparseAttention;
  const omittedImport = shotlist.importShotList({ json: JSON.stringify(omitted), files: built.files, source: "json" });
  assert(omittedImport.ok, `omitted spark import failed: ${omittedImport.ok ? "" : omittedImport.errors.join(" | ")}`);
  if (!omittedImport.ok) throw new Error("unreachable");
  assert(omittedImport.project.sparseAttention == null, "an omitted project setting stays unset");
  assert(storage.listShots(omittedImport.project.id)[0]?.sparseAttention == null, "an omitted shot setting stays unset");
  const badDoc = JSON.parse(shotlist.shotListJson(built.document)) as { sparseAttention: string };
  badDoc.sparseAttention = "vsa";
  const badImport = shotlist.importShotList({ json: JSON.stringify(badDoc), files: built.files, source: "json" });
  assert(!badImport.ok && badImport.errors.some((error) => /sparseAttention/.test(error)), badImport.ok ? "" : badImport.errors.join(" | "));

  const ready = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(shippedInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: ready.url, comfyuiWorkflow: "wan" });
  storage.updateProject(project.id, { sparseAttention: "spark", comfyuiWorkflow: "wan" });
  storage.updateShot(svdShot.id, { sparseAttention: null, comfyuiWorkflow: "wan" });
  const blocked = await comfy.guardComfyWorkflows(["wan"], [], true);
  assert(blocked?.status === 400 && /v0\.48\.0/.test(blocked.error), blocked?.error || "spark should block");
  const allowed = await comfy.guardComfyWorkflows(["svd"], [], true);
  assert(allowed === null, `SVD spark should not block: ${allowed?.error}`);
  await ready.close();

  storage.saveSettings({
    provider: settingsBefore.provider,
    comfyuiWorkflow: settingsBefore.comfyuiWorkflow,
    comfyLowMemory: settingsBefore.comfyLowMemory,
    comfyuiBaseUrl: settingsBefore.comfyuiBaseUrl,
  });
}

async function checkStepCache() {
  const cache = await import("../src/lib/step-cache");
  const cacheRun = await import("../src/lib/step-cache-run");
  const sparse = await import("../src/lib/sparse-attention");
  const readiness = await import("../src/lib/comfy-readiness");
  const graphRun = await import("../src/lib/comfy-readiness-run");
  const loraGraph = await import("../src/lib/lora-graph");
  const keys = await import("../src/lib/input-key");
  const storage = await import("../src/lib/storage");
  const shotlist = await import("../src/lib/shotlist");
  const renderLib = await import("../src/lib/render");
  const comfy = await import("../src/lib/providers/comfyui");

  type Node = { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } };
  const load = (name: string) =>
    JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows", name), "utf8")) as Record<string, Node>;
  const files = {
    svd: "comfyui-svd-i2v.api.json",
    wan: "comfyui-wan22-ti2v-5b.api.json",
    "wan-flf": "comfyui-wan22-14b-flf2v.api.json",
    ltx: "comfyui-ltx23-i2v.api.json",
    ltx25: "comfyui-ltx25-i2v.api.json",
    "minimax-h3": "comfyui-minimax-h3-i2v.api.json",
  } as const;
  const forecastNodes = (workflow: Record<string, Node>) =>
    Object.values(workflow).filter((node) => node.class_type === "ForecastCache");
  const link = (node: Node | undefined) => (Array.isArray(node?.inputs?.model) ? node.inputs.model : null);
  const forecastId = (workflow: Record<string, Node>) =>
    Object.keys(workflow).find((id) => workflow[id]?.class_type === "ForecastCache");

  assert(cache.effectiveStepCache({ stepCache: null }, { stepCache: null }) === "off", "unset is off");
  assert(cache.effectiveStepCache({ stepCache: "forecast" }, { stepCache: null }) === "forecast", "a shot inherits forecast");
  assert(cache.effectiveStepCache({ stepCache: "forecast" }, { stepCache: "off" }) === "off", "a shot can turn forecast off");
  assert(cache.effectiveStepCache({ stepCache: null }, { stepCache: "forecast" }) === "forecast", "a shot can turn forecast on");
  const badCache = cache.parseStepCacheValue("easycache");
  assert(!badCache.ok && /off", "forecast"/.test(badCache.ok ? "" : badCache.error), "easycache is not a setting");

  for (const id of ["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"] as const) {
    const graph = load(files[id]);
    const off = cache.applyStepCacheMode(graph, "off", { kind: "shipped", workflowId: id });
    assert(off.workflow === graph && off.applied === false && off.notes.length === 0, `${id} off is the same object`);
    assert(JSON.stringify(off.workflow) === JSON.stringify(graph), `${id} off stays byte-for-byte`);
  }

  const wan = cache.applyStepCacheMode(load(files.wan), "forecast", { kind: "shipped", workflowId: "wan" });
  assert(wan.applied && wan.notes.length === 0, "Wan 2.2 TI2V-5B gets forecast");
  assert(forecastNodes(wan.workflow).length === 1, "Wan 5B inserts one node");
  const wanForecast = forecastNodes(wan.workflow)[0];
  assert(link(wanForecast)?.[0] === "1" && link(wanForecast)?.[1] === 0, "Wan 5B forecast reads the loader");
  assert(link(wan.workflow["4"])?.[0] !== "1", "Wan 5B sampling no longer reads the loader");
  assert(wan.workflow["4"] && link(wan.workflow["4"])?.[0] === forecastId(wan.workflow), "Wan 5B sampling reads forecast");
  assert(wanForecast?.inputs?.reuse_threshold === 0.2, "reuse_threshold stays 0.2");
  assert(wanForecast?.inputs?.start_percent === 0.15 && wanForecast?.inputs?.end_percent === 0.9, "the sigma window stays 0.15 to 0.9");
  assert(wanForecast?.inputs?.max_skip === 2, "max_skip stays 2");

  const wanLora = loraGraph.injectModelLoras(load(files.wan), [{ name: "style.safetensors", strength: 0.5 }]);
  const wanSpark = sparse.applySparseMode(wanLora, "spark", { kind: "shipped", workflowId: "wan" });
  const wanAfter = cache.applyStepCacheMode(wanSpark.workflow, "forecast", { kind: "shipped", workflowId: "wan" });
  const wanAfterNode = forecastNodes(wanAfter.workflow)[0];
  const wanSparkId = link(wanAfterNode)?.[0];
  assert(wanSparkId && wanAfter.workflow[String(wanSparkId)]?.class_type === "BlockSparseAttention", "forecast sits after Spark");
  const wanLoraId = link(wanAfter.workflow[String(wanSparkId)])?.[0];
  assert(wanLoraId && wanAfter.workflow[String(wanLoraId)]?.class_type === "LoraLoaderModelOnly", "Spark still sits after the LoRA");
  assert(link(wanAfter.workflow[String(wanLoraId)])?.[0] === "1", "the LoRA still reads the loader");
  assert(link(wanAfter.workflow["4"])?.[0] === forecastId(wanAfter.workflow), "sampling reads forecast after LoRA and Spark");

  const flf = cache.applyStepCacheMode(load(files["wan-flf"]), "forecast", { kind: "shipped", workflowId: "wan-flf" });
  assert(forecastNodes(flf.workflow).length === 2, "Wan 14B inserts forecast on both stages");
  const flfIds = Object.entries(flf.workflow)
    .filter(([, node]) => node.class_type === "ForecastCache")
    .map(([id]) => id);
  assert(link(flf.workflow["5"])?.[0] !== "1" && flfIds.includes(String(link(flf.workflow["5"])?.[0])), "high-noise sampling reads forecast");
  assert(link(flf.workflow["6"])?.[0] !== "2" && flfIds.includes(String(link(flf.workflow["6"])?.[0])), "low-noise sampling reads forecast");
  assert(link(flf.workflow[String(link(flf.workflow["5"])?.[0])])?.[0] === "1", "high-noise forecast reads the high-noise loader");
  assert(link(flf.workflow[String(link(flf.workflow["6"])?.[0])])?.[0] === "2", "low-noise forecast reads the low-noise loader");

  const ltx = cache.applyStepCacheMode(load(files.ltx), "forecast", { kind: "shipped", workflowId: "ltx" });
  assert(ltx.applied && forecastNodes(ltx.workflow).length === 1, "LTX-2.3 gets one forecast node");
  assert(link(ltx.workflow["13"])?.[0] !== "1", "LTX-2.3 sampling reads forecast, not the checkpoint");

  const ltx25 = cache.applyStepCacheMode(load(files.ltx25), "forecast", { kind: "shipped", workflowId: "ltx25" });
  assert(forecastNodes(ltx25.workflow).length === 1, "LTX-2.5 uses one forecast node for both stages");
  const ltx25Id = forecastId(ltx25.workflow);
  assert(link(ltx25.workflow["15"])?.[0] === ltx25Id && link(ltx25.workflow["27"])?.[0] === ltx25Id, "both LTX-2.5 guiders read forecast");

  const h3 = cache.applyStepCacheMode(load(files["minimax-h3"]), "forecast", { kind: "shipped", workflowId: "minimax-h3" });
  assert(forecastNodes(h3.workflow).length === 1, "MiniMax H3 gets one forecast node");
  const h3Id = forecastId(h3.workflow);
  assert(link(h3.workflow["8"])?.[0] === h3Id && link(h3.workflow["9"])?.[0] === h3Id, "the H3 scheduler and guider read forecast");

  const svd = cache.applyStepCacheMode(load(files.svd), "forecast", { kind: "shipped", workflowId: "svd" });
  assert(svd.applied && forecastNodes(svd.workflow).length === 1, "SVD gets forecast");
  assert(link(svd.workflow["4"])?.[0] === forecastId(svd.workflow), "SVD guidance reads forecast");
  assert(link(forecastNodes(svd.workflow)[0])?.[0] === "1", "SVD forecast reads the image-only checkpoint");

  const custom: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "x.safetensors" } },
    "9": { class_type: "KSampler", inputs: { model: ["1", 0], steps: 20, cfg: 5 } },
  };
  const mapped = cache.applyStepCacheMode(custom, "forecast", { kind: "custom", anchors: [{ node: "1" }] });
  assert(mapped.applied && link(mapped.workflow["9"])?.[0] !== "1", "a mapped custom graph inserts forecast");
  const unmapped = cache.applyStepCacheMode(custom, "forecast", { kind: "custom", anchors: [] });
  assert(unmapped.workflow === custom && /does not name a diffusion model/.test(unmapped.notes.join(" ")), "an unmapped custom graph is unchanged");

  const already: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "x.safetensors" } },
    "2": { class_type: "EasyCache", inputs: { model: ["1", 0] } },
    "9": { class_type: "KSampler", inputs: { model: ["2", 0], steps: 20, cfg: 5 } },
  };
  const skipped = cache.applyStepCacheMode(already, "forecast", { kind: "custom", anchors: [{ node: "1" }] });
  assert(skipped.workflow === already && forecastNodes(skipped.workflow).length === 0, "an existing EasyCache node is left alone");
  assert(/already has a ForecastCache, EasyCache, or LazyCache/.test(skipped.notes.join(" ")), skipped.notes.join(" "));
  const lazy: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "x.safetensors" } },
    "2": { class_type: "LazyCache", inputs: { model: ["1", 0] } },
    "9": { class_type: "KSampler", inputs: { model: ["2", 0] } },
  };
  const lazySkip = cache.applyStepCacheMode(lazy, "forecast", { kind: "custom", anchors: [{ node: "1" }] });
  assert(lazySkip.workflow === lazy && /already has a ForecastCache, EasyCache, or LazyCache/.test(lazySkip.notes.join(" ")), "LazyCache is left alone");
  const baked: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "x.safetensors" } },
    "2": { class_type: "ForecastCache", inputs: { model: ["1", 0], reuse_threshold: 0.2, start_percent: 0.15, end_percent: 0.9, max_skip: 2 } },
    "9": { class_type: "KSampler", inputs: { model: ["2", 0] } },
  };
  const bakedSkip = cache.applyStepCacheMode(baked, "forecast", { kind: "custom", anchors: [{ node: "1" }] });
  assert(bakedSkip.workflow === baked && forecastNodes(bakedSkip.workflow).length === 1, "an existing ForecastCache node is left alone");

  const fastpan = JSON.parse(fs.readFileSync(path.join(process.cwd(), "examples/workflows/fastpan2-i2v.api.json"), "utf8")) as Record<string, Node>;
  const fast = cache.applyStepCacheMode(fastpan, "forecast", { kind: "custom", anchors: [{ node: "1", output: 0 }] });
  assert(fast.applied && forecastNodes(fast.workflow).length === 1, "FastPAN2 still gets forecast after its own sparse node");
  assert(link(forecastNodes(fast.workflow)[0])?.[0] === "2", "FastPAN2 forecast reads the existing BlockSparseAttention");
  assert(link(fast.workflow["17"])?.[0] === forecastId(fast.workflow), "FastPAN2 sampling reads forecast");

  const unread = cacheRun.planForecast("comfyui", "custom:missing-forecast-graph", "forecast");
  assert(!unread.applied && /could not be read/.test(unread.notes.join(" ")), unread.notes.join(" ") || "missing custom graph");

  const shippedInfo = JSON.parse(fs.readFileSync(path.join(process.cwd(), "fixtures/comfyui/object-info-shipped.json"), "utf8"));
  const missingForecast = readiness.checkForecastCache(shippedInfo);
  assert(missingForecast && /v0\.50\.0/.test(missingForecast.nextStep) && /ForecastCache/.test(missingForecast.nextStep), missingForecast?.nextStep || "missing forecast check");
  const forecastInfo = {
    ...shippedInfo,
    ForecastCache: {
      input: {
        required: {
          model: ["MODEL", {}],
          reuse_threshold: ["FLOAT", { default: 0.2 }],
          start_percent: ["FLOAT", { default: 0.15 }],
          end_percent: ["FLOAT", { default: 0.9 }],
          max_skip: ["INT", { default: 2 }],
        },
      },
      output: ["MODEL"],
      name: "ForecastCache",
    },
  };
  assert(readiness.checkForecastCache(forecastInfo) === null, "ForecastCache in object_info passes");
  const flagged = cacheRun.applyForecastCheck(graphRun.assessWorkflows(["svd", "wan"], shippedInfo), shippedInfo);
  const svdRow = flagged.find((row) => row.id === "svd");
  assert(svdRow && svdRow.ok === false && svdRow.missingNodes.some((issue) => /v0\.50\.0/.test(issue.nextStep)), "SVD fails when ForecastCache is missing");
  const wanRow = flagged.find((row) => row.id === "wan");
  assert(wanRow && wanRow.ok === false && wanRow.missingNodes.some((issue) => /v0\.50\.0/.test(issue.nextStep)), "Wan fails when ForecastCache is missing");
  const cleared = cacheRun.applyForecastCheck(graphRun.assessWorkflows(["svd", "wan", "ltx", "ltx25", "minimax-h3", "wan-flf"], forecastInfo), forecastInfo);
  assert(cleared.every((row) => row.ok), `ForecastCache should pass supported graphs\n${cleared.map((row) => row.title + row.missingNodes.map((issue) => issue.nextStep).join(";")).join("\n")}`);

  const settingsBefore = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd" });
  const project = storage.createProject("Forecast");
  const still = storage.saveUpload(project.id, "forecast.png", solidPng(dataDir, "forecast.png", "teal"));
  storage.updateProject(project.id, { stepCache: "forecast", comfyuiWorkflow: "svd" });
  const svdShot = storage.createShot({
    projectId: project.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: still,
    comfyuiWorkflow: "svd",
  });
  const svdKey = keys.desiredClipKey(svdShot);
  storage.updateProject(project.id, { stepCache: null });
  assert(keys.desiredClipKey(storage.getShot(svdShot.id)!) !== svdKey, "applied forecast on SVD changes the content key");
  storage.updateProject(project.id, { stepCache: "forecast", comfyuiWorkflow: "wan" });
  storage.updateShot(svdShot.id, { comfyuiWorkflow: "wan" });
  const wanKey = keys.desiredClipKey(storage.getShot(svdShot.id)!);
  storage.updateProject(project.id, { stepCache: "off" });
  assert(keys.desiredClipKey(storage.getShot(svdShot.id)!) !== wanKey, "turning forecast off changes the content key");
  storage.updateProject(project.id, { stepCache: "forecast" });
  const forecastRender = renderLib.renderShot(svdShot.id);
  assert(forecastRender.ok, `forecast render failed: ${forecastRender.ok ? "" : forecastRender.error}`);
  const mockShot = storage.createShot({
    projectId: project.id,
    prompt: "A second lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: still,
  });
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "wan" });
  const mockRender = renderLib.renderShot(mockShot.id);
  assert(mockRender.ok && /Mock does not use it/.test(mockRender.ok ? mockRender.jobs[0]?.providerNote ?? "" : ""), mockRender.ok ? mockRender.jobs[0]?.providerNote : mockRender.error);

  storage.updateProject(project.id, { stepCache: "forecast" });
  storage.updateShot(svdShot.id, { stepCache: "off", comfyuiWorkflow: null });
  const built = shotlist.buildShotList(project.id);
  assert(built.document.stepCache === "forecast", "export writes project forecast");
  assert(built.document.shots[0]?.stepCache === "off", "export writes the shot override");
  const imported = shotlist.importShotList({ json: shotlist.shotListJson(built.document), files: built.files, source: "json" });
  assert(imported.ok, `forecast import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(storage.getProject(imported.project.id)?.stepCache === "forecast", "import keeps project forecast");
  assert(storage.listShots(imported.project.id)[0]?.stepCache === "off", "import keeps the shot override");
  const omitted = JSON.parse(shotlist.shotListJson(built.document)) as { stepCache?: string; shots: { stepCache?: string }[] };
  delete omitted.stepCache;
  delete omitted.shots[0]?.stepCache;
  const omittedImport = shotlist.importShotList({ json: JSON.stringify(omitted), files: built.files, source: "json" });
  assert(omittedImport.ok, `omitted forecast import failed: ${omittedImport.ok ? "" : omittedImport.errors.join(" | ")}`);
  if (!omittedImport.ok) throw new Error("unreachable");
  assert(omittedImport.project.stepCache == null, "an omitted project setting stays unset");
  assert(storage.listShots(omittedImport.project.id)[0]?.stepCache == null, "an omitted shot setting stays unset");
  const badDoc = JSON.parse(shotlist.shotListJson(built.document)) as { stepCache: string };
  badDoc.stepCache = "easycache";
  const badImport = shotlist.importShotList({ json: JSON.stringify(badDoc), files: built.files, source: "json" });
  assert(!badImport.ok && badImport.errors.some((error) => /stepCache/.test(error)), badImport.ok ? "" : badImport.errors.join(" | "));

  const ready = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(shippedInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: ready.url, comfyuiWorkflow: "wan" });
  storage.updateProject(project.id, { stepCache: "forecast", comfyuiWorkflow: "wan" });
  storage.updateShot(svdShot.id, { stepCache: null, comfyuiWorkflow: "wan" });
  const blocked = await comfy.guardComfyWorkflows(["wan"], [], false, true);
  assert(blocked?.status === 400 && /v0\.50\.0/.test(blocked.error), blocked?.error || "forecast should block");
  const svdBlocked = await comfy.guardComfyWorkflows(["svd"], [], false, true);
  assert(svdBlocked?.status === 400 && /ForecastCache/.test(svdBlocked.error), svdBlocked?.error || "SVD forecast should block");
  await ready.close();

  const passReady = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(forecastInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: passReady.url, comfyuiWorkflow: "wan" });
  const allowed = await comfy.guardComfyWorkflows(["wan", "svd"], [], false, true);
  assert(allowed === null, `forecast should pass when ForecastCache is listed: ${allowed?.error}`);

  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn("npx", ["tsx", "scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: dataDir },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  await passReady.close();

  const failServer = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(shippedInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  const forecastCli = await runCli(["--url", failServer.url, "--workflow", "wan", "--step-cache", "forecast"]);
  const forecastOut = `${forecastCli.stdout}\n${forecastCli.stderr}`;
  assert(forecastCli.status !== 0 && forecastOut.includes("ForecastCache") && /v0\.50\.0/.test(forecastOut), `comfy:check --step-cache forecast fails without the node\n${forecastOut}`);
  const offCli = await runCli(["--url", failServer.url, "--workflow", "wan", "--step-cache", "off"]);
  const offOut = `${offCli.stdout}\n${offCli.stderr}`;
  assert(offCli.status === 0 && /Result: pass/.test(offOut), `comfy:check --step-cache off should not require ForecastCache\n${offOut}`);
  await failServer.close();

  const okServer = await new Promise<{ url: string; close: () => Promise<void> }>((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      if (req.method === "GET" && url.pathname === "/api/object_info") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(forecastInfo));
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("no port"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
  const forecastOk = await runCli(["--url", okServer.url, "--workflow", "svd", "--step-cache", "forecast"]);
  const forecastOkOut = `${forecastOk.stdout}\n${forecastOk.stderr}`;
  assert(forecastOk.status === 0 && /Result: pass/.test(forecastOkOut), `comfy:check --step-cache forecast should pass when ForecastCache is listed\n${forecastOkOut}`);
  await okServer.close();

  storage.saveSettings({
    provider: settingsBefore.provider,
    comfyuiWorkflow: settingsBefore.comfyuiWorkflow,
    comfyLowMemory: settingsBefore.comfyLowMemory,
    comfyuiBaseUrl: settingsBefore.comfyuiBaseUrl,
  });
}

async function checkLoras() {
  const loraLib = await import("../src/lib/loras");
  const graphLib = await import("../src/lib/lora-graph");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const keys = await import("../src/lib/input-key");
  const shotlist = await import("../src/lib/shotlist");
  const storage = await import("../src/lib/storage");

  const empty = loraLib.parseLoraList([], "loras");
  assert(empty.ok && empty.loras.length === 0, "an empty LoRA list is valid");
  const implied = loraLib.parseLoraList([{ name: "style.safetensors" }], "loras");
  assert(implied.ok && implied.loras[0]?.strength === 1, "a missing strength defaults to 1");
  const bounds = loraLib.parseLoraList([{ name: "style.safetensors", strength: -2 }], "loras");
  assert(bounds.ok && bounds.loras[0]?.strength === -2, "strength -2 is allowed");
  const high = loraLib.parseLoraList([{ name: "style.safetensors", strength: 2.1 }], "loras");
  assert(!high.ok && /range is -2 to 2/.test(high.ok ? "" : high.error), "strength above 2 is rejected");
  const pathName = loraLib.parseLoraList([{ name: "../secret.safetensors", strength: 1 }], "loras");
  assert(!pathName.ok && /LoRA folder/.test(pathName.ok ? "" : pathName.error), "a parent path is rejected");
  const tooMany = loraLib.parseLoraList(
    [1, 2, 3, 4, 5].map((index) => ({ name: `lora-${index}.safetensors`, strength: 1 })),
    "loras"
  );
  assert(!tooMany.ok && /limit is 4/.test(tooMany.ok ? "" : tooMany.error), "a fifth LoRA is rejected");
  const nested = loraLib.parseLoraList([{ name: "wan/style.safetensors", strength: 0.6 }], "loras");
  assert(nested.ok, "a subfolder name is the name ComfyUI lists");
  assert(
    loraLib.effectiveLoras({ loras: [{ name: "project.safetensors", strength: 1 }] }, { loras: null })[0]?.name ===
      "project.safetensors",
    "a shot with no list uses the project list"
  );
  assert(
    loraLib.effectiveLoras({ loras: [{ name: "project.safetensors", strength: 1 }] }, { loras: [] }).length === 0,
    "an empty shot list replaces the project list"
  );
  assert(
    loraLib.effectiveLoras(
      { loras: [{ name: "project.safetensors", strength: 1 }] },
      { loras: [{ name: "shot.safetensors", strength: 0.4 }] }
    )[0]?.name === "shot.safetensors",
    "a shot list replaces the project list"
  );
  assert(!loraLib.shouldInjectLoras("svd"), "SVD is not wrapped");
  assert(!loraLib.shouldInjectLoras("custom:harbor"), "a custom graph is not wrapped");
  for (const id of ["wan", "wan-flf", "ltx", "ltx25", "minimax-h3"] as const) {
    assert(loraLib.shouldInjectLoras(id), `${id} loads LoRAs`);
  }

  const stack = [
    { name: "lightx2v_4step.safetensors", strength: 1 },
    { name: "wan/style.safetensors", strength: 0.6 },
  ];
  type Node = { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } };
  function chainFrom(workflow: Record<string, Node>, loaderId: string) {
    const chain: { id: string; name: unknown; strength: unknown }[] = [];
    let current = loaderId;
    for (let step = 0; step < 8; step += 1) {
      const nextId = Object.keys(workflow).find((id) => {
        const model = workflow[id]?.inputs?.model;
        return (
          workflow[id]?.class_type === "LoraLoaderModelOnly" &&
          Array.isArray(model) &&
          model[0] === current &&
          model[1] === 0
        );
      });
      if (!nextId) break;
      chain.push({
        id: nextId,
        name: workflow[nextId]?.inputs?.lora_name,
        strength: workflow[nextId]?.inputs?.strength_model,
      });
      current = nextId;
    }
    return { chain, end: current };
  }

  for (const id of ["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"] as const) {
    const file = run.loadShippedWorkflow(id) as Record<string, Node>;
    const untouched = graphLib.injectModelLoras(file, []);
    assert(untouched === file, `${id} with no LoRAs is the same object`);
    assert(JSON.stringify(untouched) === JSON.stringify(file), `${id} with no LoRAs is byte-identical`);
    const injected = graphLib.injectModelLoras(file, stack);
    if (!loraLib.shouldInjectLoras(id)) {
      assert(injected === file, `${id} stays unchanged when LoRAs are set`);
      continue;
    }
    const loaders = Object.entries(file).filter(
      ([, node]) => node.class_type === "UNETLoader" || node.class_type === "CheckpointLoaderSimple"
    );
    const loraNodes = Object.values(injected).filter((node) => node.class_type === "LoraLoaderModelOnly");
    assert(loraNodes.length === loaders.length * stack.length, `${id} stacks both LoRAs on each diffusion loader`);
    for (const [loaderId] of loaders) {
      const chained = chainFrom(injected, loaderId);
      assert(chained.chain.length === stack.length, `${id} loader ${loaderId} has the full stack`);
      assert(chained.chain[0]?.name === stack[0].name && chained.chain[0]?.strength === 1, `${id} first LoRA`);
      assert(chained.chain[1]?.name === stack[1].name && chained.chain[1]?.strength === 0.6, `${id} second LoRA`);
      const stillLinked = Object.values(injected).some((node) =>
        Object.values(node.inputs ?? {}).some(
          (value) =>
            Array.isArray(value) &&
            value[0] === loaderId &&
            value[1] === 0 &&
            node.class_type !== "LoraLoaderModelOnly"
        )
      );
      assert(!stillLinked, `${id} loader ${loaderId} MODEL output is only read by the first LoRA`);
    }
    for (const [nodeId, node] of Object.entries(file)) {
      const next = injected[nodeId];
      if (!node.inputs || !next?.inputs) continue;
      if ("steps" in node.inputs) assert(next.inputs.steps === node.inputs.steps, `${id} ${nodeId} steps stay`);
      if ("cfg" in node.inputs) assert(next.inputs.cfg === node.inputs.cfg, `${id} ${nodeId} cfg stays`);
      if ("video_cfg" in node.inputs) {
        assert(next.inputs.video_cfg === node.inputs.video_cfg, `${id} ${nodeId} video cfg stays`);
      }
    }
    if (id === "wan-flf") {
      const high = chainFrom(injected, "1");
      const low = chainFrom(injected, "2");
      assert(high.end !== low.end, "Wan 14B high and low noise each get a chain");
      const highNode = Object.values(injected).find((node) => node._meta?.title === "High-noise sampling");
      const lowNode = Object.values(injected).find((node) => node._meta?.title === "Low-noise sampling");
      assert(
        Array.isArray(highNode?.inputs?.model) && highNode.inputs.model[0] === high.end,
        "the high-noise sampler reads the high-noise LoRA chain"
      );
      assert(
        Array.isArray(lowNode?.inputs?.model) && lowNode.inputs.model[0] === low.end,
        "the low-noise sampler reads the low-noise LoRA chain"
      );
    }
    if (id === "ltx") {
      const vaeStill = Object.values(injected).some((node) =>
        Object.values(node.inputs ?? {}).some((value) => Array.isArray(value) && value[0] === "1" && value[1] === 2)
      );
      assert(vaeStill, "LTX keeps the checkpoint VAE output on the checkpoint");
    }
    if (id === "ltx25" || id === "minimax-h3") {
      const end = chainFrom(injected, "1").end;
      const readers = Object.values(injected).filter((node) =>
        Object.values(node.inputs ?? {}).some(
          (value) => Array.isArray(value) && value[0] === end && value[1] === 0 && node.class_type !== "LoraLoaderModelOnly"
        )
      );
      assert(readers.length >= 2, `${id} sends the LoRA stack to every model consumer`);
    }
  }

  const custom = await import("../src/lib/custom-workflow");
  const customFiles = await import("../src/lib/custom-workflow-files");
  const renderLib = await import("../src/lib/render");
  const pair: Record<string, Node> = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "high.safetensors" }, _meta: { title: "High-noise diffusion" } },
    "2": { class_type: "UNETLoader", inputs: { unet_name: "low.safetensors" }, _meta: { title: "Low-noise diffusion" } },
    "3": { class_type: "KSampler", inputs: { model: ["1", 0], steps: 20, cfg: 5 } },
    "4": { class_type: "KSampler", inputs: { model: ["2", 0], steps: 20, cfg: 5 } },
    "5": { class_type: "LoadImage", inputs: { image: "start.png" } },
    "6": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "base.safetensors" } },
    "7": { class_type: "KSampler", inputs: { model: ["6", 1], clip: ["6", 0], steps: 8, cfg: 1 } },
  };
  const pairMap = {
    name: "Pair",
    startImage: { node: "5", input: "image" },
    output: { node: "3" },
    model: [{ node: "1" }, { node: "2", output: 0 }],
  };
  const mapped = custom.validateCustomGraph(pair, pairMap);
  assert(mapped.ok, `pair mapping should validate: ${mapped.ok ? "" : mapped.errors.join(" | ")}`);
  if (!mapped.ok) throw new Error("unreachable");
  assert(mapped.map.model.length === 2 && mapped.map.model[1]?.output === 0, "an omitted output is 0");
  assert(loraLib.workflowLoadsLoras("custom:pair", mapped.map.model), "a named model loads LoRAs");
  const injectedPair = graphLib.injectModelLoras(pair, stack, mapped.map.model);
  const highChain = chainFrom(injectedPair, "1");
  const lowChain = chainFrom(injectedPair, "2");
  assert(highChain.chain.length === stack.length && lowChain.chain.length === stack.length, "each named loader gets the list");
  assert(highChain.chain[0]?.name === stack[0].name && lowChain.chain[1]?.strength === 0.6, "the same list is written on both");
  assert(
    Array.isArray(injectedPair["3"]?.inputs?.model) && injectedPair["3"]?.inputs?.model[0] === highChain.end,
    "the high sampler reads the high chain"
  );
  assert(
    Array.isArray(injectedPair["4"]?.inputs?.model) && injectedPair["4"]?.inputs?.model[0] === lowChain.end,
    "the low sampler reads the low chain"
  );
  assert(injectedPair["3"]?.inputs?.steps === 20 && injectedPair["4"]?.inputs?.cfg === 5, "steps and CFG stay on the custom graph");
  const slotOne = graphLib.injectModelLoras(pair, stack, [{ node: "6", output: 1 }]);
  assert(
    Array.isArray(slotOne["7"]?.inputs?.model) &&
      slotOne["7"]?.inputs?.model[0] !== "6" &&
      slotOne["7"]?.inputs?.clip?.[0] === "6" &&
      slotOne["7"]?.inputs?.clip?.[1] === 0,
    "only the named output is rewired"
  );
  assert(
    Array.isArray(slotOne["lora_6_1"]?.inputs?.model) && slotOne["lora_6_1"]?.inputs?.model[0] === "6" && slotOne["lora_6_1"]?.inputs?.model[1] === 1,
    "the first LoRA reads the named output"
  );

  const plainMap = { name: "Plain", startImage: { node: "5", input: "image" }, output: { node: "3" } };
  const plain = custom.validateCustomGraph(pair, plainMap);
  assert(plain.ok && plain.map.model.length === 0, "a mapping without model has no anchors");
  if (!plain.ok) throw new Error("unreachable");
  assert(!loraLib.workflowLoadsLoras("custom:plain", plain.map.model), "a mapping without model does not load LoRAs");
  const plainBefore = JSON.stringify(pair);
  const plainInjected = graphLib.injectModelLoras(pair, stack, plain.map.model);
  assert(plainInjected === pair && JSON.stringify(pair) === plainBefore, "a custom graph without model is not changed");
  const emptyList = loraLib.effectiveLoras({ loras: stack }, { loras: [] });
  assert(emptyList.length === 0, "an empty shot list loads none");
  const emptyInjected = graphLib.injectModelLoras(pair, emptyList, mapped.map.model);
  assert(emptyInjected === pair, "an empty shot list leaves the custom graph untouched");

  const badNode = custom.validateCustomGraph(pair, { ...pairMap, model: [{ node: "999" }] });
  assert(!badNode.ok, "a bad model node id is refused");
  if (badNode.ok) throw new Error("unreachable");
  assert(
    badNode.errors.some((error) => error === 'model node "999" is not in the graph.'),
    `bad model node was not named\n${badNode.errors.join("\n")}`
  );
  const badOutput = custom.validateCustomGraph(pair, { ...pairMap, model: [{ node: "1", output: 1.5 }] });
  assert(!badOutput.ok && badOutput.errors.some((error) => /output must be a whole number/.test(error)), "a fractional output is refused");
  const imageInfo = {
    UNETLoader: { output: ["MODEL"] },
    LoadImage: { output: ["IMAGE", "MASK"] },
    KSampler: { output: ["LATENT"] },
  };
  const imageErrors = readiness.customModelOutputErrors(pair, [{ node: "5", output: 0 }], imageInfo);
  assert(
    imageErrors.length === 1 && /not MODEL/.test(imageErrors[0]?.message ?? "") && /IMAGE/.test(imageErrors[0]?.message ?? ""),
    `LoadImage is not a MODEL output\n${imageErrors.map((error) => error.message).join("\n")}`
  );
  assert(readiness.customModelOutputErrors(pair, [{ node: "1", output: 0 }], imageInfo).length === 0, "UNETLoader output 0 is MODEL");
  const pastEnd = readiness.customModelOutputErrors(pair, [{ node: "1", output: 2 }], imageInfo);
  assert(pastEnd.length === 1 && /has no output 2/.test(pastEnd[0]?.message ?? ""), "an output past the list is an error");

  const workflowDir = path.join(dataDir, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.writeFileSync(path.join(workflowDir, "lora-plain.api.json"), JSON.stringify(pair));
  fs.writeFileSync(path.join(workflowDir, "lora-plain.map.json"), JSON.stringify(plainMap));
  fs.writeFileSync(path.join(workflowDir, "lora-anchored.api.json"), JSON.stringify(pair));
  fs.writeFileSync(path.join(workflowDir, "lora-anchored.map.json"), JSON.stringify(pairMap));
  fs.writeFileSync(path.join(workflowDir, "lora-image.api.json"), JSON.stringify(pair));
  fs.writeFileSync(
    path.join(workflowDir, "lora-image.map.json"),
    JSON.stringify({ ...plainMap, name: "Image", model: [{ node: "5" }] })
  );
  const imageCheck = run.assessWorkflows(["custom:lora-image"], imageInfo);
  assert(imageCheck.length === 1 && !imageCheck[0]?.ok && imageCheck[0]?.blocksQueue, "comfy:check readiness fails a non-MODEL output");
  assert(
    /not MODEL/.test(imageCheck[0]?.missingNodes.map((issue) => issue.nextStep).join("\n") ?? ""),
    "the readiness row names the output type"
  );
  const modelCheck = run.assessWorkflows(["custom:lora-anchored"], imageInfo);
  const modelText = [
    ...(modelCheck[0]?.missingNodes ?? []),
    ...(modelCheck[0]?.missingModels ?? []),
    ...(modelCheck[0]?.inputBlocks ?? []),
  ]
    .map((issue) => issue.nextStep)
    .join("\n");
  assert(
    !modelText.includes("not MODEL") && !modelText.includes("no output list"),
    `a MODEL output is not a mapping error\n${modelText}`
  );

  const settingsBefore = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd" });
  const noteProject = storage.createProject("Custom LoRA note", "", [{ name: "style.safetensors", strength: 1 }]);
  const noteStill = storage.saveUpload(noteProject.id, "still.png", solidPng(dataDir, "custom-lora-still.png", "teal"));
  const plainShot = storage.createShot({
    projectId: noteProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: noteStill,
    comfyuiWorkflow: "custom:lora-plain",
  });
  const plainKey = keys.desiredClipKey(plainShot);
  storage.updateProject(noteProject.id, { loras: [{ name: "other.safetensors", strength: 0.4 }] });
  assert(keys.desiredClipKey(storage.getShot(plainShot.id)!) === plainKey, "LoRAs do not change the key when the mapping names no model");
  const plainRender = renderLib.renderShot(plainShot.id);
  assert(plainRender.ok, `plain custom render failed: ${plainRender.ok ? "" : plainRender.error}`);
  if (plainRender.ok) {
    assert(
      /LoRAs were not applied/.test(plainRender.jobs[0]?.providerNote ?? "") &&
        /does not name a diffusion model/.test(plainRender.jobs[0]?.providerNote ?? ""),
      `the job note should say LoRAs were not applied\n${plainRender.jobs[0]?.providerNote}`
    );
  }
  const emptyShot = storage.createShot({
    projectId: noteProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: noteStill,
    comfyuiWorkflow: "custom:lora-plain",
    loras: [],
  });
  const clearedRender = renderLib.renderShot(emptyShot.id);
  assert(clearedRender.ok, `empty shot render failed: ${clearedRender.ok ? "" : clearedRender.error}`);
  if (clearedRender.ok) {
    assert(
      !/LoRAs were not applied/.test(clearedRender.jobs[0]?.providerNote ?? ""),
      "an empty shot list does not add the unused-LoRA note"
    );
  }
  storage.updateShot(plainShot.id, { loras: [] });
  const anchoredShot = storage.createShot({
    projectId: noteProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: noteStill,
    comfyuiWorkflow: "custom:lora-anchored",
    loras: null,
  });
  const anchoredBefore = keys.desiredClipKey(anchoredShot);
  storage.updateProject(noteProject.id, { loras: [{ name: "style.safetensors", strength: 1 }] });
  assert(keys.desiredClipKey(storage.getShot(anchoredShot.id)!) !== anchoredBefore, "a mapped model puts LoRAs in the content key");
  const anchoredRender = renderLib.renderShot(anchoredShot.id);
  assert(anchoredRender.ok, `anchored render failed: ${anchoredRender.ok ? "" : anchoredRender.error}`);
  if (anchoredRender.ok) {
    assert(!/LoRAs were not applied/.test(anchoredRender.jobs[0]?.providerNote ?? ""), "a mapped model does not say LoRAs were skipped");
    assert(/mapped model output/.test(anchoredRender.jobs[0]?.providerNote ?? ""), "a mapped model says the list is inserted");
  }
  assert(
    renderLib.lorasForProjectCheck(noteProject.id).some((lora) => lora.name === "style.safetensors"),
    "the project check includes LoRAs for the anchored shot"
  );
  storage.updateShot(anchoredShot.id, { loras: [] });
  storage.updateShot(plainShot.id, { loras: [] });
  assert(renderLib.lorasForProjectCheck(noteProject.id).length === 0, "empty shot lists ask the check for no LoRA files");
  assert(!customFiles.customGraphLoadsLoras("custom:lora-plain"), "the plain graph does not load LoRAs");
  assert(customFiles.customGraphLoadsLoras("custom:lora-anchored"), "the anchored graph loads LoRAs");
  storage.saveSettings({
    provider: settingsBefore.provider,
    comfyuiWorkflow: settingsBefore.comfyuiWorkflow,
    comfyLowMemory: settingsBefore.comfyLowMemory,
  });

  const fixture = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "fixtures", "comfyui", "object-info-loras.json"), "utf8")
  ) as unknown;
  const present = readiness.checkLoraFiles(fixture, [{ name: "lightx2v_4step.safetensors", strength: 1 }]);
  assert(present.ok && !present.blocksQueue, "a listed LoRA file passes the fixture");
  const absent = readiness.checkLoraFiles(fixture, [
    { name: "lightx2v_4step.safetensors", strength: 1 },
    { name: "missing.safetensors", strength: 1 },
  ]);
  assert(!absent.ok && absent.blocksQueue, "a missing LoRA file blocks the queue");
  assert(/missing\.safetensors/.test(absent.missing[0]?.nextStep ?? ""), "the missing file is named");
  assert(/models\/loras/.test(absent.missing[0]?.nextStep ?? ""), "the missing file names models/loras");
  assert(/does not start/.test(absent.missing[0]?.nextStep ?? ""), "the missing file says the render does not start");
  const noNode = readiness.checkLoraFiles({}, [{ name: "lightx2v_4step.safetensors", strength: 1 }]);
  assert(!noNode.ok && /LoraLoaderModelOnly/.test(noNode.missing[0]?.nextStep ?? ""), "a missing LoRA node is reported");
  assert(readiness.checkLoraFiles({}, []).ok, "no requested LoRA does not require the node");
  const combo = {
    LoraLoaderModelOnly: {
      input: { required: { lora_name: ["COMBO", { options: ["only.safetensors"] }] } },
    },
  };
  assert(
    readiness.checkLoraFiles(combo, [{ name: "only.safetensors", strength: 1 }]).ok,
    "a COMBO lora_name list is accepted"
  );
  assert(
    !readiness.checkLoraFiles(combo, [{ name: "other.safetensors", strength: 1 }]).ok,
    "a COMBO list still rejects a missing file"
  );

  const previous = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "wan" });
  const keyProject = storage.createProject("LoRA keys", "");
  const keyStill = storage.getProject(keyProject.id);
  assert(keyStill?.loras.length === 0, "a new project has no LoRAs");
  const keyShot = storage.createShot({
    projectId: keyProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: "uploads/missing.png",
  });
  assert(keyShot.loras === null, "a new shot inherits the project LoRAs");
  const beforeKey = keys.desiredClipKey(keyShot);
  storage.updateProject(keyProject.id, { loras: [{ name: "style.safetensors", strength: 1 }] });
  const withProject = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(beforeKey !== withProject, "a project LoRA changes the ComfyUI content key");
  storage.updateShot(keyShot.id, { loras: [] });
  const cleared = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(cleared === beforeKey, "an empty shot list matches a render with no LoRAs");
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "svd" });
  storage.updateShot(keyShot.id, { loras: null });
  const mockWithout = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  storage.updateProject(keyProject.id, { loras: [{ name: "style.safetensors", strength: 1 }] });
  const mockWith = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(mockWithout === mockWith, "Mock ignores LoRAs in the content key");
  storage.saveSettings({
    provider: previous.provider,
    comfyuiWorkflow: previous.comfyuiWorkflow,
    comfyLowMemory: previous.comfyLowMemory,
  });

  const still = solidPng(dataDir, "lora-still.png", "teal");
  const baseShot = {
    prompt: "A teal card.",
    durationSec: 2,
    preset: "slow-zoom-in",
    enabled: true,
    seed: 3,
    seedPinned: false,
    images: [{ file: "stills/lora.png", role: "start" }],
    chainFromPrevious: false,
    chainFrameBack: 0,
    chainTrimStartFrames: null,
    transition: null,
    evenColour: null,
    comfyuiWorkflow: null,
    comfyLowMemory: null,
  };
  const doc = {
    schema: "stardust.shotlist/1",
    name: "LoRA list",
    description: "",
    styleBase: "",
    provider: "mock",
    comfyuiWorkflow: null,
    comfyLowMemory: null,
    output: { fps: null, width: null, height: null },
    transition: { mode: "cut", fadeSec: 0.5, fadeUnit: "seconds", fadeFrames: 4 },
    chainTrimStartFrames: 1,
    evenColour: false,
    smoothFps: false,
    loras: [{ name: "project-style.safetensors", strength: 0.8 }],
    shots: [
      { ...baseShot, loras: [{ name: "shot-motion.safetensors", strength: -1 }] },
      { ...baseShot, prompt: "A second card.", loras: null },
    ],
  };
  const files = new Map([["stills/lora.png", still]]);
  const imported = shotlist.importShotList({ json: JSON.stringify(doc), files, source: "json" });
  assert(imported.ok, `LoRA shot list import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(imported.project.loras[0]?.name === "project-style.safetensors", "import stores the project LoRA");
  const importedShots = storage.listShots(imported.project.id);
  assert(importedShots[0]?.loras?.[0]?.name === "shot-motion.safetensors", "import stores the shot LoRA");
  assert(importedShots[0]?.loras?.[0]?.strength === -1, "import stores the shot strength");
  assert(importedShots[1]?.loras === null, "a null shot list inherits");
  const exported = shotlist.renderSettingsOf(imported.project.id);
  const again = shotlist.importShotList({
    json: shotlist.shotListJson(shotlist.buildShotList(imported.project.id).document),
    files: shotlist.buildShotList(imported.project.id).files,
    source: "json",
  });
  assert(again.ok, `LoRA round trip failed: ${again.ok ? "" : again.errors.join(" | ")}`);
  if (!again.ok) throw new Error("unreachable");
  assert(
    JSON.stringify(shotlist.renderSettingsOf(again.project.id)) === JSON.stringify(exported),
    "export and import keep the LoRA lists"
  );
  const idsBefore = storage.listProjects().map((project) => project.id);
  const bad = shotlist.importShotList({
    json: JSON.stringify({ ...doc, loras: [{ name: "../no.safetensors", strength: 1 }] }),
    files,
    source: "json",
  });
  assert(!bad.ok, "a bad LoRA name is not imported");
  if (bad.ok) throw new Error("unreachable");
  assert(bad.errors.some((error) => /LoRA folder/.test(error)), `bad LoRA errors: ${bad.errors.join(" | ")}`);
  assert(
    JSON.stringify(storage.listProjects().map((project) => project.id)) === JSON.stringify(idsBefore),
    "a bad LoRA list creates no project"
  );
  const oldDoc = { ...doc, shots: doc.shots.map((shot) => ({ ...shot })) };
  delete (oldDoc as { loras?: unknown }).loras;
  for (const shot of oldDoc.shots) delete (shot as { loras?: unknown }).loras;
  const older = shotlist.importShotList({ json: JSON.stringify(oldDoc), files, source: "json" });
  assert(older.ok, `an older shot list without LoRAs still imports: ${older.ok ? "" : older.errors.join(" | ")}`);
  if (!older.ok) throw new Error("unreachable");
  assert(older.project.loras.length === 0, "an omitted project list means none");
  assert(storage.listShots(older.project.id).every((shot) => shot.loras === null), "an omitted shot list inherits");
}

async function checkSampler() {
  const sampler = await import("../src/lib/sampler");
  const storage = await import("../src/lib/storage");
  const keys = await import("../src/lib/input-key");
  const shotlist = await import("../src/lib/shotlist");
  const preflight = await import("../src/lib/preflight-run");
  const { NextRequest } = await import("next/server");
  const projectsRoute = await import("../src/app/api/projects/route");

  const low = sampler.parseStepsValue(0, "steps");
  assert(!low.ok && /1 to 100/.test(low.ok ? "" : low.error), "steps 0 is rejected");
  const high = sampler.parseStepsValue(101, "steps");
  assert(!high.ok && /is 101/.test(high.ok ? "" : high.error), "steps 101 names the value");
  const fraction = sampler.parseStepsValue(1.5, "steps");
  assert(!fraction.ok && /whole number/.test(fraction.ok ? "" : fraction.error), "steps must be a whole number");
  assert(!sampler.parseStepsValue("8", "steps").ok, "a JSON string is not a step count");
  assert(sampler.parseStepsValue("8", "steps", { allowString: true }).ok, "a form string can be a step count");
  assert(sampler.parseStepsValue(1, "steps").ok && sampler.parseStepsValue(100, "steps").ok, "steps 1 and 100 are allowed");
  const cfgLow = sampler.parseCfgValue(-0.1, "cfg");
  assert(!cfgLow.ok && /0 to 30/.test(cfgLow.ok ? "" : cfgLow.error), "CFG below 0 is rejected");
  const cfgHigh = sampler.parseCfgValue(30.1, "cfg");
  assert(!cfgHigh.ok && /30.1/.test(cfgHigh.ok ? "" : cfgHigh.error), "CFG above 30 names the value");
  assert(!sampler.parseCfgValue(Number.POSITIVE_INFINITY, "cfg").ok, "infinite CFG is rejected");
  const cfgOk = sampler.parseCfgValue(1.5, "cfg");
  assert(cfgOk.ok && cfgOk.cfg === 1.5, "CFG 1.5 is allowed");
  assert(sampler.parseCfgValue(0, "cfg").ok && sampler.parseCfgValue(30, "cfg").ok, "CFG 0 and 30 are allowed");

  assert(
    sampler.effectiveSampler({ steps: 20, cfg: 5 }, { steps: null, cfg: null }).steps === 20 &&
      sampler.effectiveSampler({ steps: 20, cfg: 5 }, { steps: null, cfg: null }).cfg === 5,
    "an unset shot uses the project sampler"
  );
  assert(
    sampler.effectiveSampler({ steps: 20, cfg: 5 }, { steps: 4, cfg: null }).steps === 4 &&
      sampler.effectiveSampler({ steps: 20, cfg: 5 }, { steps: 4, cfg: null }).cfg === 5,
    "a shot step count replaces the project and CFG still inherits"
  );
  assert(
    sampler.effectiveSampler({ steps: null, cfg: null }, { steps: null, cfg: null }).steps == null,
    "unset on both sides keeps the graph default"
  );

  const badProject = await projectsRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Bad steps", steps: 0 }),
    })
  );
  const badBody = (await badProject.json()) as { error?: string };
  assert(badProject.status === 400 && /1 to 100/.test(badBody.error || ""), badBody.error || "steps API");
  const made = await projectsRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/projects", {
      method: "POST",
      body: JSON.stringify({ name: "Sampler", steps: 8, cfg: 1 }),
    })
  );
  const madeBody = (await made.json()) as { id?: string; steps?: number; cfg?: number };
  assert(made.status === 201 && madeBody.steps === 8 && madeBody.cfg === 1, "create project stores steps and CFG");
  const shotRoute = await import("../src/app/api/projects/[id]/shots/[shotId]/route");
  const apiShot = storage.createShot({
    projectId: madeBody.id || "",
    prompt: "A card.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: "uploads/missing.png",
  });
  const badShot = await shotRoute.PATCH(
    new NextRequest(`http://127.0.0.1:3000/api/projects/${madeBody.id}/shots/${apiShot.id}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ cfg: 40 }),
    }),
    { params: { id: madeBody.id || "", shotId: apiShot.id } }
  );
  const badShotBody = (await badShot.json()) as { error?: string };
  assert(badShot.status === 400 && /0 to 30/.test(badShotBody.error || ""), badShotBody.error || "cfg API");
  assert(storage.getShot(apiShot.id)?.cfg == null, "a rejected CFG is not stored");

  function loadGraph(name: string) {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows", name), "utf8")) as Record<
      string,
      { class_type?: string; inputs?: Record<string, unknown> }
    >;
  }
  const same = loadGraph("comfyui-svd-i2v.api.json");
  assert(sampler.applyShippedSampler(same, { steps: null, cfg: null }).workflow === same, "an empty override is the same object");

  const svd = sampler.applyShippedSampler(loadGraph("comfyui-svd-i2v.api.json"), { steps: 8, cfg: 1 });
  assert(svd.workflow["5"]?.inputs?.steps === 8 && svd.workflow["5"]?.inputs?.cfg === 1, "SVD KSampler takes steps and CFG");
  assert(svd.workflow["4"]?.inputs?.min_cfg === 1, "SVD linear guidance min_cfg stays");
  assert(svd.notes.length === 0, "SVD applies both overrides");

  const wan = sampler.applyShippedSampler(loadGraph("comfyui-wan22-ti2v-5b.api.json"), { steps: 6, cfg: 1 });
  assert(wan.workflow["9"]?.inputs?.steps === 6 && wan.workflow["9"]?.inputs?.cfg === 1, "Wan 5B KSampler takes steps and CFG");
  assert(wan.notes.length === 0, "Wan 5B applies both overrides");

  const flf = sampler.applyShippedSampler(loadGraph("comfyui-wan22-14b-flf2v.api.json"), { steps: 4, cfg: 1 });
  assert(flf.workflow["12"]?.inputs?.steps === 4 && flf.workflow["13"]?.inputs?.steps === 4, "both Wan 14B stages use the new total");
  assert(flf.workflow["12"]?.inputs?.end_at_step === 2 && flf.workflow["13"]?.inputs?.start_at_step === 2, "a 4-step schedule keeps the halfway split");
  assert(flf.workflow["13"]?.inputs?.end_at_step === 10000, "the low-noise stage still runs to the end");
  assert(flf.workflow["12"]?.inputs?.cfg === 1 && flf.workflow["13"]?.inputs?.cfg === 1, "CFG is written on both stages");
  assert(flf.workflow["12"]?.inputs?.start_at_step === 0, "the high-noise stage still starts at 0");
  const flfFive = sampler.applyShippedSampler(loadGraph("comfyui-wan22-14b-flf2v.api.json"), { steps: 5, cfg: null });
  assert(flfFive.workflow["12"]?.inputs?.end_at_step === 3 && flfFive.workflow["13"]?.inputs?.start_at_step === 3, "5 steps round the halfway split to 3");
  assert(flfFive.workflow["12"]?.inputs?.cfg === 4, "CFG stays when only steps are set");
  const flfOne = sampler.applyShippedSampler(loadGraph("comfyui-wan22-14b-flf2v.api.json"), { steps: 1, cfg: null });
  assert(flfOne.applied.steps === 2 && flfOne.workflow["12"]?.inputs?.end_at_step === 1, "one requested step becomes one step in each stage");
  assert(flfOne.notes.some((note) => /at least 1 step/.test(note)), "the raised step count is reported");
  const uneven = sampler.applyShippedSampler(
    {
      a: {
        class_type: "KSamplerAdvanced",
        inputs: { steps: 20, cfg: 4, start_at_step: 0, end_at_step: 6, noise_seed: 1 },
      },
      b: {
        class_type: "KSamplerAdvanced",
        inputs: { steps: 20, cfg: 4, start_at_step: 6, end_at_step: 10000, noise_seed: 1 },
      },
    },
    { steps: 10, cfg: null }
  );
  assert(uneven.workflow.a?.inputs?.end_at_step === 3 && uneven.workflow.b?.inputs?.start_at_step === 3, "a 6/20 split stays at that fraction");

  const ltx = sampler.applyShippedSampler(loadGraph("comfyui-ltx23-i2v.api.json"), { steps: 4, cfg: 2 });
  const scheduler = Object.values(ltx.workflow).find((node) => node.class_type === "LTXVScheduler");
  const guider = Object.values(ltx.workflow).find((node) => node.class_type === "CFGGuider");
  assert(scheduler?.inputs?.steps === 4 && guider?.inputs?.cfg === 2, "LTX-2.3 writes scheduler steps and CFGGuider cfg");
  assert(ltx.notes.length === 0, "LTX-2.3 applies both overrides");

  const ltx25 = sampler.applyShippedSampler(loadGraph("comfyui-ltx25-i2v.api.json"), { steps: 4, cfg: 2 });
  const sigmas = Object.values(ltx25.workflow).filter((node) => node.class_type === "ManualSigmas");
  assert(sigmas.length >= 2 && sigmas.every((node) => typeof node.inputs?.sigmas === "string"), "LTX-2.5 keeps its sigma list");
  assert(ltx25.applied.steps == null && ltx25.notes.some((note) => /ManualSigmas/.test(note) && /Steps 4/.test(note)), "LTX-2.5 reports the unused step count");
  const dual = Object.values(ltx25.workflow).filter((node) => node.class_type === "LTXVDualCFGGuider");
  assert(
    dual.length >= 2 && dual.every((node) => node.inputs?.video_cfg === 2 && node.inputs?.audio_cfg === 2),
    "LTX-2.5 writes CFG onto video_cfg and audio_cfg"
  );

  const h3 = sampler.applyShippedSampler(loadGraph("comfyui-minimax-h3-i2v.api.json"), { steps: 6, cfg: 1 });
  const basic = Object.values(h3.workflow).find((node) => node.class_type === "BasicScheduler");
  assert(basic?.inputs?.steps === 6, "MiniMax H3 writes BasicScheduler steps");
  assert(h3.applied.cfg == null && h3.notes.some((note) => /BasicGuider/.test(note) && /CFG 1/.test(note)), "MiniMax H3 reports the unused CFG");

  const customGraph = {
    "9": { class_type: "KSampler", inputs: { seed: 0, steps: 20, cfg: 5 } },
  };
  const mapped = sampler.applyCustomSampler(customGraph, { steps: { node: "9", input: "steps" }, cfg: { node: "9", input: "cfg" } }, { steps: 8, cfg: 1 });
  assert(mapped.workflow["9"]?.inputs?.steps === 8 && mapped.workflow["9"]?.inputs?.cfg === 1 && mapped.notes.length === 0, "a mapped custom graph writes both");
  const unmapped = sampler.applyCustomSampler(customGraph, { steps: null, cfg: null }, { steps: 8, cfg: 1 });
  assert(unmapped.workflow === customGraph, "an unmapped custom graph is not rewritten");
  assert(unmapped.notes.some((note) => /steps input/.test(note)) && unmapped.notes.some((note) => /cfg input/.test(note)), "an unmapped custom graph names both");

  const previous = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "wan" });
  const keyProject = storage.createProject("Sampler keys", "");
  const keyShot = storage.createShot({
    projectId: keyProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: "uploads/missing.png",
  });
  const beforeKey = keys.desiredClipKey(keyShot);
  storage.updateProject(keyProject.id, { steps: 8 });
  const withSteps = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(beforeKey !== withSteps, "Wan steps change the content key");
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "minimax-h3" });
  storage.updateProject(keyProject.id, { steps: null, cfg: 1 });
  const h3Cfg = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  storage.updateProject(keyProject.id, { cfg: 2 });
  const h3Cfg2 = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(h3Cfg === h3Cfg2, "MiniMax CFG is not part of the content key");
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "svd" });
  storage.updateProject(keyProject.id, { steps: null, cfg: null });
  const mockBefore = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  storage.updateProject(keyProject.id, { steps: 4, cfg: 1 });
  const mockAfter = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(mockBefore === mockAfter, "Mock does not put steps or CFG in the content key");
  const noted = preflight.preflightStoredProject(
    storage.getProject(keyProject.id)!,
    storage.listShots(keyProject.id),
    storage.getSettings()
  );
  assert(noted.notes.some((note) => /does not use/.test(note.note) && /Steps 4/.test(note.note)), "Mock preflight says the values are stored");
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "ltx25" });
  const ltxNote = preflight.preflightStoredProject(
    storage.getProject(keyProject.id)!,
    storage.listShots(keyProject.id),
    storage.getSettings()
  );
  assert(ltxNote.notes.some((note) => /ManualSigmas/.test(note.note)), "LTX-2.5 preflight names the unused step count");
  assert(!ltxNote.notes.some((note) => /CFG 1 was not applied/.test(note.note)), "LTX-2.5 preflight does not drop CFG");
  storage.saveSettings({
    provider: previous.provider,
    comfyuiWorkflow: previous.comfyuiWorkflow,
    comfyLowMemory: previous.comfyLowMemory,
  });

  const falSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/providers/fal.ts"), "utf8");
  const replicateSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/providers/replicate.ts"), "utf8");
  assert(!/num_inference_steps|guidance/.test(falSrc), "the fal request is left untouched");
  assert(!/num_inference_steps|guidance/.test(replicateSrc), "the Replicate request is left untouched");
  assert(/not sent/.test(sampler.hostSamplerSentence("fal", { steps: 8, cfg: 1 })), "fal says the values are not sent");
  assert(/not sent/.test(sampler.hostSamplerSentence("replicate", { steps: null, cfg: 1 })), "Replicate says CFG is not sent");

  const still = solidPng(dataDir, "sampler-still.png", "teal");
  const baseShot = {
    prompt: "A teal card.",
    durationSec: 2,
    preset: "slow-zoom-in",
    enabled: true,
    seed: 3,
    seedPinned: false,
    images: [{ file: "stills/sampler.png", role: "start" }],
    chainFromPrevious: false,
    chainFrameBack: 0,
    chainTrimStartFrames: null,
    transition: null,
    evenColour: null,
    comfyuiWorkflow: null,
    comfyLowMemory: null,
  };
  const doc = {
    schema: "stardust.shotlist/1",
    name: "Sampler list",
    description: "",
    styleBase: "",
    provider: "mock",
    comfyuiWorkflow: null,
    comfyLowMemory: null,
    output: { fps: null, width: null, height: null },
    transition: { mode: "cut", fadeSec: 0.5, fadeUnit: "seconds", fadeFrames: 4 },
    chainTrimStartFrames: 1,
    evenColour: false,
    smoothFps: false,
    steps: 8,
    cfg: 1,
    shots: [
      { ...baseShot, steps: 4, cfg: 2 },
      { ...baseShot, prompt: "A second card." },
    ],
  };
  const files = new Map([["stills/sampler.png", still]]);
  const imported = shotlist.importShotList({ json: JSON.stringify(doc), files, source: "json" });
  assert(imported.ok, `sampler shot list import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(imported.project.steps === 8 && imported.project.cfg === 1, "import stores the project sampler");
  const importedShots = storage.listShots(imported.project.id);
  assert(importedShots[0]?.steps === 4 && importedShots[0]?.cfg === 2, "import stores the shot sampler");
  assert(importedShots[1]?.steps == null && importedShots[1]?.cfg == null, "an omitted shot sampler inherits");
  const packed = shotlist.shotListJson(shotlist.buildShotList(imported.project.id).document);
  assert(packed.includes('"steps": 4') && !/"steps": null/.test(packed), "export writes steps only when set");
  const again = shotlist.importShotList({
    json: packed,
    files: shotlist.buildShotList(imported.project.id).files,
    source: "json",
  });
  assert(again.ok, `sampler round trip failed: ${again.ok ? "" : again.errors.join(" | ")}`);
  if (!again.ok) throw new Error("unreachable");
  assert(
    JSON.stringify(shotlist.renderSettingsOf(again.project.id)) ===
      JSON.stringify(shotlist.renderSettingsOf(imported.project.id)),
    "export and import keep steps and CFG"
  );
  const idsBefore = storage.listProjects().map((project) => project.id);
  const badList = shotlist.importShotList({
    json: JSON.stringify({ ...doc, steps: 0, shots: [{ ...doc.shots[0], cfg: 40 }, doc.shots[1]] }),
    files,
    source: "json",
  });
  assert(!badList.ok, "invalid sampler values are not imported");
  if (badList.ok) throw new Error("unreachable");
  assert(badList.errors.some((error) => /1 to 100/.test(error)) && badList.errors.some((error) => /0 to 30/.test(error)), badList.errors.join(" | "));
  assert(
    JSON.stringify(storage.listProjects().map((project) => project.id)) === JSON.stringify(idsBefore),
    "a bad sampler list creates no project"
  );
  const oldDoc = JSON.parse(JSON.stringify(doc)) as { steps?: unknown; cfg?: unknown; shots: { steps?: unknown; cfg?: unknown }[] };
  delete oldDoc.steps;
  delete oldDoc.cfg;
  for (const shot of oldDoc.shots) {
    delete shot.steps;
    delete shot.cfg;
  }
  const legacy = shotlist.importShotList({ json: JSON.stringify(oldDoc), files, source: "json" });
  assert(legacy.ok, `an older shot list failed: ${legacy.ok ? "" : legacy.errors.join(" | ")}`);
  if (!legacy.ok) throw new Error("unreachable");
  assert(legacy.project.steps == null && legacy.project.cfg == null, "an omitted sampler stays unset");
}

async function checkNegativePrompt() {
  const negative = await import("../src/lib/negative-prompt");
  const negativeRun = await import("../src/lib/negative-prompt-run");
  const custom = await import("../src/lib/custom-workflow");
  const storage = await import("../src/lib/storage");
  const keys = await import("../src/lib/input-key");
  const shotlist = await import("../src/lib/shotlist");
  const preflight = await import("../src/lib/preflight-run");
  const renderLib = await import("../src/lib/render");
  const { NextRequest } = await import("next/server");
  const projectsRoute = await import("../src/app/api/projects/route");
  const projectRoute = await import("../src/app/api/projects/[id]/route");
  const shotRoute = await import("../src/app/api/projects/[id]/shots/[shotId]/route");

  assert(negative.effectiveNegativePrompt({ negativePrompt: null }, { negativePrompt: null }) == null, "both unset keeps the graph default");
  assert(
    negative.effectiveNegativePrompt({ negativePrompt: "project blur" }, { negativePrompt: null }) === "project blur",
    "a shot inherits the project negative prompt"
  );
  assert(
    negative.effectiveNegativePrompt({ negativePrompt: "project blur" }, { negativePrompt: "shot blur" }) === "shot blur",
    "a shot negative prompt replaces the project"
  );
  assert(negative.parseNegativePromptValue("  blurry  ").ok && negative.parseNegativePromptValue("  blurry  ").ok, "trim is allowed");
  const trimmed = negative.parseNegativePromptValue("  blurry  ");
  assert(trimmed.ok && trimmed.value === "blurry", "override text is trimmed");
  const blank = negative.parseNegativePromptValue("   ");
  assert(blank.ok && blank.value == null, "blank text is unset");
  const empty = negative.parseNegativePromptValue("");
  assert(empty.ok && empty.value == null, "an empty string is unset");
  assert(!negative.parseNegativePromptValue(12).ok, "a number is not a negative prompt");
  assert(negative.parseNegativePromptValue(null).ok && negative.parseNegativePromptValue(null).ok, "null is unset");

  function loadGraph(name: string) {
    return JSON.parse(fs.readFileSync(path.join(process.cwd(), "workflows", name), "utf8")) as Record<
      string,
      { class_type?: string; inputs?: Record<string, unknown> }
    >;
  }

  const wanBuiltIn = "blurry, static, overexposed, low quality, text, watermark";
  const ltx25BuiltIn = "pc game, console game, video game, cartoon, childish, ugly";
  const same = loadGraph("comfyui-wan22-ti2v-5b.api.json");
  assert(negative.applyShippedNegativePrompt(same, "wan", null).workflow === same, "an empty override is the same object");
  assert(same["6"]?.inputs?.text === wanBuiltIn, "Wan keeps its built-in negative when unset");

  const wan = negative.applyShippedNegativePrompt(loadGraph("comfyui-wan22-ti2v-5b.api.json"), "wan", "no text, no watermark");
  assert(wan.workflow["6"]?.inputs?.text === "no text, no watermark" && wan.applied === "no text, no watermark", "Wan writes node 6");
  assert(wan.workflow["5"]?.inputs?.text === "", "Wan positive prompt stays");

  const flf = negative.applyShippedNegativePrompt(loadGraph("comfyui-wan22-14b-flf2v.api.json"), "wan-flf", "static, watermark");
  assert(flf.workflow["8"]?.inputs?.text === "static, watermark" && flf.applied === "static, watermark", "Wan FLF writes node 8");

  const ltx = negative.applyShippedNegativePrompt(loadGraph("comfyui-ltx23-i2v.api.json"), "ltx", "blurry, watermark");
  assert(ltx.workflow["5"]?.inputs?.text === "blurry, watermark" && ltx.applied === "blurry, watermark", "LTX-2.3 writes node 5");

  const ltx25 = negative.applyShippedNegativePrompt(loadGraph("comfyui-ltx25-i2v.api.json"), "ltx25", "blurry, low quality");
  assert(ltx25.workflow["6"]?.inputs?.text === "blurry, low quality", "LTX-2.5 writes node 6");
  assert(loadGraph("comfyui-ltx25-i2v.api.json")["6"]?.inputs?.text === ltx25BuiltIn, "the shipped LTX-2.5 file still has its built-in negative");

  const svd = negative.applyShippedNegativePrompt(loadGraph("comfyui-svd-i2v.api.json"), "svd", "blurry");
  assert(svd.applied == null && svd.notes.some((note) => /SVD has no negative/.test(note)), "SVD is left alone");
  const h3 = negative.applyShippedNegativePrompt(loadGraph("comfyui-minimax-h3-i2v.api.json"), "minimax-h3", "blurry");
  assert(h3.applied == null && h3.notes.some((note) => /MiniMax H3 has no negative/.test(note)), "MiniMax H3 is left alone");

  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const workflowDir = path.join(process.env.STAR_DUST_DATA || "", "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  for (const slug of ["hunyuan-video-1.5-720p-i2v", "vimoo-v1-ti2v-lite-distilled"]) {
    fs.copyFileSync(path.join(exampleDir, `${slug}.api.json`), path.join(workflowDir, `${slug}.api.json`));
    fs.copyFileSync(path.join(exampleDir, `${slug}.map.json`), path.join(workflowDir, `${slug}.map.json`));
  }

  const hunyuanApi = JSON.parse(fs.readFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.api.json"), "utf8"));
  const hunyuanMap = JSON.parse(fs.readFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.map.json"), "utf8"));
  const hunyuan = custom.validateCustomGraph(hunyuanApi, hunyuanMap);
  assert(hunyuan.ok, hunyuan.ok ? "" : hunyuan.errors.join(" | "));
  if (!hunyuan.ok) throw new Error("unreachable");
  const hunyuanBefore = hunyuan.nodes["93"]?.inputs?.text;
  const hunyuanKept = custom.injectCustomWorkflow(hunyuan.nodes, hunyuan.map, {
    imageName: "start.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 2,
    width: 320,
    height: 180,
    lowMemory: false,
  });
  assert(hunyuanKept["93"]?.inputs?.text === hunyuanBefore, "Hunyuan keeps the export negative when unset");
  const hunyuanWrote = custom.injectCustomWorkflow(hunyuan.nodes, hunyuan.map, {
    imageName: "start.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 2,
    width: 320,
    height: 180,
    lowMemory: false,
    negativePrompt: "blurry, watermark",
  });
  assert(hunyuanWrote["93"]?.inputs?.text === "blurry, watermark", "Hunyuan writes the mapped negative prompt");
  const hunyuanApplied = negative.applyCustomNegativePrompt(hunyuan.nodes, hunyuan.map, "low quality");
  assert(hunyuanApplied.applied === "low quality" && hunyuanApplied.workflow["93"]?.inputs?.text === "low quality", "a mapped custom graph writes the override");

  const vimooApi = JSON.parse(fs.readFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.api.json"), "utf8"));
  const vimooMap = JSON.parse(fs.readFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.map.json"), "utf8"));
  const vimoo = custom.validateCustomGraph(vimooApi, vimooMap);
  assert(vimoo.ok, vimoo.ok ? "" : vimoo.errors.join(" | "));
  if (!vimoo.ok) throw new Error("unreachable");
  const vimooSkip = negative.applyCustomNegativePrompt(vimoo.nodes, vimoo.map, "blurry");
  assert(vimooSkip.applied == null && vimooSkip.notes.some((note) => /does not name a negativePrompt/.test(note)), "Vimoo leaves an unmapped negative alone");

  const plannedHunyuan = negativeRun.planNegativePrompt("comfyui", "custom:hunyuan-video-1.5-720p-i2v", "no text");
  assert(plannedHunyuan.applied === "no text", "plan writes a mapped custom negative");
  const plannedVimoo = negativeRun.planNegativePrompt("comfyui", "custom:vimoo-v1-ti2v-lite-distilled", "no text");
  assert(plannedVimoo.applied == null && plannedVimoo.notes.some((note) => /does not name a negativePrompt/.test(note)), "plan notes an unmapped custom negative");
  const plannedMock = negativeRun.planNegativePrompt("mock", "wan", "blurry");
  assert(plannedMock.applied == null && plannedMock.notes.some((note) => /Mock does not use it/.test(note)), "Mock stores and does not use it");
  const plannedFal = negativeRun.planNegativePrompt("fal", "wan", "blurry");
  assert(plannedFal.applied == null && plannedFal.notes.some((note) => /fal request has no negative-prompt field/.test(note)), "fal does not send it");
  const plannedRep = negativeRun.planNegativePrompt("replicate", "wan", "blurry");
  assert(plannedRep.applied == null && plannedRep.notes.some((note) => /Replicate request has no negative-prompt field/.test(note)), "Replicate does not send it");

  const falSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/providers/fal.ts"), "utf8");
  const replicateSrc = fs.readFileSync(path.join(process.cwd(), "src/lib/providers/replicate.ts"), "utf8");
  assert(!/negativePrompt|negative_prompt/.test(falSrc), "the fal request is left untouched");
  assert(!/negativePrompt|negative_prompt/.test(replicateSrc), "the Replicate request is left untouched");

  const made = await projectsRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Negative", negativePrompt: "  blurry, watermark  " }),
    })
  );
  const madeBody = (await made.json()) as { id?: string; negativePrompt?: string | null };
  assert(made.status === 201 && madeBody.negativePrompt === "blurry, watermark", "create project stores a trimmed negative prompt");
  const badMade = await projectsRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Bad negative", negativePrompt: 4 }),
    })
  );
  assert(badMade.status === 400, "a numeric negative prompt is rejected");

  const apiProject = storage.getProject(madeBody.id!);
  assert(apiProject?.negativePrompt === "blurry, watermark", "the stored project keeps the override");
  const patched = await projectRoute.PATCH(
    new NextRequest(`http://127.0.0.1:3000/api/projects/${apiProject!.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ negativePrompt: null }),
    }),
    { params: { id: apiProject!.id } }
  );
  assert(patched.status === 200 && storage.getProject(apiProject!.id)?.negativePrompt == null, "PATCH null clears the project override");

  const still = storage.saveUpload(apiProject!.id, "negative.png", solidPng(dataDir, "negative.png", "teal"));
  const apiShot = storage.createShot({
    projectId: apiProject!.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: still,
  });
  const shotPatch = await shotRoute.PATCH(
    new NextRequest(`http://127.0.0.1:3000/api/projects/${apiProject!.id}/shots/${apiShot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ negativePrompt: "shot blur" }),
    }),
    { params: { id: apiProject!.id, shotId: apiShot.id } }
  );
  assert(shotPatch.status === 200 && storage.getShot(apiShot.id)?.negativePrompt === "shot blur", "shot PATCH stores the override");
  const blankShot = await shotRoute.PATCH(
    new NextRequest(`http://127.0.0.1:3000/api/projects/${apiProject!.id}/shots/${apiShot.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ negativePrompt: "   " }),
    }),
    { params: { id: apiProject!.id, shotId: apiShot.id } }
  );
  assert(blankShot.status === 200 && storage.getShot(apiShot.id)?.negativePrompt == null, "blank shot text stores unset");

  const previous = storage.getSettings();
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "wan" });
  const keyProject = storage.createProject("Negative keys", "");
  const keyStill = storage.saveUpload(keyProject.id, "negative-key.png", solidPng(dataDir, "negative-key.png", "teal"));
  const keyShot = storage.createShot({
    projectId: keyProject.id,
    prompt: "A lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: keyStill,
  });
  const beforeKey = keys.desiredClipKey(keyShot);
  storage.updateProject(keyProject.id, { negativePrompt: null });
  assert(keys.desiredClipKey(storage.getShot(keyShot.id)!) === beforeKey, "a null negative prompt leaves the content key unchanged");
  storage.updateProject(keyProject.id, { negativePrompt: "blurry, watermark" });
  const withNegative = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  assert(beforeKey !== withNegative, "an applied Wan negative prompt changes the content key");
  storage.updateShot(keyShot.id, { negativePrompt: "shot only" });
  assert(keys.desiredClipKey(storage.getShot(keyShot.id)!) !== withNegative, "a shot override changes the content key");
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd" });
  storage.updateShot(keyShot.id, { negativePrompt: null, comfyuiWorkflow: "svd" });
  const svdBefore = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  storage.updateProject(keyProject.id, { negativePrompt: "blurry" });
  assert(keys.desiredClipKey(storage.getShot(keyShot.id)!) === svdBefore, "SVD does not put a skipped negative prompt in the content key");
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "svd" });
  const mockBefore = keys.desiredClipKey(storage.getShot(keyShot.id)!);
  storage.updateProject(keyProject.id, { negativePrompt: "blurry, again" });
  assert(keys.desiredClipKey(storage.getShot(keyShot.id)!) === mockBefore, "Mock does not put a negative prompt in the content key");

  const noted = preflight.preflightStoredProject(
    storage.getProject(keyProject.id)!,
    storage.listShots(keyProject.id),
    storage.getSettings()
  );
  assert(noted.notes.some((note) => /does not use/.test(note.note) && /Negative prompt/.test(note.note)), "Mock preflight says the negative prompt is stored");
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd" });
  const svdNote = preflight.preflightStoredProject(
    storage.getProject(keyProject.id)!,
    storage.listShots(keyProject.id),
    storage.getSettings()
  );
  assert(svdNote.notes.some((note) => /SVD has no negative/.test(note.note)), "SVD preflight names the unused negative prompt");

  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "wan" });
  storage.updateProject(keyProject.id, { negativePrompt: "blurry, watermark" });
  const mockShot = storage.createShot({
    projectId: keyProject.id,
    prompt: "A second lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: storage.saveUpload(keyProject.id, "negative-mock.png", solidPng(dataDir, "negative-mock.png", "navy")),
  });
  const mockRender = renderLib.renderShot(mockShot.id);
  assert(
    mockRender.ok && /Mock does not use it/.test(mockRender.ok ? mockRender.jobs[0]?.providerNote ?? "" : ""),
    mockRender.ok ? mockRender.jobs[0]?.providerNote : mockRender.error
  );

  storage.updateProject(keyProject.id, { negativePrompt: "project blur" });
  storage.updateShot(keyShot.id, { negativePrompt: "shot blur", comfyuiWorkflow: null });
  const built = shotlist.buildShotList(keyProject.id);
  assert(built.document.negativePrompt === "project blur", "export writes the project negative prompt");
  assert(built.document.shots.find((shot) => shot.negativePrompt === "shot blur"), "export writes the shot override");
  const packed = shotlist.shotListJson(built.document);
  assert(packed.includes('"negativePrompt": "project blur"') && !/"negativePrompt": null/.test(packed), "export omits a null negative prompt");
  const imported = shotlist.importShotList({ json: packed, files: built.files, source: "json" });
  assert(imported.ok, `negative import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(storage.getProject(imported.project.id)?.negativePrompt === "project blur", "import keeps the project negative prompt");
  assert(
    storage.listShots(imported.project.id).some((shot) => shot.negativePrompt === "shot blur"),
    "import keeps the shot override"
  );
  const omitted = JSON.parse(packed) as { negativePrompt?: string; shots: { negativePrompt?: string }[] };
  delete omitted.negativePrompt;
  for (const shot of omitted.shots) delete shot.negativePrompt;
  const omittedImport = shotlist.importShotList({ json: JSON.stringify(omitted), files: built.files, source: "json" });
  assert(omittedImport.ok, `omitted negative import failed: ${omittedImport.ok ? "" : omittedImport.errors.join(" | ")}`);
  if (!omittedImport.ok) throw new Error("unreachable");
  assert(omittedImport.project.negativePrompt == null, "an omitted project setting stays unset");
  assert(storage.listShots(omittedImport.project.id).every((shot) => shot.negativePrompt == null), "an omitted shot setting stays unset");
  const badDoc = JSON.parse(packed) as { negativePrompt: unknown };
  badDoc.negativePrompt = 9;
  const badImport = shotlist.importShotList({ json: JSON.stringify(badDoc), files: built.files, source: "json" });
  assert(!badImport.ok && badImport.errors.some((error) => /negativePrompt/.test(error)), badImport.ok ? "" : badImport.errors.join(" | "));

  storage.saveSettings({
    provider: previous.provider,
    comfyuiWorkflow: previous.comfyuiWorkflow,
    comfyLowMemory: previous.comfyLowMemory,
  });
}

async function checkShotBatch() {
  const batch = await import("../src/lib/shot-batch");
  const storage = await import("../src/lib/storage");
  const { NextRequest } = await import("next/server");
  const route = await import("../src/app/api/projects/[id]/shots/batch/route");
  const { MINOR_SEXUAL_REFUSAL } = await import("../src/lib/safety");

  assert(batch.MAX_BATCH_SHOTS === 40, "the batch limit is 40");
  assert(batch.naturalCompare("shot2.png", "shot10.png") < 0, "shot2 comes before shot10");
  assert(batch.naturalCompare("Shot10.png", "shot2.png") > 0, "case does not put Shot10 first");
  assert(batch.promptFromStillName("shot10.png") === "shot10", "an empty prompt uses the file name");
  assert(batch.promptFromStillName("my.still.jpeg") === "my.still", "only the last extension is removed");
  const tied = batch.sortByFileName([
    { name: "a.png", id: "second" },
    { name: "a.png", id: "first" },
  ]);
  assert(tied[0]?.id === "second" && tied[1]?.id === "first", "equal names keep their order");
  const named = batch.batchAddedText(2, [{ name: "notes.txt", error: "not an image" }]);
  assert(
    named.startsWith("Added 2 shots.") && named.includes("notes.txt (not an image)") && named.endsWith("Nothing was rendered."),
    named
  );

  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64"
  );

  function uploadNames(projectId: string): string[] {
    const dir = path.join(dataDir, "uploads", projectId);
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir);
  }

  async function postBatch(
    projectId: string,
    files: { name: string; bytes: Buffer }[],
    fields: Record<string, string> = {}
  ) {
    const form = new FormData();
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    for (const file of files) {
      form.append("images", new File([new Uint8Array(file.bytes)], file.name), file.name);
    }
    const res = await route.POST(
      new NextRequest(`http://127.0.0.1:3000/api/projects/${projectId}/shots/batch`, {
        method: "POST",
        body: form,
      }),
      { params: { id: projectId } }
    );
    const body = (await res.json()) as {
      error?: string;
      refused?: boolean;
      added?: number;
      appendedAfter?: number;
      rejected?: { name: string; error: string }[];
      shots?: { id: string; prompt: string; position: number }[];
    };
    return { status: res.status, body };
  }

  const providerBefore = storage.getSettings().provider;
  const order = storage.createProject("Batch order");
  storage.createShot({
    projectId: order.id,
    prompt: "already here",
    presetId: "slow-zoom-in",
    durationSec: 3,
  });
  const jobsBefore = storage.listJobs(order.id).length;
  const ordered = await postBatch(
    order.id,
    [
      { name: "shot10.png", bytes: png },
      { name: "shot2.png", bytes: png },
      { name: "shot1.png", bytes: png },
    ],
    {
      prompt: "A lantern drifts",
      durationSec: "5",
      presetId: "slow-zoom-out",
      comfyuiWorkflow: "wan",
    }
  );
  assert(ordered.status === 201 && ordered.body.added === 3, `batch add ${ordered.status} ${ordered.body.error || ""}`);
  assert(ordered.body.appendedAfter === 1, "new shots follow the shot already in the list");
  assert((ordered.body.rejected || []).length === 0, "a valid still is not rejected");
  const orderShots = storage.listShots(order.id);
  assert(orderShots.length === 4, `expected 4 shots, got ${orderShots.length}`);
  assert(orderShots[0]?.prompt === "already here" && orderShots[0]?.position === 1, "the existing shot stays first");
  assert(
    orderShots.slice(1).map((shot) => shot.prompt).join(",") === "A lantern drifts,A lantern drifts,A lantern drifts",
    "the shared prompt is stored on each new shot"
  );
  assert(
    orderShots.slice(1).every((shot) => shot.durationSec === 5 && shot.presetId === "slow-zoom-out"),
    "the shared duration and preset are stored"
  );
  assert(
    orderShots.slice(1).every((shot) => shot.comfyuiWorkflow === "wan" && shot.startImagePath && !shot.endImagePath),
    "each new shot has the start still and the shared workflow"
  );
  assert(orderShots.slice(1).every((shot) => shot.chainFromPrevious === false), "batch shots are not chained");
  const startNames = orderShots.slice(1).map((shot) => shot.startImagePath?.split("/").pop() || "");
  assert(
    startNames[0]?.endsWith("shot1.png") && startNames[1]?.endsWith("shot2.png") && startNames[2]?.endsWith("shot10.png"),
    startNames.join(",")
  );
  assert(new Set(orderShots.slice(1).map((shot) => shot.startImagePath)).size === 3, "each still is stored on its own");
  assert(storage.listJobs(order.id).length === jobsBefore, "adding shots does not queue a render");
  assert(storage.getSettings().provider === providerBefore, "the batch route does not change the studio provider");

  const namedShots = await postBatch(order.id, [
    { name: "b.png", bytes: png },
    { name: "a.png", bytes: png },
  ]);
  assert(namedShots.status === 201 && namedShots.body.added === 2, "a batch with no prompt still adds the shots");
  const afterNames = storage.listShots(order.id).slice(4);
  assert(afterNames[0]?.prompt === "a" && afterNames[1]?.prompt === "b", "file-name order, and the file name is the prompt");
  assert(
    afterNames.every((shot) => shot.durationSec === 4 && shot.presetId === "slow-zoom-in" && shot.comfyuiWorkflow == null),
    "an omitted duration uses Slow Zoom In, 4 seconds, and the workflow stays on the project default"
  );

  const clamped = await postBatch(order.id, [{ name: "long.png", bytes: png }], { durationSec: "99" });
  assert(clamped.status === 201, "a long duration is accepted the same way as one shot");
  assert(storage.listShots(order.id).at(-1)?.durationSec === 10, "a duration above 10 is clamped to 10");

  const mixed = storage.createProject("Batch mixed");
  const huge = Buffer.alloc(12 * 1024 * 1024 + 1);
  const mixedRes = await postBatch(mixed.id, [
    { name: "notes.txt", bytes: Buffer.from("hello") },
    { name: "huge.png", bytes: huge },
    { name: "good.png", bytes: png },
    { name: "empty.png", bytes: Buffer.alloc(0) },
  ]);
  assert(mixedRes.status === 201 && mixedRes.body.added === 1, `mixed batch ${mixedRes.status} added ${mixedRes.body.added}`);
  const rejected = mixedRes.body.rejected || [];
  assert(
    rejected.map((item) => item.name).join(",") === "empty.png,huge.png,notes.txt",
    `rejected names ${rejected.map((item) => item.name).join(",")}`
  );
  assert(rejected.find((item) => item.name === "empty.png")?.error === "Empty image file", "an empty file is named");
  assert(
    rejected.find((item) => item.name === "huge.png")?.error === "Image is larger than 12 MB",
    "a file over 12 MB is named"
  );
  assert(
    rejected.find((item) => item.name === "notes.txt")?.error === "Start and end images must be PNG, JPEG, WebP, or GIF",
    "a file that is not an image is named"
  );
  const mixedShots = storage.listShots(mixed.id);
  assert(mixedShots.length === 1 && mixedShots[0]?.prompt === "good" && mixedShots[0]?.startImagePath, "the good still is the only shot");
  assert(uploadNames(mixed.id).length === 1, "a rejected file is not stored");
  assert(storage.listJobs(mixed.id).length === 0, "a mixed batch does not queue a render");

  const none = storage.createProject("Batch none");
  const noneRes = await postBatch(none.id, [{ name: "notes.txt", bytes: Buffer.from("hello") }]);
  assert(noneRes.status === 400 && (noneRes.body.error || "").includes("notes.txt"), noneRes.body.error || "missing name");
  assert(storage.listShots(none.id).length === 0 && uploadNames(none.id).length === 0, "a rejected file creates no shot");

  const tooMany = storage.createProject("Batch cap");
  const many = Array.from({ length: batch.MAX_BATCH_SHOTS + 1 }, (_, index) => ({
    name: `n${index}.png`,
    bytes: png,
  }));
  const cap = await postBatch(tooMany.id, many);
  assert(cap.status === 400 && (cap.body.error || "").includes("41") && (cap.body.error || "").includes("40"), cap.body.error || "cap");
  assert(storage.listShots(tooMany.id).length === 0 && uploadNames(tooMany.id).length === 0, "over the limit stores nothing");

  const missing = await route.POST(
    new NextRequest("http://127.0.0.1:3000/api/projects/missing-batch/shots/batch", { method: "POST" }),
    { params: { id: "missing-batch" } }
  );
  const missingBody = (await missing.json()) as { error?: string };
  assert(missing.status === 404 && missingBody.error === "Project not found", missingBody.error || "missing project");

  const invalid = storage.createProject("Batch invalid");
  const badSteps = await postBatch(invalid.id, [{ name: "card.png", bytes: png }], { steps: "0" });
  assert(badSteps.status === 400 && /1 to 100/.test(badSteps.body.error || ""), badSteps.body.error || "steps");
  const badLoras = await postBatch(invalid.id, [{ name: "card.png", bytes: png }], { loras: "{" });
  assert(badLoras.status === 400 && /JSON/.test(badLoras.body.error || ""), badLoras.body.error || "loras");
  const noFiles = await postBatch(invalid.id, [], { prompt: "A lantern" });
  assert(noFiles.status === 400 && noFiles.body.error === "Add at least one still.", noFiles.body.error || "empty");
  assert(storage.listShots(invalid.id).length === 0 && uploadNames(invalid.id).length === 0, "a bad batch stores nothing");
  assert(storage.listJobs(invalid.id).length === 0, "a bad batch does not queue a render");

  const refused = storage.createProject("Batch refused");
  const refusedRes = await postBatch(refused.id, [{ name: "card.png", bytes: png }], {
    prompt: "nude child on a beach",
  });
  assert(refusedRes.status === 400 && refusedRes.body.refused === true, "a refused prompt is refused");
  assert(refusedRes.body.error === MINOR_SEXUAL_REFUSAL, refusedRes.body.error || "refusal text");
  assert(storage.listShots(refused.id).length === 0 && uploadNames(refused.id).length === 0, "a refused prompt stores no image");
  assert(storage.listJobs(refused.id).length === 0, "a refused prompt queues nothing");
  assert(storage.getSettings().provider === providerBefore, "batch checks do not change the studio provider");
}

async function checkVimooExample() {
  const custom = await import("../src/lib/custom-workflow");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the Vimoo example is an API export");
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "VimooModelLoader",
    "VimooPerformanceOptions",
    "VimooDistilledTI2VInput",
    "VimooDistilledLoRALoader",
    "VimooTextEncoderLoader",
    "VimooTI2VSchedule",
    "VimooTextEncode",
    "VimooReferenceVAELoader",
    "CLIPVisionLoader",
    "VimooTI2VConditioning",
    "VimooLiteDistilledSampler",
    "VimooVAELoader",
    "VAEDecode",
    "VimooResolution",
    "VimooSaveVideo",
  ]) {
    assert(classes.has(name), `Vimoo example includes ${name}`);
  }
  assert(classes.size === 15, `Vimoo example class count ${classes.size}`);
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `Vimoo mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "1" && valid.map.model[0]?.output === 0,
    "Vimoo names the model loader"
  );
  assert(graph["1"]?.class_type === "VimooModelLoader", "node 1 is VimooModelLoader");
  assert(valid.map.seed === null && valid.map.steps === null && valid.map.cfg === null, "seed, steps, and CFG stay unnamed");
  assert(valid.map.negativePrompt === null && valid.map.endImage === null && valid.map.lowMemory === null, "no negative, end image, or low-memory cap");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "4n+1", "frames use 24 fps and 4n+1");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 121, "frame bounds are the template length");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 25, "one second becomes 25 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 97, "four seconds become 97 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 121, "five seconds become 121 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 121, "a longer shot stays at 121 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const promptBefore = graph["50:4"]?.inputs?.text;
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern over the water",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["3"]?.inputs?.image === "harbor.png", "Vimoo injection writes the start image");
  assert(injected["3"]?.inputs?.task === "i2v", "the task stays i2v");
  assert(injected["50:4"]?.inputs?.text === "a lantern over the water", "Vimoo injection writes the prompt");
  assert(injected["50:4"]?.inputs?.text !== promptBefore, "the template prompt is replaced");
  assert(injected["50:4"]?.inputs?.max_sequence_length === 1400, "the text length stays 1400");
  assert(!Object.prototype.hasOwnProperty.call(injected["50:8"]?.inputs ?? {}, "seed"), "the distilled sampler has no seed input");
  assert(injected["50:7"]?.inputs?.length === 97, "four seconds write 97 frames");
  assert(injected["50:11"]?.inputs?.width === 1280 && injected["50:11"]?.inputs?.height === 720, "1920x1080 fits in 1280x720");
  assert(injected["50:11"]?.inputs?.resolution === "manual", "size is manual so the written width and height are used");
  assert(injected["50:8"]?.inputs?.fps === 24 && injected["4"]?.inputs?.fps === 24, "fps widgets stay 24");
  assert(injected["50:3"]?.inputs?.steps === 12 && injected["50:3"]?.inputs?.i2v_cfg === 1, "schedule steps and CFG stay at the template");
  assert(injected["50:1"]?.inputs?.lora_name === "vimoo_v1_ti2v_distilled_lora_fp32.safetensors", "the distilled adapter stays in the export");
  assert(injected["1"]?.inputs?.model_name === "vimoo_v1_lite_bf16.safetensors", "injection does not rewrite the checkpoint");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(small["50:11"]?.inputs?.width === 640 && small["50:11"]?.inputs?.height === 480, "a still inside the box is not enlarged");
  assert(small["50:7"]?.inputs?.length === 97, "low memory does not change the frame count");
  const skipped = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 8, cfg: 1 });
  assert(skipped.workflow === valid.nodes, "unnamed steps and CFG are not written");
  assert(skipped.applied.steps == null && skipped.applied.cfg == null, "the sampler result records that nothing was written");
  assert(
    skipped.notes.some((note) => /Steps 8/.test(note) && /steps input/.test(note)) &&
      skipped.notes.some((note) => /CFG 1/.test(note) && /cfg input/.test(note)),
    "the job note names the unused step count and CFG"
  );

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-vimoo-lite.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "vimoo_v1_lite_bf16.safetensors",
    "vimoo_v1_qwen2_5_vl_7b_bf16.safetensors",
    "vimoo_v1_glyph_byt5_fp32.safetensors",
    "vimoo_v1_siglip_so400m_fp16.safetensors",
    "vimoo_v1_wan22_ti2v_vae_fp32.safetensors",
    "vimoo_v1_ti2v_distilled_lora_fp32.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("vimoo_v1_siglip"))?.folder === "models/clip_vision", "SigLIP is a clip vision file");
  assert(slots.find((slot) => slot.filename.startsWith("vimoo_v1_lite_bf16"))?.folder === "models/diffusion_models", "the checkpoint is a diffusion file");
  assert(slots.find((slot) => slot.input === "lora_name")?.folder === "models/loras", "the distilled adapter is a LoRA file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `Vimoo fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );

  const absent = structuredClone(objectInfo);
  for (const key of Object.keys(absent)) {
    if (key.startsWith("Vimoo")) delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  const nodeText = missingNodes.missingNodes.map((issue) => issue.nextStep).join("\n");
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing Vimoo nodes block the queue");
  for (const name of ["VimooModelLoader", "VimooLiteDistilledSampler", "VimooDistilledLoRALoader", "VimooSaveVideo", "VimooTextEncoderLoader"]) {
    assert(nodeText.includes(name), `missing-node text names ${name}`);
  }
  assert(/does not install nodes/.test(nodeText) && /custom graph/.test(nodeText), "the missing-node line names a custom graph and does not offer to install it");
  assert(!/CLIPVisionLoader/.test(nodeText) && !/VAEDecode/.test(nodeText), "core nodes that the fixture lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  const empty = (classType: string, input: string) => {
    bareFiles[classType].input.required[input] = [[], {}];
  };
  empty("VimooModelLoader", "model_name");
  empty("VimooTextEncoderLoader", "qwen_name");
  empty("VimooTextEncoderLoader", "byt5_name");
  empty("VimooReferenceVAELoader", "vae_name");
  empty("VimooVAELoader", "vae_name");
  empty("CLIPVisionLoader", "clip_name");
  empty("VimooDistilledLoRALoader", "lora_name");
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "vimoo_v1_lite_bf16.safetensors",
    "vimoo_v1_qwen2_5_vl_7b_bf16.safetensors",
    "vimoo_v1_glyph_byt5_fp32.safetensors",
    "vimoo_v1_siglip_so400m_fp16.safetensors",
    "vimoo_v1_wan22_ti2v_vae_fp32.safetensors",
    "vimoo_v1_ti2v_distilled_lora_fp32.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(fileText.includes("models/diffusion_models") && fileText.includes("models/text_encoders"), "the file note names diffusion and text-encoder folders");
  assert(fileText.includes("models/clip_vision") && fileText.includes("models/vae") && fileText.includes("models/loras"), "the file note names clip vision, VAE, and LoRA folders");
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:vimoo-v1-ti2v-lite-distilled", missingFiles, {
    title: "Vimoo-1.0-Lite TI2V Distilled (example)",
    file: "data/workflows/vimoo-v1-ti2v-lite-distilled.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("vimoo_v1_lite_bf16.safetensors") && fileTable.includes("VimooLiteDistilledSampler") === false, "the weight table names the checkpoint");

  const vimooData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-vimoo-"));
  const workflowDir = path.join(vimooData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.api.json"), path.join(workflowDir, "vimoo-v1-ti2v-lite-distilled.api.json"));
  fs.copyFileSync(path.join(exampleDir, "vimoo-v1-ti2v-lite-distilled.map.json"), path.join(workflowDir, "vimoo-v1-ti2v-lite-distilled.map.json"));
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("vimoo check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: vimooData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:vimoo-v1-ti2v-lite-distilled"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when Vimoo nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing Vimoo nodes");
    assert(nodeOut.includes("VimooLiteDistilledSampler") && nodeOut.includes("VimooDistilledLoRALoader"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install Vimoo nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:vimoo-v1-ti2v-lite-distilled"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when Vimoo weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("vimoo_v1_lite_bf16.safetensors"), `comfy:check names the checkpoint\n${fileOut}`);
    assert(fileOut.includes("vimoo_v1_glyph_byt5_fp32.safetensors") && fileOut.includes("vimoo_v1_ti2v_distilled_lora_fp32.safetensors"), "comfy:check names the text encoder and the adapter");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download Vimoo weights");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(vimooData, { recursive: true, force: true });
  }
}

async function checkPan2Example() {
  const custom = await import("../src/lib/custom-workflow");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pan2-i2v-int8.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pan2-i2v-int8.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the PAN 2 example is an API export");
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "CLIPTextEncode",
    "LoadImage",
    "Wan22ImageToVideoLatent",
    "KSampler",
    "VAEDecode",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `PAN 2 example includes ${name}`);
  }
  assert(classes.size === 10, `PAN 2 example class count ${classes.size}`);
  assert(!classes.has("ModelSamplingSD3") && !classes.has("TextGenerateV2"), "the example leaves out the shift patch and the prompt rewriter");
  assert(graph["2"]?.inputs?.type === "pan2", "CLIPLoader type is pan2");
  assert(graph["1"]?.inputs?.unet_name === "pan2_int8_convrot.safetensors", "the diffusion file is the int8 checkpoint");
  assert(graph["2"]?.inputs?.clip_name === "qwen3.5_9b_int8_convrot.safetensors", "the text encoder is the int8 Qwen3.5-9B file");
  assert(graph["3"]?.inputs?.vae_name === "wan2.2_vae.safetensors", "the VAE is the Wan 2.2 file");
  assert(graph["8"]?.inputs?.model?.[0] === "1", "KSampler uses the loader directly");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `PAN 2 mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "1" && valid.map.model[0]?.output === 0,
    "PAN 2 names UNETLoader node 1"
  );
  assert(graph["1"]?.class_type === "UNETLoader", "PAN 2 node 1 is UNETLoader");
  assert(valid.map.seed !== null && valid.map.steps !== null && valid.map.cfg !== null, "seed, steps, and CFG are named");
  assert(valid.map.negativePrompt !== null && valid.map.endImage === null && valid.map.lowMemory === null, "the negative is named, and there is no end image or low-memory cap");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "4n+1", "frames use 24 fps and 4n+1");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 481, "frame bounds follow the latent minimum and the model card");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 25, "one second becomes 25 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 97, "four seconds become 97 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 241, "ten seconds become 241 frames");
  assert(custom.snapFrameCount(20, valid.map.frames!, valid.map.frames!.max) === 481, "twenty seconds become 481 frames");
  assert(custom.snapFrameCount(30, valid.map.frames!, valid.map.frames!.max) === 481, "a longer shot stays at 481 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const negativeBefore = graph["5"]?.inputs?.text;
  assert(typeof negativeBefore === "string" && negativeBefore.includes("Ken Burns effect"), "the negative is the authors' fixed text");
  assert((negativeBefore.match(/0 to 10/g) || []).length === 3, "the negative duration is 10 seconds in three places");
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "{\"video_style\":\"A lantern over the water.\"}",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["6"]?.inputs?.image === "harbor.png", "PAN 2 injection writes the start image");
  assert(injected["4"]?.inputs?.text === "{\"video_style\":\"A lantern over the water.\"}", "PAN 2 injection writes the prompt");
  assert(injected["5"]?.inputs?.text === negativeBefore, "the negative text stays in the export");
  assert(injected["8"]?.inputs?.seed === 4242, "PAN 2 injection writes the seed");
  assert(injected["7"]?.inputs?.length === 97, "four seconds write 97 frames");
  assert(injected["7"]?.inputs?.width === 1248 && injected["7"]?.inputs?.height === 704, "1920x1080 fits in 1248x704");
  assert(injected["7"]?.inputs?.batch_size === 1, "batch size stays 1");
  assert(injected["8"]?.inputs?.steps === 50 && injected["8"]?.inputs?.cfg === 2.5, "steps and CFG stay at the export until an override");
  assert(injected["8"]?.inputs?.sampler_name === "euler" && injected["8"]?.inputs?.scheduler === "simple", "the sampler stays euler/simple");
  assert(injected["10"]?.inputs?.fps === 24, "CreateVideo fps stays 24");
  assert(injected["1"]?.inputs?.unet_name === "pan2_int8_convrot.safetensors", "injection does not rewrite the checkpoint");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(small["7"]?.inputs?.width === 640 && small["7"]?.inputs?.height === 480, "a still inside the box is not enlarged");
  assert(small["7"]?.inputs?.length === 97, "low memory does not change the frame count");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["7"]?.inputs?.width === 992 && snapped["7"]?.inputs?.height === 608, "sides snap to 32");
  const overridden = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 20, cfg: 1.5 });
  assert(overridden.applied.steps === 20 && overridden.applied.cfg === 1.5, "a step count and CFG are written");
  assert(overridden.workflow["8"]?.inputs?.steps === 20 && overridden.workflow["8"]?.inputs?.cfg === 1.5, "KSampler receives the override");
  assert(overridden.notes.length === 0, "a named override does not add a skipped-input note");

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-pan2.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "pan2_int8_convrot.safetensors",
    "qwen3.5_9b_int8_convrot.safetensors",
    "wan2.2_vae.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("pan2_int8"))?.folder === "models/diffusion_models", "the checkpoint is a diffusion file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3.5_9b"))?.folder === "models/text_encoders", "the text encoder is a text-encoder file");
  assert(slots.find((slot) => slot.filename === "wan2.2_vae.safetensors")?.folder === "models/vae", "the VAE is a VAE file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `PAN 2 fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const wrongType = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  wrongType.CLIPLoader.input.required.type = [["wan"], {}];
  const badType = readiness.checkComfyReadiness(graph, wrongType, slots, { source: "custom" });
  const typeText = badType.inputBlocks.map((issue) => issue.nextStep).join("\n");
  assert(!badType.ok && badType.blocksQueue, "a CLIPLoader type list without pan2 blocks the queue");
  assert(typeText.includes("pan2") && typeText.includes("type"), `the type failure names pan2\n${typeText}`);

  const absent = structuredClone(objectInfo);
  for (const key of ["UNETLoader", "CLIPLoader", "Wan22ImageToVideoLatent", "KSampler", "CreateVideo", "SaveVideo"]) {
    delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  const nodeText = missingNodes.missingNodes.map((issue) => issue.nextStep).join("\n");
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing PAN 2 core nodes block the queue");
  for (const name of ["UNETLoader", "CLIPLoader", "Wan22ImageToVideoLatent", "KSampler", "CreateVideo", "SaveVideo"]) {
    assert(nodeText.includes(name), `missing-node text names ${name}`);
  }
  assert(/does not install nodes/.test(nodeText) && /custom graph/.test(nodeText), "the missing-node line names a custom graph and does not offer to install it");
  assert(!/VAEDecode/.test(nodeText) && !/LoadImage/.test(nodeText), "core nodes that the fixture still lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of ["pan2_int8_convrot.safetensors", "qwen3.5_9b_int8_convrot.safetensors", "wan2.2_vae.safetensors"]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(fileText.includes("models/diffusion_models") && fileText.includes("models/text_encoders") && fileText.includes("models/vae"), "the file note names the three folders");
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:pan2-i2v-int8", missingFiles, {
    title: "PAN 2 int8 image-to-video (example)",
    file: "data/workflows/pan2-i2v-int8.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("pan2_int8_convrot.safetensors") && !fileTable.includes("TextGenerateV2"), "the weight table names the checkpoint");

  const panData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-pan2-"));
  const workflowDir = path.join(panData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "pan2-i2v-int8.api.json"), path.join(workflowDir, "pan2-i2v-int8.api.json"));
  fs.copyFileSync(path.join(exampleDir, "pan2-i2v-int8.map.json"), path.join(workflowDir, "pan2-i2v-int8.map.json"));
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("pan2 check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: panData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:pan2-i2v-int8"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when PAN 2 nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing PAN 2 nodes");
    assert(nodeOut.includes("Wan22ImageToVideoLatent") && nodeOut.includes("CLIPLoader"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:pan2-i2v-int8"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when PAN 2 weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("pan2_int8_convrot.safetensors"), `comfy:check names the checkpoint\n${fileOut}`);
    assert(fileOut.includes("qwen3.5_9b_int8_convrot.safetensors") && fileOut.includes("wan2.2_vae.safetensors"), "comfy:check names the text encoder and the VAE");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download PAN 2 weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:pan2-i2v-int8"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the PAN 2 fixture\n${passOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(panData, { recursive: true, force: true });
  }
}

async function checkHunyuan15Example() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the HunyuanVideo 1.5 example is an API export");
  assert(Object.keys(graph).length === 18, `HunyuanVideo 1.5 example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "DualCLIPLoader",
    "CLIPVisionLoader",
    "CLIPVisionEncode",
    "UNETLoader",
    "VAELoader",
    "CLIPTextEncode",
    "LoadImage",
    "HunyuanVideo15ImageToVideo",
    "ModelSamplingSD3",
    "BasicScheduler",
    "RandomNoise",
    "KSamplerSelect",
    "CFGGuider",
    "SamplerCustomAdvanced",
    "VAEDecode",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `HunyuanVideo 1.5 example includes ${name}`);
  }
  assert(classes.size === 17, `HunyuanVideo 1.5 example class count ${classes.size}`);
  assert(
    !classes.has("VAEDecodeTiled") && !classes.has("EasyCache") && !classes.has("HunyuanVideo15SuperResolution"),
    "the example leaves out the bypassed tiled decode, cache, and upscaler"
  );
  assert(graph["11"]?.inputs?.type === "hunyuan_video_15" && graph["11"]?.inputs?.device === "default", "DualCLIPLoader type is hunyuan_video_15");
  assert(graph["11"]?.inputs?.clip_name1 === "qwen_2.5_vl_7b_fp8_scaled.safetensors", "clip_name1 is the Qwen2.5 VL file");
  assert(graph["11"]?.inputs?.clip_name2 === "byt5_small_glyphxl_fp16.safetensors", "clip_name2 is the ByT5 file");
  assert(graph["12"]?.inputs?.unet_name === "hunyuanvideo1.5_720p_i2v_fp16.safetensors", "the diffusion file is the 720p I2V checkpoint");
  assert(graph["12"]?.inputs?.weight_dtype === "default", "weight_dtype stays default");
  assert(graph["81"]?.inputs?.clip_name === "sigclip_vision_patch14_384.safetensors", "the vision file is SigCLIP");
  assert(graph["10"]?.inputs?.vae_name === "hunyuanvideo15_vae_fp16.safetensors", "the VAE is the HunyuanVideo 1.5 file");
  assert(graph["130"]?.inputs?.shift === 7 && graph["130"]?.inputs?.model?.[0] === "12", "shift 7 reads the loader directly");
  assert(graph["126"]?.inputs?.steps === 20 && graph["126"]?.inputs?.scheduler === "simple" && graph["126"]?.inputs?.denoise === 1, "the scheduler is 20 steps, simple, denoise 1");
  assert(graph["129"]?.inputs?.cfg === 6, "CFG is 6");
  assert(graph["128"]?.inputs?.sampler_name === "euler", "the sampler is euler");
  assert(graph["78"]?.inputs?.width === 1280 && graph["78"]?.inputs?.height === 720 && graph["78"]?.inputs?.length === 121, "the export is 1280x720 and 121 frames");
  assert(graph["101"]?.inputs?.fps === 24, "CreateVideo fps is 24");
  assert(graph["102"]?.inputs?.format === "auto" && graph["102"]?.inputs?.["format.codec"] === "h264", "SaveVideo keeps auto and h264");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `HunyuanVideo 1.5 mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "12" && valid.map.model[0]?.output === 0,
    "HunyuanVideo 1.5 names UNETLoader node 12"
  );
  assert(graph["12"]?.class_type === "UNETLoader", "HunyuanVideo 1.5 node 12 is UNETLoader");
  assert(valid.map.seed !== null && valid.map.steps !== null && valid.map.cfg !== null, "seed, steps, and CFG are named");
  assert(valid.map.negativePrompt !== null && valid.map.endImage === null && valid.map.lowMemory === null, "the negative is named, and there is no end image or low-memory cap");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "4n+1", "frames use 24 fps and 4n+1");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 241, "frame bounds follow the latent minimum and the 10 second length");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 25, "one second becomes 25 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 97, "four seconds become 97 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 121, "five seconds become 121 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 241, "ten seconds become 241 frames");
  assert(custom.snapFrameCount(12, valid.map.frames!, valid.map.frames!.max) === 241, "a longer shot stays at 241 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const negativeBefore = graph["93"]?.inputs?.text;
  assert(negativeBefore === "", "the negative text in the export is empty");
  const promptBefore = graph["44"]?.inputs?.text;
  assert(typeof promptBefore === "string" && promptBefore.includes("feathered young dinosaur"), "the positive text is the template caption");
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "A lantern over the water, the camera holds still.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["80"]?.inputs?.image === "harbor.png", "HunyuanVideo 1.5 injection writes the start image");
  assert(injected["44"]?.inputs?.text === "A lantern over the water, the camera holds still.", "HunyuanVideo 1.5 injection writes the prompt");
  assert(injected["44"]?.inputs?.text !== promptBefore, "the template prompt is replaced");
  assert(injected["93"]?.inputs?.text === "", "the negative text stays empty");
  assert(injected["127"]?.inputs?.noise_seed === 4242, "HunyuanVideo 1.5 injection writes the seed");
  assert(injected["78"]?.inputs?.length === 97, "four seconds write 97 frames");
  assert(injected["78"]?.inputs?.width === 1280 && injected["78"]?.inputs?.height === 720, "1920x1080 fits in 1280x720");
  assert(injected["78"]?.inputs?.batch_size === 1, "batch size stays 1");
  assert(injected["79"]?.inputs?.crop === "center", "CLIP vision crop stays center");
  assert(injected["126"]?.inputs?.steps === 20 && injected["129"]?.inputs?.cfg === 6, "steps and CFG stay at the export until an override");
  assert(injected["128"]?.inputs?.sampler_name === "euler" && injected["126"]?.inputs?.scheduler === "simple", "the sampler stays euler and simple");
  assert(injected["130"]?.inputs?.shift === 7, "the shift stays 7");
  assert(injected["101"]?.inputs?.fps === 24, "CreateVideo fps stays 24");
  assert(injected["12"]?.inputs?.unet_name === "hunyuanvideo1.5_720p_i2v_fp16.safetensors", "injection does not rewrite the checkpoint");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(small["78"]?.inputs?.width === 640 && small["78"]?.inputs?.height === 480, "a still inside the box is not enlarged");
  assert(small["78"]?.inputs?.length === 97, "low memory does not change the frame count");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["78"]?.inputs?.width === 1008 && snapped["78"]?.inputs?.height === 608, "sides snap to 16");
  const overridden = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 30, cfg: 4 });
  assert(overridden.applied.steps === 30 && overridden.applied.cfg === 4, "a step count and CFG are written");
  assert(overridden.workflow["126"]?.inputs?.steps === 30 && overridden.workflow["129"]?.inputs?.cfg === 4, "the scheduler and the guider receive the override");
  assert(overridden.notes.length === 0, "a named override does not add a skipped-input note");

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-hunyuan15.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "hunyuanvideo1.5_720p_i2v_fp16.safetensors",
    "qwen_2.5_vl_7b_fp8_scaled.safetensors",
    "byt5_small_glyphxl_fp16.safetensors",
    "sigclip_vision_patch14_384.safetensors",
    "hunyuanvideo15_vae_fp16.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("hunyuanvideo1.5_720p"))?.folder === "models/diffusion_models", "the checkpoint is a diffusion file");
  assert(slots.find((slot) => slot.input === "clip_name1")?.folder === "models/text_encoders", "clip_name1 is a text-encoder file");
  assert(slots.find((slot) => slot.input === "clip_name2")?.folder === "models/text_encoders", "clip_name2 is a text-encoder file");
  assert(slots.find((slot) => slot.filename.startsWith("sigclip"))?.folder === "models/clip_vision", "SigCLIP is a clip vision file");
  assert(slots.find((slot) => slot.filename === "hunyuanvideo15_vae_fp16.safetensors")?.folder === "models/vae", "the VAE is a VAE file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `HunyuanVideo 1.5 fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const wrongType = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  wrongType.DualCLIPLoader.input.required.type = [["hunyuan_video"], {}];
  const badType = readiness.checkComfyReadiness(graph, wrongType, slots, { source: "custom" });
  const typeText = badType.inputBlocks.map((issue) => issue.nextStep).join("\n");
  assert(!badType.ok && badType.blocksQueue, "a DualCLIPLoader type list without hunyuan_video_15 blocks the queue");
  assert(typeText.includes("hunyuan_video_15") && typeText.includes("type"), `the type failure names hunyuan_video_15\n${typeText}`);

  const absent = structuredClone(objectInfo);
  for (const key of [
    "DualCLIPLoader",
    "CLIPVisionEncode",
    "UNETLoader",
    "HunyuanVideo15ImageToVideo",
    "CFGGuider",
    "SamplerCustomAdvanced",
    "CreateVideo",
    "SaveVideo",
  ]) {
    delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  const nodeText = missingNodes.missingNodes.map((issue) => issue.nextStep).join("\n");
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing HunyuanVideo 1.5 core nodes block the queue");
  for (const name of ["DualCLIPLoader", "HunyuanVideo15ImageToVideo", "CFGGuider", "SamplerCustomAdvanced", "CreateVideo", "SaveVideo"]) {
    assert(nodeText.includes(name), `missing-node text names ${name}`);
  }
  assert(/does not install nodes/.test(nodeText) && /custom graph/.test(nodeText), "the missing-node line names a custom graph and does not offer to install it");
  assert(!/VAEDecode/.test(nodeText) && !/LoadImage/.test(nodeText), "core nodes that the fixture still lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.DualCLIPLoader.input.required.clip_name1 = [[], {}];
  bareFiles.DualCLIPLoader.input.required.clip_name2 = [[], {}];
  bareFiles.CLIPVisionLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "hunyuanvideo1.5_720p_i2v_fp16.safetensors",
    "qwen_2.5_vl_7b_fp8_scaled.safetensors",
    "byt5_small_glyphxl_fp16.safetensors",
    "sigclip_vision_patch14_384.safetensors",
    "hunyuanvideo15_vae_fp16.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(
    fileText.includes("models/diffusion_models") &&
      fileText.includes("models/text_encoders") &&
      fileText.includes("models/clip_vision") &&
      fileText.includes("models/vae"),
    "the file note names the four folders"
  );
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:hunyuan-video-1.5-720p-i2v", missingFiles, {
    title: "HunyuanVideo 1.5 720p image-to-video (example)",
    file: "data/workflows/hunyuan-video-1.5-720p-i2v.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("hunyuanvideo1.5_720p_i2v_fp16.safetensors") && !fileTable.includes("VAEDecodeTiled"), "the weight table names the checkpoint");

  const hyData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-hunyuan15-"));
  const workflowDir = path.join(hyData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.api.json"), path.join(workflowDir, "hunyuan-video-1.5-720p-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "hunyuan-video-1.5-720p-i2v.map.json"), path.join(workflowDir, "hunyuan-video-1.5-720p-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = hyData;
  assert(
    files.listCustomGraphSlugs().includes("hunyuan-video-1.5-720p-i2v"),
    "the dotted slug is listed from data/workflows"
  );
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("hunyuan check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: hyData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:hunyuan-video-1.5-720p-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when HunyuanVideo 1.5 nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing HunyuanVideo 1.5 nodes");
    assert(nodeOut.includes("HunyuanVideo15ImageToVideo") && nodeOut.includes("DualCLIPLoader"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:hunyuan-video-1.5-720p-i2v"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when HunyuanVideo 1.5 weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("hunyuanvideo1.5_720p_i2v_fp16.safetensors"), `comfy:check names the checkpoint\n${fileOut}`);
    assert(fileOut.includes("qwen_2.5_vl_7b_fp8_scaled.safetensors") && fileOut.includes("byt5_small_glyphxl_fp16.safetensors"), "comfy:check names both text encoders");
    assert(fileOut.includes("sigclip_vision_patch14_384.safetensors") && fileOut.includes("hunyuanvideo15_vae_fp16.safetensors"), "comfy:check names the vision file and the VAE");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download HunyuanVideo 1.5 weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:hunyuan-video-1.5-720p-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the HunyuanVideo 1.5 fixture\n${passOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(hyData, { recursive: true, force: true });
  }
}

async function checkPiH3Example() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pi-h3-1.5-4step-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pi-h3-1.5-4step-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the pi-H3 1.5 example is an API export");
  assert(Object.keys(graph).length === 18, `pi-H3 1.5 example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "LoadImage",
    "Load LakonLab Adapter",
    "MiniMaxH3SigmaShift",
    "BlockSparseAttention",
    "MiniMaxH3ImageToVideo",
    "KSamplerSelect",
    "pi-Flow Scheduler",
    "BasicGuider",
    "RandomNoise",
    "SamplerCustomAdvanced",
    "VAEDecode",
    "VAEDecodeAudio",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `pi-H3 1.5 example includes ${name}`);
  }
  assert(classes.size === 17, `pi-H3 1.5 example class count ${classes.size}`);
  assert(
    !classes.has("ImageScale") &&
      !classes.has("ResolutionSelector") &&
      !classes.has("LoraLoaderModelOnly") &&
      !classes.has("DWD Decode") &&
      !classes.has("ComfySwitchNode"),
    "the example leaves out the bypassed resize, the optional LoRA, and the 2-step switch"
  );
  assert(graph["3"]?.inputs?.type === "minimax" && graph["3"]?.inputs?.device === "default", "CLIPLoader type is minimax");
  assert(graph["1"]?.inputs?.unet_name === "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "the diffusion file is the FL2VA int8 trunk");
  assert(graph["39"]?.class_type === "Load LakonLab Adapter", "node 39 is the 4-step adapter loader");
  assert(graph["39"]?.inputs?.adapter_name === "pi_h3_1_5_4step_adapter.safetensors", "the adapter is the non-DWD 4-step file");
  assert(graph["39"]?.inputs?.adapter_strength === 1 && graph["39"]?.inputs?.model?.[0] === "1", "the adapter reads the diffusion loader at strength 1");
  assert(graph["19"]?.inputs?.model?.[0] === "39" && graph["19"]?.inputs?.shift_video === 12 && graph["19"]?.inputs?.shift_audio === 3, "sigma shift follows the adapter");
  assert(graph["20"]?.inputs?.model?.[0] === "19" && graph["20"]?.inputs?.selection === "sol-attn", "sparse attention follows the shift");
  assert(graph["20"]?.inputs?.["selection.tau"] === 1 && graph["20"]?.inputs?.extra_tokens === 0, "tau is 1 and extra tokens are 0");
  assert(graph["20"]?.inputs?.dense_blocks === "0, 1" && graph["20"]?.inputs?.sink_conditioning === "exact_kv_and_rows", "dense blocks and sink conditioning stay as saved");
  assert(graph["8"]?.inputs?.steps === 4 && graph["8"]?.inputs?.max_raw_t === 1 && graph["8"]?.inputs?.final_step_size_scale === 0.5, "the scheduler is the 1.5 4-step preset");
  assert(graph["8"]?.inputs?.min_raw_t === 0 && graph["8"]?.inputs?.model?.[0] === "20", "the scheduler reads the sparse model");
  assert(graph["7"]?.inputs?.sampler_name === "euler", "the sampler is euler");
  assert(graph["6"]?.inputs?.width === 1344 && graph["6"]?.inputs?.height === 768 && graph["6"]?.inputs?.length === 124, "the export is 1344x768 and 124 frames");
  assert(graph["6"]?.inputs?.first_frame?.[0] === "21" && !Object.prototype.hasOwnProperty.call(graph["6"]?.inputs ?? {}, "last_frame"), "the first frame is connected and the last frame is not");
  assert(typeof graph["6"]?.inputs?.prompt === "string" && String(graph["6"]?.inputs?.prompt).includes("integrated_multimodal_description"), "the prompt is the workflow's MiniMax H3 example");
  assert(graph["10"]?.inputs?.noise_seed === 42, "the export seed is 42");
  assert(graph["14"]?.inputs?.fps === 24 && graph["14"]?.inputs?.codec === "none", "CreateVideo fps is 24 and the codec widget is none");
  assert(graph["15"]?.inputs?.filename_prefix === "video/pi-H3" && graph["15"]?.inputs?.format === "auto", "SaveVideo keeps the source prefix and format");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `pi-H3 1.5 mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "1" && valid.map.model[0]?.output === 0,
    "pi-H3 1.5 names UNETLoader node 1"
  );
  assert(graph["1"]?.class_type === "UNETLoader", "pi-H3 1.5 node 1 is UNETLoader");
  assert(valid.map.seed !== null && valid.map.steps === null && valid.map.cfg === null, "seed is named, and steps and CFG stay unnamed");
  assert(valid.map.negativePrompt === null && valid.map.endImage === null && valid.map.lowMemory === null, "no negative, no required end still, and no low-memory cap");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "17n+5", "frames use 24 fps and 17n+5");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 124, "frame bounds are the node minimum and the five second cap");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 39, "one second becomes 39 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 107, "four seconds become 107 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 124, "five seconds become 124 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 124, "a longer shot stays at 124 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const promptBefore = graph["6"]?.inputs?.prompt;
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "integrated_multimodal_description: A lantern over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["21"]?.inputs?.image === "harbor.png", "pi-H3 injection writes the start image");
  assert(injected["6"]?.inputs?.prompt === "integrated_multimodal_description: A lantern over the water.", "pi-H3 injection writes the prompt");
  assert(injected["6"]?.inputs?.prompt !== promptBefore, "the workflow prompt is replaced");
  assert(injected["6"]?.inputs?.first_frame?.[0] === "21", "the first frame stays connected");
  assert(!Object.prototype.hasOwnProperty.call(injected["6"]?.inputs ?? {}, "last_frame"), "injection does not add a last frame");
  assert(injected["10"]?.inputs?.noise_seed === 4242, "pi-H3 injection writes the seed");
  assert(injected["6"]?.inputs?.length === 107, "four seconds write 107 frames");
  assert(injected["6"]?.inputs?.width === 1344 && injected["6"]?.inputs?.height === 768, "1920x1080 fits in 1344x768");
  assert(injected["8"]?.inputs?.steps === 4 && injected["8"]?.inputs?.max_raw_t === 1, "injection does not rewrite the scheduler");
  assert(injected["39"]?.inputs?.adapter_name === "pi_h3_1_5_4step_adapter.safetensors", "injection does not rewrite the adapter");
  assert(injected["1"]?.inputs?.unet_name === "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "injection does not rewrite the checkpoint");
  assert(injected["14"]?.inputs?.fps === 24, "CreateVideo fps stays 24");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(small["6"]?.inputs?.width === 640 && small["6"]?.inputs?.height === 480, "a still inside the box is not enlarged");
  assert(small["6"]?.inputs?.length === 107, "low memory does not change the frame count");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["6"]?.inputs?.width === 992 && snapped["6"]?.inputs?.height === 608, "sides snap to 32");
  const skipped = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 20, cfg: 1 });
  assert(skipped.workflow === valid.nodes, "unnamed steps and CFG are not written");
  assert(skipped.applied.steps == null && skipped.applied.cfg == null, "the sampler result records that nothing was written");
  assert(skipped.workflow["8"]?.inputs?.steps === 4, "the scheduler stays at 4 steps");
  assert(
    skipped.notes.some((note) => /Steps 20/.test(note) && /steps input/.test(note)) &&
      skipped.notes.some((note) => /CFG 1/.test(note) && /cfg input/.test(note)),
    "the job note names the unused step count and CFG"
  );

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-pi-h3-15.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "pi_h3_1_5_4step_adapter.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("minimax_h3_fl2va"))?.folder === "models/diffusion_models", "the trunk is a diffusion file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3vl"))?.folder === "models/text_encoders", "the text encoder is a text-encoder file");
  assert(slots.find((slot) => slot.filename.includes("video_vae"))?.folder === "models/vae", "the video VAE is a VAE file");
  assert(slots.find((slot) => slot.filename.includes("audio_vae"))?.folder === "models/vae", "the audio VAE is a VAE file");
  assert(slots.find((slot) => slot.input === "adapter_name")?.folder === "models/loras", "the adapter is a LoRA-folder file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `pi-H3 1.5 fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const wrongType = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  wrongType.CLIPLoader.input.required.type = [["wan"], {}];
  const badType = readiness.checkComfyReadiness(graph, wrongType, slots, { source: "custom" });
  const typeText = badType.inputBlocks.map((issue) => issue.nextStep).join("\n");
  assert(!badType.ok && badType.blocksQueue, "a CLIPLoader type list without minimax blocks the queue");
  assert(typeText.includes("minimax") && typeText.includes("type"), `the type failure names minimax\n${typeText}`);

  const absent = structuredClone(objectInfo);
  for (const key of ["pi-Flow Scheduler", "Load LakonLab Adapter", "BlockSparseAttention"]) {
    delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing pi-H3 nodes block the queue");
  const schedulerIssue = missingNodes.missingNodes.find((issue) => issue.classType === "pi-Flow Scheduler");
  const adapterIssue = missingNodes.missingNodes.find((issue) => issue.classType === "Load LakonLab Adapter");
  const sparseIssue = missingNodes.missingNodes.find((issue) => issue.classType === "BlockSparseAttention");
  for (const issue of [schedulerIssue, adapterIssue]) {
    const text = issue?.nextStep ?? "";
    assert(/ComfyUI-piFlow/.test(text) && /custom_nodes\/ComfyUI-piFlow/.test(text), `the install hint names the pack\n${text}`);
    assert(/0\.45\.0/.test(text) && /custom graph/.test(text), `the install hint names the ComfyUI version\n${text}`);
    assert(/does not install nodes/.test(text), "the install hint does not offer to install the nodes");
    assert(!/Update ComfyUI/.test(text), "a piFlow node is not described as a core ComfyUI update");
  }
  assert(/Update ComfyUI/.test(sparseIssue?.nextStep ?? "") && !/ComfyUI-piFlow/.test(sparseIssue?.nextStep ?? ""), "a missing core node still says to update ComfyUI");
  assert(!/VAEDecode/.test(missingNodes.missingNodes.map((issue) => issue.classType).join(" ")), "core nodes that the fixture still lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  bareFiles["Load LakonLab Adapter"].input.required.adapter_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "pi_h3_1_5_4step_adapter.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(
    fileText.includes("models/diffusion_models") &&
      fileText.includes("models/text_encoders") &&
      fileText.includes("models/vae") &&
      fileText.includes("models/loras"),
    "the file note names the four folders"
  );
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:pi-h3-1.5-4step-i2v", missingFiles, {
    title: "pi-H3 1.5 4-step image-to-video (example)",
    file: "data/workflows/pi-h3-1.5-4step-i2v.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("pi_h3_1_5_4step_adapter.safetensors") && !fileTable.includes("DWD Decode"), "the weight table names the adapter");

  const piData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-pi-h3-"));
  const workflowDir = path.join(piData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "pi-h3-1.5-4step-i2v.api.json"), path.join(workflowDir, "pi-h3-1.5-4step-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "pi-h3-1.5-4step-i2v.map.json"), path.join(workflowDir, "pi-h3-1.5-4step-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = piData;
  assert(files.listCustomGraphSlugs().includes("pi-h3-1.5-4step-i2v"), "the dotted slug is listed from data/workflows");
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("pi-h3 check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: piData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:pi-h3-1.5-4step-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when piFlow nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing piFlow nodes");
    assert(nodeOut.includes("pi-Flow Scheduler") && nodeOut.includes("Load LakonLab Adapter"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(nodeOut.includes("ComfyUI-piFlow") && nodeOut.includes("custom_nodes/ComfyUI-piFlow"), `comfy:check gives the install hint\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:pi-h3-1.5-4step-i2v"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when pi-H3 weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("pi_h3_1_5_4step_adapter.safetensors"), `comfy:check names the adapter\n${fileOut}`);
    assert(fileOut.includes("minimax_h3_fl2va_pruned_int8_convrot.safetensors") && fileOut.includes("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"), "comfy:check names the trunk and the text encoder");
    assert(fileOut.includes("minimax_h3_video_vae_int8_convrot.safetensors") && fileOut.includes("minimax_h3_audio_vae_fp32.safetensors"), "comfy:check names both VAEs");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download pi-H3 weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:pi-h3-1.5-4step-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the pi-H3 1.5 fixture\n${passOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(piData, { recursive: true, force: true });
  }
}

async function checkFreeVideoExample() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const sampler = await import("../src/lib/sampler");
  const loras = await import("../src/lib/loras");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "freevideo-h3-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "freevideo-h3-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the FreeVideo example is an API export");
  assert(Object.keys(graph).length === 4, `FreeVideo example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of ["FreeVideoGenerate", "FreeVideoMedia", "LoadImage"]) {
    assert(classes.has(name), `FreeVideo example includes ${name}`);
  }
  assert(classes.size === 3, `FreeVideo example class count ${classes.size}`);
  assert(
    !classes.has("FreeVideoLoRA") && !classes.has("UNETLoader") && !classes.has("SaveVideo") && !classes.has("LoraLoaderModelOnly"),
    "the example does not add a diffusion loader, SaveVideo, or a LoRA node"
  );
  assert(graph["1"]?.class_type === "FreeVideoGenerate", "node 1 is FreeVideoGenerate");
  assert(graph["1"]?.inputs?.width === 1344 && graph["1"]?.inputs?.height === 768 && graph["1"]?.inputs?.seconds === 10, "the export is 1344x768 and 10 seconds");
  assert(graph["1"]?.inputs?.frames === 243 && graph["1"]?.inputs?.seed === 2026090903, "243 frames is the template's 10 seconds, and the seed is the template seed");
  assert(graph["1"]?.inputs?.two_pass === true && graph["1"]?.inputs?.base_steps === 8 && graph["1"]?.inputs?.refine_steps === 3, "the sample is the 8+3 faster second pass");
  assert(graph["1"]?.inputs?.media?.[0] === "2", "Generate reads the media node");
  assert(!Object.prototype.hasOwnProperty.call(graph["1"]?.inputs ?? {}, "first") && !Object.prototype.hasOwnProperty.call(graph["1"]?.inputs ?? {}, "last"), "Generate's own first and last sockets stay unconnected");
  assert(typeof graph["1"]?.inputs?.text === "string" && String(graph["1"]?.inputs?.text).includes("integrated_multimodal_description"), "the prompt is the template's MiniMax H3 example");
  assert(graph["2"]?.inputs?.assets === "[]" && graph["2"]?.inputs?.first?.[0] === "3" && graph["2"]?.inputs?.last?.[0] === "4", "the media list is empty and both frames are LoadImage nodes");
  assert(graph["3"]?.inputs?.image === "example.png" && graph["4"]?.inputs?.image === "end.png", "the still filenames are placeholders");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `FreeVideo mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(valid.map.model.length === 0, "FreeVideo names no diffusion model");
  assert(!loras.workflowLoadsLoras("custom:freevideo-h3-i2v", valid.map.model), "a LoRA list is not inserted");
  assert(/does not name a diffusion model/.test(loras.CUSTOM_LORA_NOT_APPLIED), "the existing LoRA note is the one a list would get");
  assert(valid.map.seed !== null && valid.map.steps === null && valid.map.cfg === null, "seed is named, and steps and CFG stay unnamed");
  assert(valid.map.negativePrompt === null && valid.map.lowMemory === null, "no negative prompt and no low-memory cap");
  assert(valid.map.endImage?.optional === true && !custom.customGraphRequiresEndImage(valid.map.endImage), "the end still is optional");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "17n+5", "frames use 24 fps and 17n+5");
  assert(valid.map.frames?.min === 39 && valid.map.frames.max === 362, "frame bounds are the node minimum and the 15 second cap");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 39, "one second becomes 39 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 107, "four seconds become 107 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 243, "ten seconds become 243 frames");
  assert(custom.snapFrameCount(15, valid.map.frames!, valid.map.frames!.max) === 362, "fifteen seconds become 362 frames");
  assert(custom.snapFrameCount(20, valid.map.frames!, valid.map.frames!.max) === 362, "a longer shot stays at 362 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const promptBefore = graph["1"]?.inputs?.text;
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "integrated_multimodal_description: A lantern over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["3"]?.inputs?.image === "harbor.png", "FreeVideo injection writes the start image");
  assert(injected["1"]?.inputs?.text === "integrated_multimodal_description: A lantern over the water.", "FreeVideo injection writes the prompt");
  assert(injected["1"]?.inputs?.text !== promptBefore, "the template prompt is replaced");
  assert(injected["1"]?.inputs?.seed === 4242, "FreeVideo injection writes the seed");
  assert(injected["1"]?.inputs?.frames === 107, "four seconds write 107 frames");
  assert(injected["1"]?.inputs?.seconds === 10, "Duration stays at the template's 10 seconds");
  assert(injected["1"]?.inputs?.width === 1344 && injected["1"]?.inputs?.height === 768, "1920x1080 fits in 1344x768");
  assert(injected["1"]?.inputs?.two_pass === true && injected["1"]?.inputs?.base_steps === 8, "injection does not rewrite the sample");
  assert(injected["2"]?.inputs?.first?.[0] === "3", "the first frame stays connected");
  assert(injected["1"]?.inputs?.media?.[0] === "2", "Generate still reads the media node");
  assert(!injected["4"] && !Object.prototype.hasOwnProperty.call(injected["2"]?.inputs ?? {}, "last"), "a shot with no end still drops the last frame");
  assert(graph["4"]?.inputs?.image === "end.png" && graph["2"]?.inputs?.last?.[0] === "4", "injection does not change the export");
  const withEnd = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    endImageName: "dusk.png",
    prompt: "a lantern",
    seed: 7,
    durationSec: 10,
    width: 640,
    height: 480,
    lowMemory: false,
  });
  assert(withEnd["4"]?.inputs?.image === "dusk.png" && withEnd["2"]?.inputs?.last?.[0] === "4", "an end still is written and the last frame stays connected");
  assert(withEnd["1"]?.inputs?.frames === 243 && withEnd["1"]?.inputs?.width === 640 && withEnd["1"]?.inputs?.height === 480, "ten seconds stay 243 frames, and a still inside the box is not enlarged");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 200,
    height: 200,
    lowMemory: true,
  });
  assert(small["1"]?.inputs?.width === 192 && small["1"]?.inputs?.height === 192, "a still under 256 is not enlarged");
  assert(small["1"]?.inputs?.frames === 107, "low memory does not change the frame count");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["1"]?.inputs?.width === 992 && snapped["1"]?.inputs?.height === 608, "sides snap to 32");
  let requiredThrew = false;
  try {
    custom.injectCustomWorkflow(valid.nodes, { ...valid.map, endImage: { node: "4", input: "image" } }, {
      imageName: "harbor.png",
      prompt: "a lantern",
      seed: 1,
      durationSec: 4,
      width: 640,
      height: 480,
      lowMemory: false,
    });
  } catch (err) {
    requiredThrew = err instanceof Error && /no filename/.test(err.message);
  }
  assert(requiredThrew, "an end image without optional still requires a filename");
  const shared = custom.validateCustomGraph(
    {
      ...graph,
      "3": { class_type: "LoadImage", inputs: { image: "example.png", extra: "x" } },
    },
    { ...mapping, endImage: { node: "3", input: "extra", optional: true } }
  );
  assert(shared.ok, `a shared node should still parse: ${shared.ok ? "" : shared.errors.join(" | ")}`);
  if (!shared.ok) throw new Error("unreachable");
  let sharedThrew = false;
  try {
    custom.injectCustomWorkflow(shared.nodes, shared.map, {
      imageName: "harbor.png",
      prompt: "a lantern",
      seed: 1,
      durationSec: 4,
      width: 640,
      height: 480,
      lowMemory: false,
    });
  } catch (err) {
    sharedThrew = err instanceof Error && /cannot leave out node 3/.test(err.message);
  }
  assert(sharedThrew, "an optional end image cannot drop the start image's node");
  const badOptional = custom.validateCustomGraph(graph, {
    ...mapping,
    endImage: { node: "4", input: "image", optional: "yes" },
  });
  assert(!badOptional.ok, "a non-boolean optional flag is refused");
  if (badOptional.ok) throw new Error("unreachable");
  assert(badOptional.errors.some((error) => /optional must be true or false/.test(error)), `the optional flag is named\n${badOptional.errors.join("\n")}`);
  const badStart = custom.validateCustomGraph(graph, {
    ...mapping,
    startImage: { node: "3", input: "image", optional: true },
  });
  assert(!badStart.ok, "optional is not a start-image field");
  if (badStart.ok) throw new Error("unreachable");
  assert(badStart.errors.some((error) => /startImage field "optional"/.test(error)), `the unknown field is named\n${badStart.errors.join("\n")}`);
  const noted = custom.noteFromGraph({
    id: "custom:freevideo-h3-i2v",
    slug: "freevideo-h3-i2v",
    apiFile: "data/workflows/freevideo-h3-i2v.api.json",
    mapFile: "data/workflows/freevideo-h3-i2v.map.json",
    nodes: valid.nodes,
    map: valid.map,
  });
  assert(!noted.needsEndImage && noted.endImageOptional && !noted.loadsLoras, "the note does not require an end still and does not load LoRAs");
  const sent = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: false,
    hasEndImage: true,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  const skipped = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: false,
    hasEndImage: false,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  assert(/end image is sent/.test(sent.providerNote), "a shot with an end still says it is sent");
  assert(/no end still/.test(skipped.providerNote) && /still runs/.test(skipped.providerNote), "a shot with no end still still runs");
  assert(!/was not started/.test(skipped.providerNote), "a missing end still is not a refusal");
  const card = custom.customGraphCard({
    id: "custom:freevideo-h3-i2v",
    slug: "freevideo-h3-i2v",
    apiFile: "data/workflows/freevideo-h3-i2v.api.json",
    mapFile: "data/workflows/freevideo-h3-i2v.map.json",
    nodes: valid.nodes,
    map: valid.map,
  });
  assert(!card.needsEndImage && /still runs/.test(card.goodAt), "the card does not require an end still");
  const skippedSampler = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 20, cfg: 1 });
  assert(skippedSampler.workflow === valid.nodes, "unnamed steps and CFG are not written");
  assert(skippedSampler.applied.steps == null && skippedSampler.applied.cfg == null, "the sampler result records that nothing was written");
  assert(skippedSampler.workflow["1"]?.inputs?.base_steps === 8, "the first-pass step count stays 8");
  assert(
    skippedSampler.notes.some((note) => /Steps 20/.test(note) && /steps input/.test(note)) &&
      skippedSampler.notes.some((note) => /CFG 1/.test(note) && /cfg input/.test(note)),
    "the job note names the unused step count and CFG"
  );

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-freevideo-h3.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  assert(slots.length === 0, "the export names no weight file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, { source: "custom" });
  assert(
    ready.ok,
    `FreeVideo fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const absent = structuredClone(objectInfo);
  delete absent.FreeVideoGenerate;
  delete absent.FreeVideoMedia;
  const missingNodes = readiness.checkComfyReadiness(graph, absent, slots, { source: "custom" });
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing FreeVideo nodes block the queue");
  for (const name of ["FreeVideoGenerate", "FreeVideoMedia"]) {
    const text = missingNodes.missingNodes.find((issue) => issue.classType === name)?.nextStep ?? "";
    assert(/FreeVideo/.test(text) && /cd ComfyUI\/custom_nodes && git clone https:\/\/github.com\/FlashML-org\/FreeVideo\.git/.test(text), `the install hint names FreeVideo\n${text}`);
    assert(/custom graph/.test(text) && /does not install nodes/.test(text), `the install hint names a custom graph\n${text}`);
    assert(!/Update ComfyUI/.test(text), "a FreeVideo node is not described as a core ComfyUI update");
  }
  const noLoader = structuredClone(objectInfo);
  delete noLoader.LoadImage;
  const coreMissing = readiness.checkComfyReadiness(graph, noLoader, slots, { source: "custom" });
  const loadText = coreMissing.missingNodes.find((issue) => issue.classType === "LoadImage")?.nextStep ?? "";
  assert(/Update ComfyUI/.test(loadText) && !/git clone/.test(loadText), "a missing core node still says to update ComfyUI");

  const fvData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-freevideo-"));
  const workflowDir = path.join(fvData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "freevideo-h3-i2v.api.json"), path.join(workflowDir, "freevideo-h3-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "freevideo-h3-i2v.map.json"), path.join(workflowDir, "freevideo-h3-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = fvData;
  assert(files.listCustomGraphSlugs().includes("freevideo-h3-i2v"), "the slug is listed from data/workflows");
  const described = files.describeCustomGraph("custom:freevideo-h3-i2v");
  assert(described.ok && described.endImageOptional && !described.needsEndImage && !described.loadsLoras, "the loaded graph keeps the optional end still");
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("freevideo check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: fvData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:freevideo-h3-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when FreeVideo nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing FreeVideo nodes");
    assert(nodeOut.includes("FreeVideoGenerate") && nodeOut.includes("FreeVideoMedia"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(
      nodeOut.includes("FreeVideo") && nodeOut.includes("cd ComfyUI/custom_nodes && git clone https://github.com/FlashML-org/FreeVideo.git"),
      `comfy:check gives the install hint\n${nodeOut}`
    );
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:freevideo-h3-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the FreeVideo fixture\n${passOut}`);
    assert(!/safetensors/.test(passOut), "the passing check does not name a weight file");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(fvData, { recursive: true, force: true });
  }
}

async function checkUpscale() {
  const graph = await import("../src/lib/upscale-graph");
  const storage = await import("../src/lib/storage");
  const credits = await import("../src/lib/credits");
  const edit = await import("../src/lib/edit-export");
  const providers = await import("../src/lib/providers");
  const { NextRequest } = await import("next/server");
  const route = await import("../src/app/api/projects/[id]/shots/[shotId]/upscale/route");

  const shipped = graph.shippedUpscaleGraph();
  const onDisk = JSON.parse(fs.readFileSync(graph.UPSCALE_GRAPH_FILE, "utf8")) as graph.UpscaleGraph;
  assert(JSON.stringify(onDisk) === JSON.stringify(shipped), "the shipped upscale graph matches the builder");
  const byType = (nodes: graph.UpscaleGraph, classType: string) =>
    Object.entries(nodes).filter(([, node]) => node.class_type === classType);
  assert(byType(shipped, "LoadVideo").length === 1, "LoadVideo is in the graph");
  assert(byType(shipped, "GetVideoComponents")[0]?.[1].inputs.video?.[0] === "1", "GetVideoComponents reads LoadVideo");
  const upscaled = byType(shipped, "ImageUpscaleWithModel")[0]?.[1];
  assert(upscaled?.inputs.upscale_model?.[0] === "3" && upscaled.inputs.image?.[0] === "2", "the model upscales the clip frames");
  const deflicker = byType(shipped, "VideoDeflicker")[0];
  assert(deflicker?.[1].inputs.optical_flow?.[0] === "7", "VideoDeflicker uses OpticalFlowLoader");
  assert(deflicker?.[1].inputs.images?.[0] === "4", "deflicker follows the model-sized frames");
  assert(deflicker?.[1].inputs.guide?.[0] === "6", "the guide is the scaled original");
  assert(deflicker?.[1].inputs.strength === 1 && deflicker[1].inputs.direction === "bidirectional" && deflicker[1].inputs.threshold === 0.1, "deflicker uses the node defaults");
  assert(byType(shipped, "OpticalFlowLoader")[0]?.[1].inputs.model_name === graph.RAFT_CHECKPOINT, "the loader asks for raft_large.pth");
  const created = byType(shipped, "CreateVideo")[0]?.[1];
  assert(created?.inputs.images?.[0] === "8" && created.inputs.audio?.[0] === "2" && created.inputs.fps?.[0] === "2", "CreateVideo keeps the source audio and fps");
  const quiet = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "RealESRGAN_x4plus.pth",
    deflicker: false,
  });
  assert(!Object.values(quiet).some((node) => node.class_type === "VideoDeflicker" || node.class_type === "OpticalFlowLoader"), "deflicker off drops those nodes");
  assert(byType(quiet, "CreateVideo")[0]?.[1].inputs.images?.[0] === "4", "deflicker off saves the upscaled frames");
  const sized = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "RealESRGAN_x4plus.pth",
    deflicker: true,
    width: 320,
    height: 180,
  });
  const scales = byType(sized, "ImageScale");
  assert(scales.length === 2 && scales.every(([, node]) => node.inputs.width === 320 && node.inputs.height === 180), "x2 sets both scales");
  assert(byType(sized, "VideoDeflicker")[0]?.[1].inputs.images?.[0] === "5", "deflicker follows the resized frames");
  assert(graph.upscaleTargetSize(160, 90, 2).width === 320 && graph.upscaleTargetSize(161, 91, 1.5).width === 242, "target sizes are even");
  assert(!graph.parseUpscaleModelName("../weights/x.pth").ok, "a path is not a model name");
  assert(!graph.parseUpscaleFactor(3).ok, "x3 is not a factor");
  assert(graph.parseUpscaleDeflicker(undefined).deflicker === true, "deflicker defaults on");
  assert(graph.parseUpscaleMethod(undefined).method === "model", "method defaults to model");
  assert(!graph.parseUpscaleMethod("esrgan").ok, "an unknown method is refused");
  assert(graph.parseUpscaleRadius(undefined).radius === 3, "radius defaults to 3");
  assert(!graph.parseUpscaleRadius(1).ok && !graph.parseUpscaleRadius(5).ok, "radius outside 2-4 is refused");

  const ravuX2 = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "",
    deflicker: true,
    method: "ravu",
    radius: 4,
  });
  assert(byType(ravuX2, "ImageUpscaleRAVU")[0]?.[1].inputs.image?.[0] === "2", "RAVU reads the clip frames");
  assert(byType(ravuX2, "ImageUpscaleRAVU")[0]?.[1].inputs.radius === 4, "RAVU uses the chosen radius");
  assert(!Object.values(ravuX2).some((node) => node.class_type === "UpscaleModelLoader" || node.class_type === "ImageUpscaleWithModel"), "RAVU does not load an upscale model");
  assert(byType(ravuX2, "ImageScale").every(([, node]) => node._meta.title === "Scale Guide"), "RAVU x2 keeps the doubled frames");
  assert(byType(ravuX2, "VideoDeflicker")[0]?.[1].inputs.images?.[0] === "3", "RAVU x2 deflickers the doubled frames");
  const ravuX15 = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "",
    deflicker: true,
    method: "ravu",
    width: 240,
    height: 136,
  });
  const ravuScales = byType(ravuX15, "ImageScale");
  assert(ravuScales.some(([, node]) => node._meta.title === "Scale To Target" && node.inputs.image?.[0] === "3" && node.inputs.width === 240 && node.inputs.height === 136), "RAVU x1.5 scales the doubled frames to the 1.5 size");
  assert(byType(ravuX15, "VideoDeflicker")[0]?.[1].inputs.images?.[0] === "4", "RAVU x1.5 deflickers the resized frames");
  const ravuQuiet = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "",
    deflicker: false,
    method: "ravu",
  });
  assert(!Object.values(ravuQuiet).some((node) => node.class_type === "VideoDeflicker" || node.class_type === "OpticalFlowLoader"), "RAVU deflicker off drops those nodes");
  assert(byType(ravuQuiet, "CreateVideo")[0]?.[1].inputs.images?.[0] === "3", "RAVU deflicker off saves the doubled frames");
  const ravuQuietSized = graph.buildUpscaleGraph({
    videoName: "clip.mp4",
    modelName: "",
    deflicker: false,
    method: "ravu",
    width: 240,
    height: 136,
  });
  assert(byType(ravuQuietSized, "CreateVideo")[0]?.[1].inputs.images?.[0] === "4", "RAVU x1.5 deflicker off saves the resized frames");
  assert(graph.upscaleNeedsTargetSize("model", 2) && graph.upscaleNeedsTargetSize("ravu", 1.5) && !graph.upscaleNeedsTargetSize("ravu", 2), "RAVU x2 does not resize");

  const readyInfo = JSON.parse(fs.readFileSync("fixtures/comfyui/object-info-upscale.json", "utf8")) as Record<string, unknown>;
  const preInfo = JSON.parse(fs.readFileSync("fixtures/comfyui/object-info-upscale-pre-046.json", "utf8")) as Record<string, unknown>;
  const ravuInfo = JSON.parse(fs.readFileSync("fixtures/comfyui/object-info-upscale-ravu.json", "utf8")) as Record<string, unknown>;
  const ready = graph.checkUpscaleReadiness(readyInfo, { modelName: "RealESRGAN_x4plus.pth", deflicker: true });
  assert(ready.ok && !ready.blocksQueue, `ready fixture should pass: ${graph.formatUpscaleIssues(ready)}`);
  assert(ready.inputNotes.some((note) => note.classType === "CreateVideo" && note.input === "chroma_subsampling" && note.fill === "auto"), "chroma is filled from the default");
  const filled = graph.fillUpscaleGraph(
    graph.buildUpscaleGraph({ videoName: "clip.mp4", modelName: "RealESRGAN_x4plus.pth", deflicker: true }),
    readyInfo,
    graph.upscaleModelSlots({ modelName: "RealESRGAN_x4plus.pth", deflicker: true })
  );
  assert(filled.blocked.length === 0 && filled.workflow["9"]?.inputs?.chroma_subsampling === "auto", "the queued graph receives the filled default");
  const pre = graph.checkUpscaleReadiness(preInfo, { modelName: "RealESRGAN_x4plus.pth", deflicker: true });
  assert(!pre.ok && pre.missingNodes.some((issue) => issue.classType === "VideoDeflicker" && /v0\.46\.0/.test(issue.nextStep) && /deflicker off/.test(issue.nextStep)), pre.missingNodes.map((issue) => issue.nextStep).join(" "));
  const preOff = graph.checkUpscaleReadiness(preInfo, { modelName: "RealESRGAN_x4plus.pth", deflicker: false });
  assert(preOff.ok, `deflicker off should pass on a pre-0.46 server: ${graph.formatUpscaleIssues(preOff)}`);
  const missingModel = graph.checkUpscaleReadiness(readyInfo, { modelName: "missing-upscale.pth", deflicker: true });
  assert(!missingModel.ok && missingModel.missingModels.some((issue) => issue.filename === "missing-upscale.pth"), "a missing upscale model is named");
  const noRaft = structuredClone(readyInfo) as {
    OpticalFlowLoader: { input: { required: { model_name: unknown } } };
  };
  noRaft.OpticalFlowLoader.input.required.model_name = [[], {}];
  const raft = graph.checkUpscaleReadiness(noRaft, { modelName: "RealESRGAN_x4plus.pth", deflicker: true });
  assert(!raft.ok && raft.missingModels.some((issue) => /raft_large\.pth/.test(issue.nextStep)), "a missing RAFT file is named");
  const badGraph = graph.buildUpscaleGraph({ videoName: "clip.mp4", modelName: "RealESRGAN_x4plus.pth", deflicker: true });
  const badNode = Object.values(badGraph).find((node) => node.class_type === "VideoDeflicker");
  assert(badNode, "bad graph has VideoDeflicker");
  if (badNode) badNode.inputs.direction = "sideways";
  const bad = graph.checkUpscaleReadiness(readyInfo, {
    modelName: "RealESRGAN_x4plus.pth",
    deflicker: true,
    graph: badGraph,
  });
  assert(!bad.ok && bad.inputBlocks.some((issue) => issue.input === "direction" && /sideways/.test(issue.nextStep)), "a combo value outside the list blocks");
  const unnamed = graph.checkUpscaleReadiness(readyInfo, { modelName: null, deflicker: true });
  assert(!unnamed.ok && /file name/.test(graph.formatUpscaleIssues(unnamed)), "an unnamed upscale model blocks");
  const ravuReady = graph.checkUpscaleReadiness(ravuInfo, { modelName: null, deflicker: true, method: "ravu", radius: 3 });
  assert(ravuReady.ok && !ravuReady.blocksQueue, `RAVU fixture should pass without a model file: ${graph.formatUpscaleIssues(ravuReady)}`);
  const ravuMissing = graph.checkUpscaleReadiness(readyInfo, { modelName: null, deflicker: true, method: "ravu" });
  assert(!ravuMissing.ok && ravuMissing.missingNodes.some((issue) => issue.classType === "ImageUpscaleRAVU" && /v0\.50\.0/.test(issue.nextStep) && /#18674/.test(issue.nextStep)), ravuMissing.missingNodes.map((issue) => issue.nextStep).join(" "));
  assert(!ravuMissing.missingModels.some((issue) => issue.classType === "UpscaleModelLoader"), "RAVU does not require an upscale model file");

  const project = storage.createProject("Upscale check");
  const stillDir = path.join(dataDir, "uploads", project.id);
  fs.mkdirSync(stillDir, { recursive: true });
  fs.writeFileSync(path.join(stillDir, "still.png"), solidPng(stillDir, "still.png", "blue"));
  const shot = storage.createShot({
    projectId: project.id,
    prompt: "A blue card",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: `uploads/${project.id}/still.png`,
  });
  const sourceFile = storage.absoluteOutputPath(project.id, "source.mp4");
  fs.copyFileSync(tinyMp4(), sourceFile.abs);
  const source = storage.createJob({
    projectId: project.id,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "mock",
    imagePath: shot.startImagePath!,
    durationSec: 2,
    seed: 7,
    status: "queued",
  });
  storage.updateJob(source.id, { status: "completed", progress: 100, outputPath: sourceFile.rel });
  const balance = credits.getCreditBalance();

  const preServer = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(preInfo));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      res.writeHead(500);
      res.end("should not queue");
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ provider: "mock", comfyuiBaseUrl: preServer.url });
  const badMethod = await route.POST(
    new NextRequest(`http://127.0.0.1/api/projects/${project.id}/shots/${shot.id}/upscale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "esrgan", model: "RealESRGAN_x4plus.pth" }),
    }),
    { params: { id: project.id, shotId: shot.id } }
  );
  const badMethodBody = (await badMethod.json()) as { error?: string };
  assert(badMethod.status === 400 && /method must be/.test(badMethodBody.error || ""), badMethodBody.error || String(badMethod.status));
  const badRadius = await route.POST(
    new NextRequest(`http://127.0.0.1/api/projects/${project.id}/shots/${shot.id}/upscale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ method: "ravu", radius: 5 }),
    }),
    { params: { id: project.id, shotId: shot.id } }
  );
  const badRadiusBody = (await badRadius.json()) as { error?: string };
  assert(badRadius.status === 400 && /radius must be/.test(badRadiusBody.error || ""), badRadiusBody.error || String(badRadius.status));
  assert(storage.listJobs(project.id).length === 1, "a refused method or radius does not create a take");
  const refused = await route.POST(
    new NextRequest(`http://127.0.0.1/api/projects/${project.id}/shots/${shot.id}/upscale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "RealESRGAN_x4plus.pth", factor: "x2" }),
    }),
    { params: { id: project.id, shotId: shot.id } }
  );
  const refusedBody = (await refused.json()) as { error?: string };
  assert(refused.status === 400 && /v0\.46\.0/.test(refusedBody.error || "") && /deflicker off/.test(refusedBody.error || ""), refusedBody.error || String(refused.status));
  assert(storage.listJobs(project.id).length === 1, "a refused upscale does not create a take");
  await preServer.close();

  let posted = "";
  const mp4 = fs.readFileSync(sourceFile.abs);
  const standin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && (url.pathname === "/api/system_stats" || url.pathname === "/api/object_info")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(url.pathname === "/api/object_info" ? JSON.stringify(readyInfo) : JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "clip.mp4", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        posted = body;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "upscale-1" }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/upscale-1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "upscale-1": {
            status: { status_str: "success", completed: true },
            outputs: { "10": { images: [{ filename: "star-dust-upscale_00001_.mp4", subfolder: "", type: "output" }] } },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ comfyuiBaseUrl: standin.url });
  const accepted = await route.POST(
    new NextRequest(`http://127.0.0.1/api/projects/${project.id}/shots/${shot.id}/upscale`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "RealESRGAN_x4plus.pth", factor: 2, deflicker: true }),
    }),
    { params: { id: project.id, shotId: shot.id } }
  );
  const acceptedBody = (await accepted.json()) as { job?: { id?: string }; note?: string; error?: string };
  assert(accepted.status === 200 && acceptedBody.job?.id, acceptedBody.error || String(accepted.status));
  assert(/does not spend hosted credits/.test(acceptedBody.note || ""), acceptedBody.note || "");
  await providers.waitForQueue();
  const upscaledJob = storage.getJob(acceptedBody.job?.id || "");
  const original = storage.getJob(source.id);
  assert(original?.status === "completed" && original.outputPath === sourceFile.rel, "the original take is kept");
  assert(upscaledJob?.status === "completed" && upscaledJob.outputPath && upscaledJob.outputPath !== original.outputPath, `upscale status ${upscaledJob?.status} ${upscaledJob?.error || ""}`);
  assert(upscaledJob.upscale?.sourceJobId === source.id && upscaledJob.upscale.model === "RealESRGAN_x4plus.pth" && upscaledJob.upscale.factor === 2 && upscaledJob.upscale.deflicker === true, "upscale settings are stored");
  assert(upscaledJob.provider === "mock" && upscaledJob.clipCheck && upscaledJob.clipCheck.frames > 0, "the upscaled take is inspected");
  assert(storage.getShot(shot.id)?.selectedJobId === upscaledJob.id, "the new take is the one in the stitch");
  assert(credits.getCreditBalance() === balance, "upscale does not spend hosted credits");
  const prompt = JSON.parse(posted) as { prompt: graph.UpscaleGraph };
  assert(prompt.prompt["1"]?.inputs?.file === "clip.mp4", "the clip was uploaded");
  assert(prompt.prompt["3"]?.inputs?.model_name === "RealESRGAN_x4plus.pth", "the chosen model is sent");
  assert(prompt.prompt["5"]?.inputs?.width === 320 && prompt.prompt["6"]?.inputs?.width === 320, "x2 is 320 wide from 160");
  assert(prompt.prompt["8"]?.class_type === "VideoDeflicker" && prompt.prompt["8"].inputs.guide?.[0] === "6", "the guide is wired");
  assert(prompt.prompt["9"]?.inputs?.audio?.[0] === "2" && prompt.prompt["9"].inputs.fps?.[0] === "2", "fps and audio stay linked");
  assert(prompt.prompt["9"]?.inputs?.chroma_subsampling === "auto", "the omitted required input was filled");
  const exported = await edit.buildEditExport(project.id);
  const manifest = exported.manifests.find((item) => item.filename.endsWith(".mp4"));
  assert(manifest?.upscale?.model === "RealESRGAN_x4plus.pth" && manifest.upscale.factor === 2 && manifest.upscale.deflicker === true, "the edit manifest records the upscale");
  assert(manifest.upscale.method === "model" && manifest.upscale.radius == null, "the edit manifest records the model method");
  assert(manifest.upscale.sourceVersion === 1 && manifest.upscale.sourceFilename?.endsWith("_v01.mp4"), manifest.upscale.sourceFilename || "");
  assert(manifest.upscale.strength === 1 && manifest.upscale.direction === "bidirectional" && manifest.upscale.threshold === 0.1, "the manifest records the deflicker settings");
  await standin.close();

  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const infoServer = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(readyInfo));
  });
  const cli = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(tsxBin, ["scripts/comfy-check.ts", "--url", infoServer.url, "--workflow", "upscale", "--upscale-model", "RealESRGAN_x4plus.pth"], {
      cwd: process.cwd(),
      env: { ...process.env, COMFYUI_BASE_URL: "", COMFYUI_AUTH_HEADER: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  assert(cli.status === 0 && /Result: pass/.test(cli.stdout), `comfy:check upscale\n${cli.stdout}\n${cli.stderr}`);
  await infoServer.close();
  const oldServer = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(preInfo));
  });
  const oldCli = await new Promise<{ status: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(tsxBin, ["scripts/comfy-check.ts", "--url", oldServer.url, "--workflow", "upscale", "--upscale-model", "RealESRGAN_x4plus.pth"], {
      cwd: process.cwd(),
      env: { ...process.env, COMFYUI_BASE_URL: "", COMFYUI_AUTH_HEADER: "" },
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout }));
  });
  assert(oldCli.status !== 0 && /VideoDeflicker/.test(oldCli.stdout) && /v0\.46\.0/.test(oldCli.stdout), oldCli.stdout);
  const offCli = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(tsxBin, ["scripts/comfy-check.ts", "--url", oldServer.url, "--workflow", "upscale", "--upscale-model", "RealESRGAN_x4plus.pth", "--deflicker-off"], {
      cwd: process.cwd(),
      env: { ...process.env, COMFYUI_BASE_URL: "", COMFYUI_AUTH_HEADER: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  assert(offCli.status === 0 && /Result: pass/.test(offCli.stdout), `deflicker off cli\n${offCli.stdout}\n${offCli.stderr}`);
  await oldServer.close();
  const ravuServer = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(ravuInfo));
  });
  const ravuCli = await new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(tsxBin, ["scripts/comfy-check.ts", "--url", ravuServer.url, "--workflow", "upscale", "--upscale-method", "ravu"], {
      cwd: process.cwd(),
      env: { ...process.env, COMFYUI_BASE_URL: "", COMFYUI_AUTH_HEADER: "" },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
  assert(ravuCli.status === 0 && /Result: pass/.test(ravuCli.stdout), `comfy:check ravu\n${ravuCli.stdout}\n${ravuCli.stderr}`);
  await ravuServer.close();
  const noRavuServer = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify(readyInfo));
  });
  const noRavuCli = await new Promise<{ status: number | null; stdout: string }>((resolve, reject) => {
    const child = spawn(tsxBin, ["scripts/comfy-check.ts", "--url", noRavuServer.url, "--workflow", "upscale", "--upscale-method", "ravu"], {
      cwd: process.cwd(),
      env: { ...process.env, COMFYUI_BASE_URL: "", COMFYUI_AUTH_HEADER: "" },
    });
    let stdout = "";
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, stdout }));
  });
  assert(noRavuCli.status !== 0 && /ImageUpscaleRAVU/.test(noRavuCli.stdout) && /v0\.50\.0/.test(noRavuCli.stdout) && /#18674/.test(noRavuCli.stdout), noRavuCli.stdout);
  await noRavuServer.close();
  storage.saveSettings({ provider: "mock", comfyuiBaseUrl: "http://127.0.0.1:8188" });
}

async function checkSteppeH3Example() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "minimax-h3-steppe-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "minimax-h3-steppe-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the Steppe H3 example is an API export");
  assert(Object.keys(graph).length === 19, `Steppe H3 example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "LoadImage",
    "MiniMaxH3ImageToVideo",
    "KSamplerSelect",
    "BasicScheduler",
    "BasicGuider",
    "RandomNoise",
    "SamplerCustomAdvanced",
    "LTXVSeparateAVLatent",
    "SteppeLoadUpscaler",
    "SteppeUpscaleLatent",
    "VAEDecode",
    "VAEDecodeAudio",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `Steppe H3 example includes ${name}`);
  }
  assert(classes.size === 17, `Steppe H3 example class count ${classes.size}`);
  assert(graph["2"]?.inputs?.type === "minimax", "CLIPLoader type is minimax");
  assert(graph["1"]?.inputs?.unet_name === "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "the diffusion file is the FL2VA int8 trunk");
  assert(graph["3"]?.inputs?.vae_name === "minimax_h3_video_vae_int8_convrot.safetensors", "video decode uses the H3 video VAE");
  assert(graph["4"]?.inputs?.vae_name === "minimax_h3_audio_vae_fp32.safetensors", "audio decode uses the H3 audio VAE");
  assert(graph["6"]?.inputs?.width === 384 && graph["6"]?.inputs?.height === 544 && graph["6"]?.inputs?.length === 124, "the export is 384x544 and 124 frames");
  assert(graph["6"]?.inputs?.first_frame?.[0] === "5" && graph["6"]?.inputs?.last_frame?.[0] === "19", "the first and last frames are connected");
  assert(graph["7"]?.inputs?.sampler_name === "res_multistep", "the sampler is res_multistep");
  assert(graph["8"]?.inputs?.steps === 20 && graph["8"]?.inputs?.scheduler === "simple" && graph["8"]?.inputs?.model?.[0] === "1", "the scheduler is 20 simple steps on the diffusion loader");
  assert(graph["16"]?.class_type === "LTXVSeparateAVLatent" && graph["16"]?.inputs?.av_latent?.[0] === "11", "Separate AV Latent reads the sampler");
  assert(graph["18"]?.inputs?.latent?.[0] === "16" && graph["18"]?.inputs?.latent?.[1] === 0, "Steppe reads the video latent");
  assert(graph["18"]?.inputs?.upscaler?.[0] === "17", "Steppe reads the loader");
  assert(graph["18"]?.inputs?.spatial === true && graph["18"]?.inputs?.temporal === true, "spatial and temporal upscaling are on");
  assert(graph["18"]?.inputs?.hff === 0.95 && graph["18"]?.inputs?.guidance === 1 && graph["18"]?.inputs?.steps === 0, "HFF is 0.95, guidance is 1, and steps stay 0");
  assert(graph["17"]?.inputs?.model_name === "steppe_h3_video_259M_4step.safetensors", "the upscaler file is the four-step H3 video model");
  assert(graph["17"]?.inputs?.h3_tiling === "auto" && graph["17"]?.inputs?.dtype === "auto" && graph["17"]?.inputs?.compile === false, "h3_tiling is auto");
  assert(graph["12"]?.inputs?.samples?.[0] === "18" && graph["12"]?.inputs?.vae?.[0] === "3", "video decode reads the upscaled latent and the H3 video VAE");
  assert(graph["13"]?.inputs?.samples?.[0] === "16" && graph["13"]?.inputs?.samples?.[1] === 1 && graph["13"]?.inputs?.vae?.[0] === "4", "audio decode reads the separated audio latent");
  assert(graph["14"]?.inputs?.images?.[0] === "12" && graph["14"]?.inputs?.audio?.[0] === "13", "CreateVideo keeps the original audio around the upscaler");
  assert(graph["14"]?.inputs?.fps === 48, "the export fps is already twice 24");
  assert(graph["15"]?.inputs?.filename_prefix === "video/minimax-h3-steppe", "SaveVideo keeps the example prefix");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `Steppe H3 mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(valid.map.frames?.playback?.scale === 2 && valid.map.frames.playback.lengthScale === 2 && valid.map.frames.playback.lengthOffset === -5, "playback doubles fps and uses 2n-5");
  assert(valid.map.frames.fps === 24 && valid.map.frames.rule?.text === "17n+5" && valid.map.frames.min === 22 && valid.map.frames.max === 124, "frames are counted at 24 fps on 17n+5");
  assert(custom.playbackFps(valid.map.frames) === 48, "playback fps is 48");
  assert(custom.playedFrameCount(22, valid.map.frames) === 39, "22 sampled frames play as 39");
  assert(custom.playedFrameCount(39, valid.map.frames) === 73, "39 sampled frames play as 73");
  assert(custom.playedFrameCount(124, valid.map.frames) === 243, "124 sampled frames play as 243");
  const one = custom.snapFrameCount(1, valid.map.frames, valid.map.frames.max);
  const four = custom.snapFrameCount(4, valid.map.frames, valid.map.frames.max);
  const five = custom.snapFrameCount(5, valid.map.frames, valid.map.frames.max);
  assert(one === 39 && custom.playedFrameCount(one, valid.map.frames) === 73, "one second samples 39 frames and plays 73");
  assert(four === 107 && custom.playedFrameCount(four, valid.map.frames) === 209, "four seconds sample 107 frames and play 209");
  assert(five === 124 && custom.playedFrameCount(five, valid.map.frames) === 243, "five seconds sample 124 frames and play 243");
  assert(custom.snapFrameCount(10, valid.map.frames, valid.map.frames.max) === 124, "a longer shot stays at 124 sampled frames");
  assert(/twice the sampled length, minus 5 frames, at 48 fps/.test(custom.defaultsSummary(valid.map)), "the summary names the played length and fps");
  const low = custom.lowMemorySummary(valid.map);
  assert(low.changes && /caps the frame count at 22/.test(low.text), "low memory caps the sampled length at 22");
  assert(valid.map.seed !== null && valid.map.steps !== null && valid.map.cfg === null, "seed and steps are named, and CFG stays unnamed");
  assert(valid.map.endImage?.optional === true && valid.map.model[0]?.node === "1", "the end still is optional and LoRAs follow the diffusion loader");
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    endImageName: "harbor-end.png",
    prompt: "integrated_multimodal_description: A lantern over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["5"]?.inputs?.image === "harbor.png", "injection writes the start image");
  assert(injected["19"]?.inputs?.image === "harbor-end.png", "injection writes the end image");
  assert(injected["6"]?.inputs?.last_frame?.[0] === "19", "the last frame stays connected");
  assert(injected["6"]?.inputs?.prompt === "integrated_multimodal_description: A lantern over the water.", "injection writes the prompt");
  assert(injected["10"]?.inputs?.noise_seed === 4242, "injection writes the seed");
  assert(injected["6"]?.inputs?.length === 107, "four seconds write 107 sampled frames");
  assert(injected["14"]?.inputs?.fps === 48, "injection writes 48 fps");
  assert(injected["6"]?.inputs?.width === 384 && injected["6"]?.inputs?.height === 224, "1920x1080 fits in 384x544");
  assert(injected["18"]?.inputs?.hff === 0.95 && injected["17"]?.inputs?.model_name === "steppe_h3_video_259M_4step.safetensors", "injection does not rewrite the upscaler");
  assert(injected["13"]?.inputs?.samples?.[0] === "16" && injected["12"]?.inputs?.samples?.[0] === "18", "audio still goes around the upscaler");
  const open = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 320,
    height: 224,
    lowMemory: false,
  });
  assert(!open["19"] && !Object.prototype.hasOwnProperty.call(open["6"]?.inputs ?? {}, "last_frame"), "a shot with no end still drops the end image");
  assert(open["6"]?.inputs?.first_frame?.[0] === "5" && open["5"]?.inputs?.image === "harbor.png", "the start image stays");
  assert(open["6"]?.inputs?.width === 320 && open["6"]?.inputs?.height === 224, "a still inside the box is not enlarged");
  const short = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: true,
  });
  assert(short["6"]?.inputs?.length === 22 && short["14"]?.inputs?.fps === 48, "low memory samples 22 frames and still writes 48 fps");
  assert(custom.playedFrameCount(22, valid.map.frames) === 39, "22 sampled frames still play as 39");
  assert(short["6"]?.inputs?.width === 384 && short["6"]?.inputs?.height === 224, "low memory does not shrink the box");
  const stepped = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 8, cfg: 1 });
  assert(stepped.applied.steps === 8 && stepped.workflow["8"]?.inputs?.steps === 8, "a step override is written on the scheduler");
  assert(stepped.applied.cfg == null && stepped.notes.some((note) => /CFG 1/.test(note) && /cfg input/.test(note)), "CFG is named and not written");
  const framesOnly = { ...mapping, frames: { ...(mapping.frames as object) } } as Record<string, unknown>;
  const bareFrames = framesOnly.frames as Record<string, unknown>;
  delete bareFrames.playback;
  const bare = custom.validateCustomGraph(graph, framesOnly);
  assert(bare.ok && bare.map.frames?.playback === null, `a mapping without playback should validate: ${bare.ok ? "" : bare.errors.join(" | ")}`);
  if (bare.ok) {
    const kept = custom.injectCustomWorkflow(bare.nodes, bare.map, {
      imageName: "harbor.png",
      prompt: "a lantern",
      seed: 1,
      durationSec: 4,
      width: 384,
      height: 544,
      lowMemory: false,
    });
    assert(kept["6"]?.inputs?.length === 107 && kept["14"]?.inputs?.fps === 48, "without playback the export fps stays 48");
    assert(custom.playedFrameCount(107, bare.map.frames!) === 107, "without a length change the played count is the sampled count");
  }
  const badScale = custom.validateCustomGraph(graph, {
    ...mapping,
    frames: { ...(mapping.frames as object), playback: { node: "14", input: "fps", scale: 1 } },
  });
  assert(!badScale.ok, "scale 1 is not a playback change");
  if (!badScale.ok) {
    assert(badScale.errors.some((error) => /playback scale/.test(error)), `the scale error is named\n${badScale.errors.join(" | ")}`);
  }
  const half = custom.validateCustomGraph(graph, {
    ...mapping,
    frames: {
      ...(mapping.frames as object),
      playback: { node: "14", input: "fps", scale: 2, lengthScale: 2 },
    },
  });
  assert(!half.ok, "lengthScale without lengthOffset is refused");
  if (!half.ok) {
    assert(half.errors.some((error) => /lengthScale and lengthOffset/.test(error)), `the pair error is named\n${half.errors.join(" | ")}`);
  }

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-h3-steppe.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "steppe_h3_video_259M_4step.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("steppe_h3"))?.folder === "models/latent_upscale_models", "the Steppe file is a latent upscale model");
  assert(slots.find((slot) => slot.filename.startsWith("minimax_h3_fl2va"))?.folder === "models/diffusion_models", "the trunk is a diffusion file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `Steppe H3 fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const absent = structuredClone(objectInfo);
  delete absent.SteppeLoadUpscaler;
  delete absent.SteppeUpscaleLatent;
  delete absent.LTXVSeparateAVLatent;
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing Steppe nodes block the queue");
  for (const name of ["SteppeLoadUpscaler", "SteppeUpscaleLatent"]) {
    const text = missingNodes.missingNodes.find((issue) => issue.classType === name)?.nextStep ?? "";
    assert(/ComfyUI-Steppe/.test(text) && /1\.4\.0/.test(text) && /custom graph/.test(text), `the install hint names the pack\n${text}`);
    assert(/does not install nodes/.test(text) && !/Update ComfyUI/.test(text), "a Steppe node is not described as a core ComfyUI update");
  }
  const separateText = missingNodes.missingNodes.find((issue) => issue.classType === "LTXVSeparateAVLatent")?.nextStep ?? "";
  assert(/Update ComfyUI/.test(separateText) && !/ComfyUI-Steppe/.test(separateText), "a missing core node still says to update ComfyUI");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  bareFiles.SteppeLoadUpscaler.input.required.model_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  assert(fileText.includes("steppe_h3_video_259M_4step.safetensors") && fileText.includes("models/latent_upscale_models"), "the file note names the Steppe weight and folder");
  assert(fileText.includes("minimax_h3_video_vae_int8_convrot.safetensors") && /does not download weights/.test(fileText), "the file note names the video VAE and does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:minimax-h3-steppe-i2v", missingFiles, {
    title: "MiniMax H3 Steppe image-to-video (example)",
    file: "data/workflows/minimax-h3-steppe-i2v.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && fileTable.includes("steppe_h3_video_259M_4step.safetensors"), "the check table fails the missing Steppe weight");

  const steppeData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-h3-steppe-"));
  const workflowDir = path.join(steppeData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "minimax-h3-steppe-i2v.api.json"), path.join(workflowDir, "minimax-h3-steppe-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "minimax-h3-steppe-i2v.map.json"), path.join(workflowDir, "minimax-h3-steppe-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = steppeData;
  assert(files.listCustomGraphSlugs().includes("minimax-h3-steppe-i2v"), "the slug is listed from data/workflows");
  const described = files.describeCustomGraph("custom:minimax-h3-steppe-i2v");
  assert(described?.ok && described.readsPrompt && !described.needsEndImage, "the listed graph reads the prompt and does not require an end still");
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("steppe check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: steppeData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:minimax-h3-steppe-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when Steppe nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut) && nodeOut.includes("SteppeLoadUpscaler") && nodeOut.includes("ComfyUI-Steppe"), `comfy:check names the pack\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:minimax-h3-steppe-i2v"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0 && fileOut.includes("steppe_h3_video_259M_4step.safetensors"), `comfy:check names the Steppe weight\n${fileOut}`);
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:minimax-h3-steppe-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the Steppe H3 fixture\n${passOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(steppeData, { recursive: true, force: true });
  }
}

async function checkFastPan2Example() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const loras = await import("../src/lib/loras");
  const graphLib = await import("../src/lib/lora-graph");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "fastpan2-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "fastpan2-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the FastPAN2 example is an API export");
  assert(Object.keys(graph).length === 24, `FastPAN2 example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "BlockSparseAttention",
    "CLIPLoader",
    "VAELoader",
    "PrimitiveStringMultiline",
    "PrimitiveFloat",
    "TextGenerateV2",
    "RegexReplace",
    "RegexExtract",
    "PreviewAny",
    "StringFormat",
    "CLIPTextEncode",
    "LoadImage",
    "Wan22ImageToVideoLatent",
    "KSampler",
    "VAEDecode",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `FastPAN2 example includes ${name}`);
  }
  assert(classes.size === 18, `FastPAN2 example class count ${classes.size}`);
  assert(!classes.has("MarkdownNote") && !classes.has("ComfyMathExpression"), "the example leaves out notes and the math expression");
  assert(graph["1"]?.inputs?.unet_name === "fastpan2_int8_convrot.safetensors", "the diffusion file is the FastPAN2 int8 checkpoint");
  assert(graph["3"]?.inputs?.clip_name === "qwen3.5_9b_int8_convrot.safetensors" && graph["3"]?.inputs?.type === "pan2", "the video text encoder is the int8 Qwen3.5-9B file");
  assert(graph["24"]?.inputs?.clip_name === "qwen3.8_27b_w4a8.safetensors" && graph["24"]?.inputs?.type === "stable_diffusion", "the caption model is the Qwen3.8-27B file");
  assert(graph["4"]?.inputs?.vae_name === "wan2.2_vae.safetensors", "the VAE is the Wan 2.2 file");
  assert(graph["5"]?.inputs?.image === "star-dust-start.png", "the start image is the shared placeholder");
  assert(graph["2"]?.inputs?.selection === "vsa" && graph["2"]?.inputs?.["selection.keep_percent"] === 10, "sparse attention is vsa at 10 percent");
  assert(graph["2"]?.inputs?.model?.[0] === "1", "sparse attention reads the diffusion loader");
  assert(graph["7"]?.inputs?.value === 5, "the rewriter duration stays 5 seconds");
  assert(graph["26"]?.inputs?.["f_string"] === "{a}\n\nduration_sec: {b:g}", "the rewriter request names duration_sec");
  assert(graph["26"]?.inputs?.["values.a"]?.[0] === "6" && graph["26"]?.inputs?.["values.b"]?.[0] === "7", "the request reads the action text and the duration");
  assert(graph["10"]?.inputs?.prompt?.[0] === "26" && graph["10"]?.inputs?.system_prompt?.[0] === "9", "TextGenerateV2 reads the request and the policy");
  assert(graph["10"]?.inputs?.clip?.[0] === "24" && graph["10"]?.inputs?.["images.image1"]?.[0] === "5", "the caption model sees the start image");
  assert(graph["44:37"]?.inputs?.string?.[0] === "10", "the extractor starts from the generated text");
  assert(graph["44:38"]?.inputs?.string?.[0] === "44:37" && graph["44:38"]?.class_type === "RegexExtract", "the subgraph id is the API export's parent:inner id");
  assert(graph["44:39"]?.inputs?.string?.[0] === "44:38" && graph["44:40"]?.inputs?.string?.[0] === "44:39", "the caption chain is trim, extract, unescape, then normalize");
  assert(graph["41"]?.inputs?.source?.[0] === "44:40" && graph["12"]?.inputs?.text?.[0] === "41", "PreviewAny passes the caption to the positive encode");
  assert(graph["14"]?.inputs?.["values.a"]?.[0] === "7" && (String(graph["14"]?.inputs?.["f_string"]).match(/\{a:g\}/g) || []).length === 3, "the negative template fills three ranges from the duration");
  assert(graph["16"]?.inputs?.width === 1248 && graph["16"]?.inputs?.height === 800 && graph["16"]?.inputs?.length === 121, "the export is 1248x800 and 121 frames");
  assert(typeof graph["16"]?.inputs?.length === "number", "length is a value, not a wire");
  assert(graph["17"]?.inputs?.seed === 43 && graph["17"]?.inputs?.steps === 8 && graph["17"]?.inputs?.cfg === 1, "the sampler is 8 steps at CFG 1");
  assert(graph["17"]?.inputs?.sampler_name === "euler" && graph["17"]?.inputs?.scheduler === "simple" && graph["17"]?.inputs?.model?.[0] === "2", "KSampler is euler/simple on the sparse model");
  assert(graph["19"]?.inputs?.fps === 24 && graph["20"]?.class_type === "SaveVideo", "CreateVideo stays at 24 fps and SaveVideo is the output");
  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `FastPAN2 mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "1" && valid.map.model[0]?.output === 0,
    "FastPAN2 names UNETLoader node 1"
  );
  assert(graph["1"]?.class_type === "UNETLoader", "FastPAN2 node 1 is UNETLoader");
  assert(loras.workflowLoadsLoras("custom:fastpan2-i2v", valid.map.model), "a named model loads LoRAs");
  assert(valid.map.prompt?.node === "6" && valid.map.prompt.input === "value", "the prompt is the action text");
  assert(valid.map.seed !== null && valid.map.steps !== null && valid.map.cfg !== null, "seed, steps, and CFG are named");
  assert(valid.map.negativePrompt === null && valid.map.endImage === null && valid.map.lowMemory === null, "the negative is not a writable field, and there is no end image or low-memory cap");
  assert(valid.map.frames?.node === "16" && valid.map.frames.input === "length", "frames write the latent length");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "4n+1", "frames use 24 fps and 4n+1");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 481, "frame bounds follow the latent minimum and the 20 second cap");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 25, "one second becomes 25 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 97, "four seconds become 97 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 121, "five seconds become 121 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 241, "ten seconds become 241 frames");
  assert(custom.snapFrameCount(20, valid.map.frames!, valid.map.frames!.max) === 481, "twenty seconds become 481 frames");
  assert(custom.snapFrameCount(30, valid.map.frames!, valid.map.frames!.max) === 481, "a longer shot stays at 481 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(!low.changes && /does nothing/.test(low.text), "low memory does nothing for this mapping");
  const durationBefore = graph["7"]?.inputs?.value;
  const negativeBefore = graph["14"]?.inputs?.["f_string"];
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "The lantern swings once over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["5"]?.inputs?.image === "harbor.png", "FastPAN2 injection writes the start image");
  assert(injected["6"]?.inputs?.value === "The lantern swings once over the water.", "FastPAN2 injection writes the action text");
  assert(injected["7"]?.inputs?.value === durationBefore, "the rewriter duration stays 5 seconds");
  assert(injected["26"]?.inputs?.["values.b"]?.[0] === "7", "the rewriter still reads that duration");
  assert(injected["14"]?.inputs?.["f_string"] === negativeBefore, "the negative template stays");
  assert(injected["17"]?.inputs?.seed === 4242, "FastPAN2 injection writes the seed");
  assert(injected["16"]?.inputs?.length === 97, "four seconds write 97 frames");
  assert(injected["16"]?.inputs?.width === 1248 && injected["16"]?.inputs?.height === 704, "1920x1080 fits in 1248x800");
  assert(injected["16"]?.inputs?.batch_size === 1, "batch size stays 1");
  assert(injected["17"]?.inputs?.steps === 8 && injected["17"]?.inputs?.cfg === 1, "steps and CFG stay at the export until an override");
  assert(injected["19"]?.inputs?.fps === 24, "CreateVideo fps stays 24");
  assert(injected["1"]?.inputs?.unet_name === "fastpan2_int8_convrot.safetensors", "injection does not rewrite the checkpoint");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(small["16"]?.inputs?.width === 640 && small["16"]?.inputs?.height === 480, "a still inside the box is not enlarged");
  assert(small["16"]?.inputs?.length === 97 && small["7"]?.inputs?.value === 5, "low memory does not change the frame count or the rewriter duration");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["16"]?.inputs?.width === 992 && snapped["16"]?.inputs?.height === 608, "sides snap to 32");
  const overridden = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 12, cfg: 1.5 });
  assert(overridden.applied.steps === 12 && overridden.applied.cfg === 1.5, "a step count and CFG are written");
  assert(overridden.workflow["17"]?.inputs?.steps === 12 && overridden.workflow["17"]?.inputs?.cfg === 1.5, "KSampler receives the override");
  assert(overridden.notes.length === 0, "a named override does not add a skipped-input note");
  const withLora = graphLib.injectModelLoras(valid.nodes, [{ name: "example.safetensors", strength: 0.8 }], valid.map.model);
  assert(withLora["lora_1_1"]?.inputs?.model?.[0] === "1" && withLora["lora_1_1"]?.inputs?.lora_name === "example.safetensors", "a LoRA list is inserted after UNETLoader");
  assert(withLora["2"]?.inputs?.model?.[0] === "lora_1_1" && withLora["17"]?.inputs?.model?.[0] === "2", "sparse attention reads the LoRA chain and KSampler still reads sparse attention");

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-fastpan2.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, unknown>;
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "fastpan2_int8_convrot.safetensors",
    "qwen3.5_9b_int8_convrot.safetensors",
    "qwen3.8_27b_w4a8.safetensors",
    "wan2.2_vae.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("fastpan2_int8"))?.folder === "models/diffusion_models", "the checkpoint is a diffusion file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3.5_9b"))?.folder === "models/text_encoders", "the video text encoder is a text-encoder file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3.8_27b"))?.folder === "models/text_encoders", "the caption model is a text-encoder file");
  assert(slots.find((slot) => slot.filename === "wan2.2_vae.safetensors")?.folder === "models/vae", "the VAE is a VAE file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `FastPAN2 fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );

  const absent = structuredClone(objectInfo);
  for (const key of ["BlockSparseAttention", "TextGenerateV2"]) {
    delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  const nodeText = missingNodes.missingNodes.map((issue) => issue.nextStep).join("\n");
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing FastPAN2 core nodes block the queue");
  assert(nodeText.includes("BlockSparseAttention") && nodeText.includes("TextGenerateV2"), `missing-node text names both nodes\n${nodeText}`);
  assert(/does not install nodes/.test(nodeText) && /Update ComfyUI/.test(nodeText), "a missing core node says to update ComfyUI and does not offer to install it");
  assert(!/VAEDecode/.test(nodeText) && !/LoadImage/.test(nodeText), "core nodes that the fixture still lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "fastpan2_int8_convrot.safetensors",
    "qwen3.5_9b_int8_convrot.safetensors",
    "qwen3.8_27b_w4a8.safetensors",
    "wan2.2_vae.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(fileText.includes("models/diffusion_models") && fileText.includes("models/text_encoders") && fileText.includes("models/vae"), "the file note names the three folders");
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:fastpan2-i2v", missingFiles, {
    title: "FastPAN2 image-to-video (example)",
    file: "data/workflows/fastpan2-i2v.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("fastpan2_int8_convrot.safetensors") && fileTable.includes("qwen3.8_27b_w4a8.safetensors"), "the weight table names the checkpoint and the caption model");

  const fastData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-fastpan2-"));
  const workflowDir = path.join(fastData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "fastpan2-i2v.api.json"), path.join(workflowDir, "fastpan2-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "fastpan2-i2v.map.json"), path.join(workflowDir, "fastpan2-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = fastData;
  assert(files.listCustomGraphSlugs().includes("fastpan2-i2v"), "the slug is listed from data/workflows");
  const described = files.describeCustomGraph("custom:fastpan2-i2v");
  assert(
    described.ok && described.readsPrompt && described.loadsLoras && described.sendsSteps && described.sendsCfg && described.outputNode === "20",
    "the loaded graph reads the prompt, writes steps and CFG, loads LoRAs, and saves from node 20"
  );
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fastpan2 check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: fastData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:fastpan2-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when FastPAN2 nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing FastPAN2 nodes");
    assert(nodeOut.includes("BlockSparseAttention") && nodeOut.includes("TextGenerateV2"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut), "comfy:check does not offer to install nodes");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:fastpan2-i2v"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when FastPAN2 weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("fastpan2_int8_convrot.safetensors"), `comfy:check names the checkpoint\n${fileOut}`);
    assert(fileOut.includes("qwen3.8_27b_w4a8.safetensors") && fileOut.includes("wan2.2_vae.safetensors"), "comfy:check names the caption model and the VAE");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download FastPAN2 weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:fastpan2-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the FastPAN2 fixture\n${passOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(fastData, { recursive: true, force: true });
  }
}

async function checkPikaH3FlexExample() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const loras = await import("../src/lib/loras");
  const graphLib = await import("../src/lib/lora-graph");
  const sparse = await import("../src/lib/sparse-attention");
  const sparseRun = await import("../src/lib/sparse-run");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pika-h3-flex-fl2va.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "pika-h3-flex-fl2va.map.json"), "utf8")
  ) as Record<string, unknown>;
  const shipped = JSON.parse(
    fs.readFileSync(path.join(process.cwd(), "workflows", "comfyui-minimax-h3-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the Pika H3 Flex example is an API export");
  assert(Object.keys(graph).length === 17, `Pika H3 Flex example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "CLIPLoader",
    "VAELoader",
    "LoadImage",
    "LoraLoaderModelOnly",
    "MiniMaxH3ImageToVideo",
    "KSamplerSelect",
    "ManualSigmas",
    "BasicGuider",
    "RandomNoise",
    "SamplerCustomAdvanced",
    "VAEDecode",
    "VAEDecodeAudio",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `Pika H3 Flex example includes ${name}`);
  }
  assert(classes.size === 15, `Pika H3 Flex example class count ${classes.size}`);
  assert(
    !classes.has("ComfyMathExpression") &&
      !classes.has("PrimitiveFloat") &&
      !classes.has("PrimitiveInt") &&
      !classes.has("GetImageSize") &&
      !classes.has("MarkdownNote") &&
      !classes.has("BasicScheduler") &&
      !classes.has("BlockSparseAttention"),
    "the example leaves out the subgraph math, notes, the scheduler, and a baked-in sparse node"
  );
  assert(graph["1"]?.inputs?.unet_name === "minimax_h3_fl2va_pruned_int8_convrot.safetensors", "the diffusion file is the FL2VA int8 trunk");
  assert(graph["1"]?.inputs?.weight_dtype === "default", "UNETLoader weight dtype is default");
  assert(graph["2"]?.inputs?.type === "minimax" && graph["2"]?.inputs?.device === "default", "CLIPLoader type is minimax");
  assert(graph["2"]?.inputs?.clip_name === "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "the text encoder is the MiniMax H3 file");
  assert(graph["3"]?.inputs?.vae_name === "minimax_h3_video_vae_int8_convrot.safetensors", "the video VAE is the int8 file");
  assert(graph["4"]?.inputs?.vae_name === "minimax_h3_audio_vae_fp32.safetensors", "the audio VAE is the fp32 file");
  assert(graph["16"]?.class_type === "LoraLoaderModelOnly", "node 16 is the Pika LoRA loader");
  assert(graph["16"]?.inputs?.lora_name === "pika_h3_flex_fl2va_v1_bf16.safetensors", "the LoRA is the Pika H3 Flex FL2VA file");
  assert(graph["16"]?.inputs?.strength_model === 1 && (graph["16"]?.inputs?.model as unknown[])?.[0] === "1", "the LoRA reads the diffusion loader at strength 1");
  assert((graph["16"]?.inputs?.model as unknown[])?.[1] === 0, "the LoRA reads UNETLoader MODEL slot 0");
  assert(graph["5"]?.inputs?.image === "star-dust-start.png" && graph["17"]?.inputs?.image === "star-dust-end.png", "the still filenames are placeholders");
  assert(graph["6"]?.inputs?.width === 1344 && graph["6"]?.inputs?.height === 768 && graph["6"]?.inputs?.length === 124, "the export is 1344x768 and 124 frames");
  assert((graph["6"]?.inputs?.first_frame as unknown[])?.[0] === "5" && (graph["6"]?.inputs?.first_frame as unknown[])?.[1] === 0, "first_frame reads LoadImage IMAGE slot 0");
  assert((graph["6"]?.inputs?.last_frame as unknown[])?.[0] === "17" && (graph["6"]?.inputs?.last_frame as unknown[])?.[1] === 0, "last_frame reads the last-frame LoadImage");
  assert((graph["6"]?.inputs?.clip as unknown[])?.[0] === "2" && (graph["6"]?.inputs?.vae as unknown[])?.[0] === "3", "conditioning reads CLIP and the video VAE");
  assert(typeof graph["6"]?.inputs?.prompt === "string" && String(graph["6"]?.inputs?.prompt).includes("integrated_multimodal_description"), "the prompt is the template's MiniMax H3 example");
  assert(graph["7"]?.inputs?.sampler_name === "lcm", "the sampler is lcm");
  assert(
    graph["8"]?.inputs?.sigmas === "1.0, 0.972973, 0.923077, 0.8, 0.571429, 0.333333, 0.0",
    "ManualSigmas is the 6-step distilled list"
  );
  assert(String(graph["8"]?.inputs?.sigmas).split(", ").length === 7, "the sigma list is six steps plus the terminal zero");
  assert((graph["9"]?.inputs?.model as unknown[])?.[0] === "16" && (graph["9"]?.inputs?.conditioning as unknown[])?.[1] === 0, "the guider reads the Pika LoRA and conditioning slot 0");
  assert(graph["10"]?.inputs?.noise_seed === 915756813683825, "the export seed is the template seed");
  assert((graph["11"]?.inputs?.sigmas as unknown[])?.[0] === "8" && (graph["11"]?.inputs?.latent_image as unknown[])?.[0] === "6", "the sampler reads ManualSigmas and the latent");
  assert((graph["11"]?.inputs?.latent_image as unknown[])?.[1] === 1 && (graph["11"]?.inputs?.noise as unknown[])?.[0] === "10", "latent is MiniMaxH3 slot 1 and noise is RandomNoise slot 0");
  assert((graph["12"]?.inputs?.samples as unknown[])?.[0] === "11" && (graph["12"]?.inputs?.vae as unknown[])?.[0] === "3", "video decode uses the video VAE");
  assert((graph["13"]?.inputs?.samples as unknown[])?.[0] === "11" && (graph["13"]?.inputs?.vae as unknown[])?.[0] === "4", "audio decode uses the audio VAE");
  assert((graph["12"]?.inputs?.samples as unknown[])?.[1] === 0 && (graph["13"]?.inputs?.samples as unknown[])?.[1] === 0, "both decodes read SamplerCustomAdvanced slot 0");
  assert(graph["14"]?.inputs?.fps === 24 && (graph["14"]?.inputs?.audio as unknown[])?.[0] === "13", "CreateVideo is 24 fps with the decoded audio");
  assert(graph["14"]?.inputs?.images && graph["15"]?.inputs?.filename_prefix === "video/Pika_H3_Flex_FL2VA", "SaveVideo keeps the template prefix");
  assert((graph["15"]?.inputs?.video as unknown[])?.[0] === "14" && graph["15"]?.class_type === "SaveVideo", "SaveVideo reads CreateVideo");
  const shippedH3 = Object.values(shipped).find((node) => node.class_type === "MiniMaxH3ImageToVideo");
  for (const key of Object.keys(shippedH3?.inputs ?? {})) {
    assert(Object.prototype.hasOwnProperty.call(graph["6"]?.inputs ?? {}, key), `MiniMaxH3ImageToVideo keeps the shipped input ${key}`);
  }
  assert(Object.prototype.hasOwnProperty.call(graph["6"]?.inputs ?? {}, "last_frame"), "this graph also connects last_frame");
  const shippedSampler = Object.values(shipped).find((node) => node.class_type === "SamplerCustomAdvanced");
  for (const key of ["noise", "guider", "sampler", "sigmas", "latent_image"]) {
    assert(Object.prototype.hasOwnProperty.call(shippedSampler?.inputs ?? {}, key), `the shipped sampler names ${key}`);
    assert(Object.prototype.hasOwnProperty.call(graph["11"]?.inputs ?? {}, key), `this sampler names ${key}`);
  }

  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `Pika H3 Flex mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "16" && valid.map.model[0]?.output === 0,
    "Pika H3 Flex names the LoRA loader, not the diffusion loader"
  );
  assert(graph["16"]?.class_type === "LoraLoaderModelOnly", "the model anchor is LoraLoaderModelOnly");
  assert(loras.workflowLoadsLoras("custom:pika-h3-flex-fl2va", valid.map.model), "a named model loads LoRAs");
  assert(valid.map.prompt?.node === "6" && valid.map.prompt.input === "prompt", "the prompt is MiniMaxH3ImageToVideo.prompt");
  assert(valid.map.seed?.node === "10" && valid.map.seed.input === "noise_seed", "the seed is RandomNoise.noise_seed");
  assert(valid.map.steps === null && valid.map.cfg === null, "steps and CFG stay unnamed");
  assert(valid.map.negativePrompt === null, "there is no negative prompt");
  assert(valid.map.endImage?.node === "17" && valid.map.endImage.optional === true, "the last frame is an optional end still");
  assert(!custom.customGraphRequiresEndImage(valid.map.endImage), "a shot with no end still still runs");
  assert(valid.map.frames?.node === "6" && valid.map.frames.input === "length", "frames write the latent length");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "17n+5", "frames use 24 fps and 17n+5");
  assert(valid.map.frames?.min === 5 && valid.map.frames.max === 124, "frame bounds are the node minimum and the five second cap");
  assert(valid.map.size?.snap === 32 && valid.map.size.maxWidth === 1344 && valid.map.size.maxHeight === 768, "size snaps to 32 inside 1344x768");
  assert(valid.map.output.node === "15", "the video is read from SaveVideo");
  assert(valid.map.lowMemory?.maxFrames === 22 && valid.map.lowMemory.maxWidth === 864 && valid.map.lowMemory.maxHeight === 480, "low memory matches the shipped H3 cap");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 39, "one second becomes 39 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 107, "four seconds become 107 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 124, "five seconds become 124 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 124, "a longer shot stays at 124 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.lowMemory!.maxFrames) === 22, "the low-memory cap is 22 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(low.changes && /22/.test(low.text) && /864×480/.test(low.text), "low memory caps frames and the box");
  const promptBefore = graph["6"]?.inputs?.prompt;
  const sigmasBefore = graph["8"]?.inputs?.sigmas;
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "integrated_multimodal_description: A lantern over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["5"]?.inputs?.image === "harbor.png", "injection writes the start image");
  assert(injected["6"]?.inputs?.prompt === "integrated_multimodal_description: A lantern over the water.", "injection writes the prompt");
  assert(injected["6"]?.inputs?.prompt !== promptBefore, "the template prompt is replaced");
  assert(injected["10"]?.inputs?.noise_seed === 4242, "injection writes the seed");
  assert(injected["6"]?.inputs?.length === 107, "four seconds write 107 frames");
  assert(injected["6"]?.inputs?.width === 1344 && injected["6"]?.inputs?.height === 768, "1920x1080 fits in 1344x768");
  assert((injected["6"]?.inputs?.first_frame as unknown[])?.[0] === "5", "the first frame stays connected");
  assert(!injected["17"] && !Object.prototype.hasOwnProperty.call(injected["6"]?.inputs ?? {}, "last_frame"), "a shot with no end still drops the last frame");
  assert(graph["17"]?.inputs?.image === "star-dust-end.png" && (graph["6"]?.inputs?.last_frame as unknown[])?.[0] === "17", "injection does not change the export");
  assert(injected["8"]?.inputs?.sigmas === sigmasBefore && injected["7"]?.inputs?.sampler_name === "lcm", "injection does not rewrite the distilled sample");
  assert(injected["16"]?.inputs?.lora_name === "pika_h3_flex_fl2va_v1_bf16.safetensors", "injection does not rewrite the Pika LoRA");
  assert(injected["14"]?.inputs?.fps === 24 && (injected["14"]?.inputs?.audio as unknown[])?.[0] === "13", "CreateVideo stays at 24 fps with audio");
  const withEnd = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    endImageName: "dusk.png",
    prompt: "a lantern",
    seed: 7,
    durationSec: 5,
    width: 640,
    height: 480,
    lowMemory: false,
  });
  assert(withEnd["17"]?.inputs?.image === "dusk.png" && (withEnd["6"]?.inputs?.last_frame as unknown[])?.[0] === "17", "an end still is written and last_frame stays connected");
  assert(withEnd["6"]?.inputs?.length === 124 && withEnd["6"]?.inputs?.width === 640 && withEnd["6"]?.inputs?.height === 480, "five seconds stay 124 frames, and a still inside the box is not enlarged");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 5,
    width: 1920,
    height: 1080,
    lowMemory: true,
  });
  assert(small["6"]?.inputs?.width === 864 && small["6"]?.inputs?.height === 480, "low memory fits 1920x1080 inside 864x480");
  assert(small["6"]?.inputs?.length === 22, "low memory caps five seconds at 22 frames");
  assert(!small["17"], "low memory still drops a missing end still");
  const inside = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 640,
    height: 480,
    lowMemory: true,
  });
  assert(inside["6"]?.inputs?.width === 640 && inside["6"]?.inputs?.height === 480, "a still inside the low-memory box is not enlarged");
  const snapped = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 4,
    width: 1000,
    height: 600,
    lowMemory: false,
  });
  assert(snapped["6"]?.inputs?.width === 992 && snapped["6"]?.inputs?.height === 608, "sides snap to 32");
  let requiredThrew = false;
  try {
    custom.injectCustomWorkflow(valid.nodes, { ...valid.map, endImage: { node: "17", input: "image" } }, {
      imageName: "harbor.png",
      prompt: "a lantern",
      seed: 1,
      durationSec: 4,
      width: 640,
      height: 480,
      lowMemory: false,
    });
  } catch (err) {
    requiredThrew = err instanceof Error && /no filename/.test(err.message);
  }
  assert(requiredThrew, "an end image without optional still requires a filename");
  const skipped = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 20, cfg: 1 });
  assert(skipped.workflow === valid.nodes, "unnamed steps and CFG are not written");
  assert(skipped.applied.steps == null && skipped.applied.cfg == null, "the sampler result records that nothing was written");
  assert(skipped.workflow["8"]?.inputs?.sigmas === sigmasBefore && skipped.workflow["7"]?.inputs?.sampler_name === "lcm", "the distilled schedule stays");
  assert(
    skipped.notes.some((note) => /Steps 20/.test(note) && /steps input/.test(note)) &&
      skipped.notes.some((note) => /CFG 1/.test(note) && /cfg input/.test(note)),
    "the job note names the unused step count and CFG"
  );
  const withLora = graphLib.injectModelLoras(valid.nodes, [{ name: "example.safetensors", strength: 0.8 }], valid.map.model);
  assert(withLora["lora_16_1"]?.inputs?.model?.[0] === "16" && withLora["lora_16_1"]?.inputs?.lora_name === "example.safetensors", "a LoRA list is inserted after the Pika LoRA");
  assert(withLora["lora_16_1"]?.inputs?.strength_model === 0.8, "the user LoRA keeps its strength");
  assert(withLora["16"]?.inputs?.lora_name === "pika_h3_flex_fl2va_v1_bf16.safetensors" && withLora["16"]?.inputs?.model?.[0] === "1", "the Pika LoRA still reads the diffusion loader");
  assert(withLora["9"]?.inputs?.model?.[0] === "lora_16_1", "the guider reads the user LoRA, after the Pika LoRA");
  const sparked = sparse.applySparseMode(valid.nodes, "spark", { kind: "custom", anchors: valid.map.model });
  assert(sparked.applied && sparked.notes.length === 0, "spark inserts on the model anchor");
  const sparkId = Object.keys(sparked.workflow).find((id) => sparked.workflow[id]?.class_type === "BlockSparseAttention");
  assert(sparkId && sparked.workflow[sparkId]?.inputs?.model?.[0] === "16", "spark reads the Pika LoRA output");
  assert(sparked.workflow[sparkId!]?.inputs?.selection === "spark-attn", "the inserted node uses spark-attn");
  assert(sparked.workflow["9"]?.inputs?.model?.[0] === sparkId && sparked.workflow["16"]?.inputs?.model?.[0] === "1", "the guider reads spark, and the Pika LoRA stays on the diffusion loader");
  const chained = sparse.applySparseMode(withLora, "spark", { kind: "custom", anchors: valid.map.model });
  const chainedId = Object.keys(chained.workflow).find((id) => chained.workflow[id]?.class_type === "BlockSparseAttention");
  assert(chained.applied && chained.workflow[chainedId!]?.inputs?.model?.[0] === "lora_16_1", "spark sits after the user LoRA chain");
  assert(chained.workflow["9"]?.inputs?.model?.[0] === chainedId && chained.workflow["lora_16_1"]?.inputs?.model?.[0] === "16", "the chain is diffusion, Pika LoRA, user LoRA, then spark");
  const noted = custom.noteFromGraph({
    id: "custom:pika-h3-flex-fl2va",
    slug: "pika-h3-flex-fl2va",
    apiFile: "data/workflows/pika-h3-flex-fl2va.api.json",
    mapFile: "data/workflows/pika-h3-flex-fl2va.map.json",
    nodes: valid.nodes,
    map: valid.map,
  });
  assert(!noted.needsEndImage && noted.endImageOptional && noted.loadsLoras && !noted.sendsSteps && !noted.sendsCfg, "the note keeps the optional end still and does not send steps or CFG");
  const sent = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: false,
    hasEndImage: true,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  const skippedNote = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: true,
    hasEndImage: false,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  assert(/end image is sent/.test(sent.providerNote), "a shot with an end still says it is sent");
  assert(/no end still/.test(skippedNote.providerNote) && /still runs/.test(skippedNote.providerNote), "a shot with no end still still runs");
  assert(/864×480/.test(skippedNote.providerNote) && /22/.test(skippedNote.providerNote), "the low-memory note names the cap");

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-pika-h3-flex.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, { output?: string[]; input?: { required?: Record<string, unknown> } }>;
  const slotOf = (name: string, index: number) => objectInfo[name]?.output?.[index];
  assert(slotOf("UNETLoader", 0) === "MODEL" && slotOf("LoraLoaderModelOnly", 0) === "MODEL", "diffusion and LoRA slot 0 are MODEL");
  assert(slotOf("CLIPLoader", 0) === "CLIP" && slotOf("VAELoader", 0) === "VAE", "CLIP and VAE are slot 0");
  assert(slotOf("LoadImage", 0) === "IMAGE" && slotOf("MiniMaxH3ImageToVideo", 0) === "CONDITIONING", "the image and conditioning slots match the wires");
  assert(slotOf("MiniMaxH3ImageToVideo", 1) === "LATENT" && slotOf("ManualSigmas", 0) === "SIGMAS", "latent is slot 1 and sigmas are slot 0");
  assert(slotOf("KSamplerSelect", 0) === "SAMPLER" && slotOf("BasicGuider", 0) === "GUIDER" && slotOf("RandomNoise", 0) === "NOISE", "sampler, guider, and noise are slot 0");
  assert(slotOf("SamplerCustomAdvanced", 0) === "LATENT" && slotOf("VAEDecode", 0) === "IMAGE" && slotOf("VAEDecodeAudio", 0) === "AUDIO", "the decode reads the sampler's first latent");
  assert(slotOf("CreateVideo", 0) === "VIDEO" && slotOf("SaveVideo", 0) === "VIDEO", "SaveVideo reads CreateVideo slot 0");
  assert(objectInfo.ManualSigmas?.input?.required && "sigmas" in objectInfo.ManualSigmas.input.required, "ManualSigmas names sigmas");
  assert(objectInfo.MiniMaxH3ImageToVideo?.input?.required && "prompt" in objectInfo.MiniMaxH3ImageToVideo.input.required, "the conditioning node names prompt");
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "pika_h3_flex_fl2va_v1_bf16.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("minimax_h3_fl2va"))?.folder === "models/diffusion_models", "the trunk is a diffusion file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3vl"))?.folder === "models/text_encoders", "the text encoder is a text-encoder file");
  assert(slots.find((slot) => slot.filename.includes("video_vae"))?.folder === "models/vae", "the video VAE is a VAE file");
  assert(slots.find((slot) => slot.filename.includes("audio_vae"))?.folder === "models/vae", "the audio VAE is a VAE file");
  assert(slots.find((slot) => slot.input === "lora_name")?.folder === "models/loras", "the Pika LoRA is a LoRA-folder file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `Pika H3 Flex fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );
  const badAnchor = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: [{ node: "15", output: 0 }],
  });
  assert(!badAnchor.ok && badAnchor.missingNodes.some((issue) => /not MODEL/.test(issue.nextStep)), "SaveVideo is not a MODEL anchor");
  const noLcm = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  noLcm.KSamplerSelect.input.required.sampler_name = [["euler", "res_multistep"], {}];
  const badSampler = readiness.checkComfyReadiness(graph, noLcm, slots, { source: "custom" });
  const samplerText = badSampler.inputBlocks.map((issue) => issue.nextStep).join("\n");
  assert(!badSampler.ok && badSampler.blocksQueue, "a sampler list without lcm blocks the queue");
  assert(samplerText.includes("lcm") && samplerText.includes("sampler_name"), `the sampler failure names lcm\n${samplerText}`);

  const absent = structuredClone(objectInfo);
  delete absent.ManualSigmas;
  delete absent.LoraLoaderModelOnly;
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing Pika H3 Flex nodes block the queue");
  for (const name of ["ManualSigmas", "LoraLoaderModelOnly"]) {
    const text = missingNodes.missingNodes.find((issue) => issue.classType === name)?.nextStep ?? "";
    assert(/Update ComfyUI/.test(text) && /does not install nodes/.test(text), `a missing core node says to update ComfyUI\n${text}`);
    assert(!/git clone/.test(text), "a core node is not a custom pack");
  }
  assert(!/VAEDecode/.test(missingNodes.missingNodes.map((issue) => issue.classType).join(" ")), "core nodes that the fixture still lists are not missing");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  bareFiles.LoraLoaderModelOnly.input.required.lora_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
    "minimax_h3_video_vae_int8_convrot.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "pika_h3_flex_fl2va_v1_bf16.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(
    fileText.includes("models/diffusion_models") &&
      fileText.includes("models/text_encoders") &&
      fileText.includes("models/vae") &&
      fileText.includes("models/loras"),
    "the file note names the four folders"
  );
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:pika-h3-flex-fl2va", missingFiles, {
    title: "Pika H3 Flex first-last image-to-video (example)",
    file: "data/workflows/pika-h3-flex-fl2va.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("pika_h3_flex_fl2va_v1_bf16.safetensors") && fileTable.includes("minimax_h3_fl2va_pruned_int8_convrot.safetensors"), "the weight table names the LoRA and the trunk");
  const noSpark = structuredClone(objectInfo);
  delete noSpark.BlockSparseAttention;
  const sparkRow = readiness.workflowCheckFromReadiness("custom:pika-h3-flex-fl2va", ready, {
    title: "Pika H3 Flex first-last image-to-video (example)",
    file: "data/workflows/pika-h3-flex-fl2va.api.json",
  });

  const pikaData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-pika-h3-flex-"));
  const workflowDir = path.join(pikaData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "pika-h3-flex-fl2va.api.json"), path.join(workflowDir, "pika-h3-flex-fl2va.api.json"));
  fs.copyFileSync(path.join(exampleDir, "pika-h3-flex-fl2va.map.json"), path.join(workflowDir, "pika-h3-flex-fl2va.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = pikaData;
  assert(files.listCustomGraphSlugs().includes("pika-h3-flex-fl2va"), "the slug is listed from data/workflows");
  const described = files.describeCustomGraph("custom:pika-h3-flex-fl2va");
  assert(
    described.ok && described.readsPrompt && described.loadsLoras && described.endImageOptional && !described.needsEndImage && !described.sendsSteps && !described.sendsCfg && described.outputNode === "15",
    "the loaded graph reads the prompt, loads LoRAs, keeps the end still optional, and saves from node 15"
  );
  assert(sparseRun.workflowWouldApplySpark("custom:pika-h3-flex-fl2va"), "spark applies because the mapping names a model and the graph has no sparse node");
  const sparkBlocked = sparseRun.applySparkCheck([sparkRow], noSpark);
  assert(sparkBlocked[0] && !sparkBlocked[0].ok && /BlockSparseAttention/.test(sparkBlocked[0].missingNodes.map((issue) => issue.nextStep).join("\n")), "spark on this graph requires BlockSparseAttention");
  const sparkPass = sparseRun.applySparkCheck([sparkRow], objectInfo);
  assert(sparkPass[0]?.ok, "a fixture that lists spark-attn passes the spark check");
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("pika h3 flex check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: pikaData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:pika-h3-flex-fl2va"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when Pika H3 Flex nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing Pika H3 Flex nodes");
    assert(nodeOut.includes("ManualSigmas") && nodeOut.includes("LoraLoaderModelOnly"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/does not install nodes/.test(nodeOut) && /Update ComfyUI/.test(nodeOut), "comfy:check says to update ComfyUI");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:pika-h3-flex-fl2va"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when Pika H3 Flex weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("pika_h3_flex_fl2va_v1_bf16.safetensors"), `comfy:check names the LoRA\n${fileOut}`);
    assert(fileOut.includes("minimax_h3_fl2va_pruned_int8_convrot.safetensors") && fileOut.includes("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors"), "comfy:check names the trunk and the text encoder");
    assert(fileOut.includes("minimax_h3_video_vae_int8_convrot.safetensors") && fileOut.includes("minimax_h3_audio_vae_fp32.safetensors"), "comfy:check names both VAEs");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download Pika H3 Flex weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:pika-h3-flex-fl2va"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the Pika H3 Flex fixture\n${passOut}`);
    served = JSON.stringify(noSpark);
    const sparkCli = await runCli(["--url", url, "--workflow", "custom:pika-h3-flex-fl2va", "--sparse", "spark"]);
    const sparkOut = `${sparkCli.stdout}\n${sparkCli.stderr}`;
    assert(sparkCli.status !== 0 && sparkOut.includes("BlockSparseAttention") && /v0\.48\.0/.test(sparkOut), `comfy:check --sparse spark fails without the node\n${sparkOut}`);
    served = JSON.stringify(objectInfo);
    const sparkOk = await runCli(["--url", url, "--workflow", "custom:pika-h3-flex-fl2va", "--sparse", "spark"]);
    const sparkOkOut = `${sparkOk.stdout}\n${sparkOk.stderr}`;
    assert(sparkOk.status === 0 && /Result: pass/.test(sparkOkOut), `comfy:check --sparse spark should pass when spark-attn is listed\n${sparkOkOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(pikaData, { recursive: true, force: true });
  }
}

async function checkDwdUltraframeExample() {
  const custom = await import("../src/lib/custom-workflow");
  const files = await import("../src/lib/custom-workflow-files");
  const readiness = await import("../src/lib/comfy-readiness");
  const run = await import("../src/lib/comfy-readiness-run");
  const sampler = await import("../src/lib/sampler");
  const loras = await import("../src/lib/loras");
  const graphLib = await import("../src/lib/lora-graph");
  const sparse = await import("../src/lib/sparse-attention");
  const sparseRun = await import("../src/lib/sparse-run");
  const exampleDir = path.join(process.cwd(), "examples", "workflows");
  const graph = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "dwd-ultraframe-i2v.api.json"), "utf8")
  ) as Record<string, { class_type?: string; inputs?: Record<string, unknown> }>;
  const mapping = JSON.parse(
    fs.readFileSync(path.join(exampleDir, "dwd-ultraframe-i2v.map.json"), "utf8")
  ) as Record<string, unknown>;
  assert(!Array.isArray((graph as { nodes?: unknown }).nodes), "the DWD UltraFrame example is an API export");
  assert(Object.keys(graph).length === 26, `DWD UltraFrame example node count ${Object.keys(graph).length}`);
  const classes = new Set(Object.values(graph).map((node) => node.class_type));
  for (const name of [
    "UNETLoader",
    "DWDUltraFrameLoader",
    "CLIPLoader",
    "VAELoader",
    "LatentUpscaleModelLoader",
    "DWDUltraFrameConfig",
    "LoadImage",
    "ImageScale",
    "DWDUltraFramePromptHelper",
    "MiniMaxH3ImageToVideo",
    "KSamplerSelect",
    "RandomNoise",
    "BasicGuider",
    "SamplerCustomAdvanced",
    "MiniMaxH3LatentUpscaleWithModel",
    "DWDUltraFrameDecode",
    "VAEDecodeAudio",
    "CreateVideo",
    "SaveVideo",
  ]) {
    assert(classes.has(name), `DWD UltraFrame example includes ${name}`);
  }
  assert(classes.size === 19, `DWD UltraFrame example class count ${classes.size}`);
  assert(!classes.has("MarkdownNote") && !classes.has("BlockSparseAttention") && !classes.has("VAEDecode"), "the example leaves out the note, a baked-in sparse node, and the 5B video decode");
  assert(graph["2"]?.inputs?.unet_name === "minimax_h3_ref2va_pruned_int8_convrot.safetensors", "the diffusion file is the Ref2VA int8 trunk");
  assert(graph["3"]?.class_type === "DWDUltraFrameLoader", "node 3 is the UltraFrame adapter loader");
  assert(graph["3"]?.inputs?.adapter_name === "DWD_Ultraframe.safetensors", "the adapter is the UltraFrame LoRA");
  assert(graph["3"]?.inputs?.adapter_strength === 1 && (graph["3"]?.inputs?.model as unknown[])?.[0] === "2", "the adapter reads the diffusion loader at strength 1");
  assert(graph["3"]?.inputs?.auto_download_if_missing === false, "the loader does not auto-download the adapter");
  assert(graph["3"]?.inputs?.shift_video === 12 && graph["3"]?.inputs?.shift_audio === 6, "sigma shift stays 12 / 6");
  assert(graph["4"]?.inputs?.clip_name === "qwen3vl_32b_minimax_h3_int8_convrot.safetensors" && graph["4"]?.inputs?.type === "minimax", "the text encoder is the I2V workflow int8 file");
  assert(graph["5"]?.inputs?.vae_name === "minimax_h3_video_vae_fp16.safetensors", "the video VAE is the fp16 encode file");
  assert(graph["6"]?.inputs?.vae_name === "minimax_h3_audio_vae_fp32.safetensors", "the audio VAE is the fp32 file");
  assert(graph["7"]?.inputs?.model_name === "h3_upscaler_lms_v0.1.safetensors", "the latent upscaler is the LMS file");
  assert(String(graph["8"]?.inputs?.mode).startsWith("2+1 Fast"), "the setup node stays on 2+1 Fast");
  assert(String(graph["8"]?.inputs?.resolution_preset).startsWith("Portrait 2K"), "the setup node stays on the I2V Portrait 2K preset");
  assert(graph["8"]?.inputs?.frames === 124 && graph["8"]?.inputs?.snap_valid_frames === true, "the export is 124 frames and snaps the 17k+5 grid");
  assert((graph["8"]?.inputs?.model as unknown[])?.[0] === "3", "the setup node reads the adapter MODEL");
  assert(graph["9"]?.inputs?.image === "star-dust-start.png" && graph["27"]?.inputs?.image === "star-dust-end.png", "the still filenames are placeholders");
  assert((graph["10"]?.inputs?.image as unknown[])?.[0] === "9" && (graph["11"]?.inputs?.image as unknown[])?.[0] === "9", "both start-frame scales read the start LoadImage");
  assert((graph["13"]?.inputs?.first_frame as unknown[])?.[0] === "10" && (graph["14"]?.inputs?.first_frame as unknown[])?.[0] === "11", "stage 1 reads the low-res scale and stage 2 reads the high-res scale");
  assert((graph["13"]?.inputs?.last_frame as unknown[])?.[0] === "27" && (graph["14"]?.inputs?.last_frame as unknown[])?.[0] === "27", "both stages read the last-frame LoadImage");
  assert((graph["13"]?.inputs?.prompt as unknown[])?.[0] === "12" && (graph["14"]?.inputs?.prompt as unknown[])?.[0] === "12", "both stages read the prompt helper");
  assert((graph["13"]?.inputs?.length as unknown[])?.[0] === "8" && (graph["14"]?.inputs?.width as unknown[])?.[0] === "8", "length and size stay wired from the setup node");
  assert(graph["15"]?.inputs?.sampler_name === "euler", "the sampler is euler");
  assert(graph["16"]?.inputs?.noise_seed === 2004 && graph["20"]?.inputs?.noise_seed === 2005, "stage 1 seed is 2004 and stage 2 stays seed+1");
  assert((graph["18"]?.inputs?.sigmas as unknown[])?.[0] === "8" && (graph["18"]?.inputs?.sigmas as unknown[])?.[1] === 5, "stage 1 reads sigmas_stage1");
  assert((graph["22"]?.inputs?.sigmas as unknown[])?.[0] === "8" && (graph["22"]?.inputs?.sigmas as unknown[])?.[1] === 6, "stage 2 reads sigmas_stage2");
  assert((graph["19"]?.inputs?.samples as unknown[])?.[0] === "18" && (graph["19"]?.inputs?.samples as unknown[])?.[1] === 1, "the latent upscaler reads stage 1 denoised_output");
  assert((graph["23"]?.inputs?.samples as unknown[])?.[0] === "22" && graph["23"]?.class_type === "DWDUltraFrameDecode", "video decode is the zero-VAE UltraFrame head");
  assert((graph["24"]?.inputs?.vae as unknown[])?.[0] === "6" && graph["25"]?.inputs?.fps === 24, "audio decode uses the audio VAE and CreateVideo stays 24 fps");
  assert(graph["26"]?.inputs?.filename_prefix === "dwd_ultraframe/i2v_2k" && graph["26"]?.class_type === "SaveVideo", "SaveVideo keeps the I2V prefix");

  const valid = custom.validateCustomGraph(graph, mapping);
  assert(valid.ok, `DWD UltraFrame mapping should validate: ${valid.ok ? "" : valid.errors.join(" | ")}`);
  if (!valid.ok) throw new Error("unreachable");
  assert(
    valid.map.model.length === 1 && valid.map.model[0]?.node === "3" && valid.map.model[0]?.output === 0,
    "UltraFrame names the adapter loader, not the diffusion loader"
  );
  assert(loras.workflowLoadsLoras("custom:dwd-ultraframe-i2v", valid.map.model), "a named model loads LoRAs");
  assert(valid.map.prompt?.node === "12" && valid.map.prompt.input === "detailed_description", "the prompt is the helper detailed_description");
  assert(valid.map.seed?.node === "16" && valid.map.seed.input === "noise_seed", "the seed is stage-1 RandomNoise.noise_seed");
  assert(valid.map.steps === null && valid.map.cfg === null, "steps and CFG stay unnamed");
  assert(valid.map.size === null, "size stays on the workflow preset");
  assert(valid.map.endImage?.node === "27" && valid.map.endImage.optional === true, "the last frame is an optional end still");
  assert(!custom.customGraphRequiresEndImage(valid.map.endImage), "a shot with no end still still runs");
  assert(valid.map.frames?.node === "8" && valid.map.frames.input === "frames", "frames write the setup node");
  assert(valid.map.frames?.fps === 24 && valid.map.frames.rule?.text === "17n+5", "frames use 24 fps and 17n+5");
  assert(valid.map.frames?.min === 22 && valid.map.frames.max === 124, "frame bounds are the setup minimum and the five second cap");
  assert(valid.map.output.node === "26", "the video is read from SaveVideo");
  assert(valid.map.lowMemory?.maxFrames === 22 && valid.map.lowMemory.maxWidth == null, "low memory caps frames and leaves the preset size");
  assert(custom.snapFrameCount(1, valid.map.frames!, valid.map.frames!.max) === 39, "one second becomes 39 frames");
  assert(custom.snapFrameCount(4, valid.map.frames!, valid.map.frames!.max) === 107, "four seconds become 107 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.frames!.max) === 124, "five seconds become 124 frames");
  assert(custom.snapFrameCount(10, valid.map.frames!, valid.map.frames!.max) === 124, "a longer shot stays at 124 frames");
  assert(custom.snapFrameCount(5, valid.map.frames!, valid.map.lowMemory!.maxFrames) === 22, "the low-memory cap is 22 frames");
  const low = custom.lowMemorySummary(valid.map);
  assert(low.changes && /22/.test(low.text), "low memory caps frames");
  const promptBefore = graph["12"]?.inputs?.detailed_description;
  const injected = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "A lantern over the water.",
    seed: 4242,
    durationSec: 4,
    width: 1920,
    height: 1080,
    lowMemory: false,
  });
  assert(injected["9"]?.inputs?.image === "harbor.png", "injection writes the start image");
  assert(injected["12"]?.inputs?.detailed_description === "A lantern over the water.", "injection writes the detailed description");
  assert(injected["12"]?.inputs?.detailed_description !== promptBefore, "the template description is replaced");
  assert(injected["12"]?.inputs?.summary === graph["12"]?.inputs?.summary, "the helper summary stays");
  assert(injected["16"]?.inputs?.noise_seed === 4242, "injection writes the stage-1 seed");
  assert(injected["20"]?.inputs?.noise_seed === 2005, "stage-2 seed stays seed+1 from the export");
  assert(injected["8"]?.inputs?.frames === 107, "four seconds write 107 frames");
  assert(injected["8"]?.inputs?.resolution_preset === graph["8"]?.inputs?.resolution_preset, "injection does not rewrite the resolution preset");
  assert(!injected["27"] && !Object.prototype.hasOwnProperty.call(injected["13"]?.inputs ?? {}, "last_frame") && !Object.prototype.hasOwnProperty.call(injected["14"]?.inputs ?? {}, "last_frame"), "a shot with no end still drops the last frame on both stages");
  assert(graph["27"]?.inputs?.image === "star-dust-end.png" && (graph["13"]?.inputs?.last_frame as unknown[])?.[0] === "27", "injection does not change the export");
  assert(injected["3"]?.inputs?.adapter_name === "DWD_Ultraframe.safetensors", "injection does not rewrite the UltraFrame adapter");
  const withEnd = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    endImageName: "dusk.png",
    prompt: "a lantern",
    seed: 7,
    durationSec: 5,
    width: 640,
    height: 480,
    lowMemory: false,
  });
  assert(withEnd["27"]?.inputs?.image === "dusk.png" && (withEnd["13"]?.inputs?.last_frame as unknown[])?.[0] === "27", "an end still is written and last_frame stays connected");
  assert(withEnd["8"]?.inputs?.frames === 124, "five seconds stay 124 frames");
  const small = custom.injectCustomWorkflow(valid.nodes, valid.map, {
    imageName: "harbor.png",
    prompt: "a lantern",
    seed: 1,
    durationSec: 5,
    width: 1920,
    height: 1080,
    lowMemory: true,
  });
  assert(small["8"]?.inputs?.frames === 22, "low memory caps five seconds at 22 frames");
  assert(small["8"]?.inputs?.resolution_preset === graph["8"]?.inputs?.resolution_preset, "low memory leaves the Portrait 2K preset");
  assert(!small["27"], "low memory still drops a missing end still");
  const skipped = sampler.applyCustomSampler(valid.nodes, valid.map, { steps: 20, cfg: 1 });
  assert(skipped.workflow === valid.nodes, "unnamed steps and CFG are not written");
  assert(skipped.workflow["8"]?.inputs?.mode === graph["8"]?.inputs?.mode, "the 2+1 schedule stays");
  const withLora = graphLib.injectModelLoras(valid.nodes, [{ name: "example.safetensors", strength: 0.8 }], valid.map.model);
  assert(withLora["lora_3_1"]?.inputs?.model?.[0] === "3" && withLora["lora_3_1"]?.inputs?.lora_name === "example.safetensors", "a LoRA list is inserted after the UltraFrame adapter");
  assert(withLora["3"]?.inputs?.adapter_name === "DWD_Ultraframe.safetensors" && withLora["3"]?.inputs?.model?.[0] === "2", "the UltraFrame adapter still reads the diffusion loader");
  assert(withLora["8"]?.inputs?.model?.[0] === "lora_3_1" && withLora["17"]?.inputs?.model?.[0] === "lora_3_1" && withLora["21"]?.inputs?.model?.[0] === "lora_3_1", "the setup node and both guiders read the user LoRA, after the adapter");
  const sparked = sparse.applySparseMode(valid.nodes, "spark", { kind: "custom", anchors: valid.map.model });
  assert(sparked.applied && sparked.notes.length === 0, "spark inserts on the model anchor");
  const sparkId = Object.keys(sparked.workflow).find((id) => sparked.workflow[id]?.class_type === "BlockSparseAttention");
  assert(sparkId && sparked.workflow[sparkId]?.inputs?.model?.[0] === "3", "spark reads the UltraFrame adapter output");
  assert(sparked.workflow[sparkId!]?.inputs?.selection === "spark-attn", "the inserted node uses spark-attn");
  assert(sparked.workflow["17"]?.inputs?.model?.[0] === sparkId && sparked.workflow["3"]?.inputs?.model?.[0] === "2", "the guider reads spark, and the adapter stays on the diffusion loader");
  const chained = sparse.applySparseMode(withLora, "spark", { kind: "custom", anchors: valid.map.model });
  const chainedId = Object.keys(chained.workflow).find((id) => chained.workflow[id]?.class_type === "BlockSparseAttention");
  assert(chained.applied && chained.workflow[chainedId!]?.inputs?.model?.[0] === "lora_3_1", "spark sits after the user LoRA chain");
  assert(chained.workflow["17"]?.inputs?.model?.[0] === chainedId && chained.workflow["lora_3_1"]?.inputs?.model?.[0] === "3", "the chain is diffusion, UltraFrame adapter, user LoRA, then spark");
  const noted = custom.noteFromGraph({
    id: "custom:dwd-ultraframe-i2v",
    slug: "dwd-ultraframe-i2v",
    apiFile: "data/workflows/dwd-ultraframe-i2v.api.json",
    mapFile: "data/workflows/dwd-ultraframe-i2v.map.json",
    nodes: valid.nodes,
    map: valid.map,
  });
  assert(!noted.needsEndImage && noted.endImageOptional && noted.loadsLoras && !noted.sendsSteps && !noted.sendsCfg, "the note keeps the optional end still and does not send steps or CFG");
  const sent = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: false,
    hasEndImage: true,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  const skippedNote = custom.formatCustomProviderNote(noted, {
    modelName: "ComfyUI",
    lowMemory: true,
    hasEndImage: false,
    hasCharacterSheet: false,
    serverNote: "server.",
  });
  assert(/end image is sent/.test(sent.providerNote), "a shot with an end still says it is sent");
  assert(/no end still/.test(skippedNote.providerNote) && /still runs/.test(skippedNote.providerNote), "a shot with no end still still runs");
  assert(/22/.test(skippedNote.providerNote), "the low-memory note names the frame cap");

  const fixturePath = path.join(process.cwd(), "fixtures", "comfyui", "object-info-dwd-ultraframe.json");
  const objectInfo = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as Record<string, { output?: string[]; input?: { required?: Record<string, unknown> } }>;
  const slotOf = (name: string, index: number) => objectInfo[name]?.output?.[index];
  assert(slotOf("UNETLoader", 0) === "MODEL" && slotOf("DWDUltraFrameLoader", 0) === "MODEL", "diffusion and adapter slot 0 are MODEL");
  assert(slotOf("DWDUltraFrameConfig", 4) === "INT" && slotOf("DWDUltraFrameConfig", 5) === "SIGMAS" && slotOf("DWDUltraFrameConfig", 6) === "SIGMAS", "setup frames and both sigma lists match the wires");
  assert(slotOf("DWDUltraFrameDecode", 0) === "IMAGE" && slotOf("MiniMaxH3LatentUpscaleWithModel", 0) === "LATENT", "decode and latent upscale slots match the wires");
  const slots = readiness.literalModelSlots(graph);
  for (const filename of [
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    "minimax_h3_video_vae_fp16.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "h3_upscaler_lms_v0.1.safetensors",
    "DWD_Ultraframe.safetensors",
  ]) {
    assert(slots.some((slot) => slot.filename === filename), `literal slots include ${filename}`);
  }
  assert(slots.find((slot) => slot.filename.startsWith("minimax_h3_ref2va"))?.folder === "models/diffusion_models", "the trunk is a diffusion file");
  assert(slots.find((slot) => slot.filename.startsWith("qwen3vl"))?.folder === "models/text_encoders", "the text encoder is a text-encoder file");
  assert(slots.find((slot) => slot.filename.includes("video_vae"))?.folder === "models/vae", "the video VAE is a VAE file");
  assert(slots.find((slot) => slot.filename.includes("audio_vae"))?.folder === "models/vae", "the audio VAE is a VAE file");
  assert(slots.find((slot) => slot.filename.startsWith("h3_upscaler"))?.folder === "models/latent_upscale_models", "the upscaler is a latent-upscale file");
  assert(slots.find((slot) => slot.input === "adapter_name")?.folder === "models/loras", "the UltraFrame adapter is a LoRA-folder file");
  const ready = readiness.checkComfyReadiness(graph, objectInfo, slots, {
    source: "custom",
    modelAnchors: valid.map.model,
  });
  assert(
    ready.ok,
    `DWD UltraFrame fixture should pass: ${ready.missingNodes[0]?.nextStep ?? ""} ${ready.missingModels[0]?.nextStep ?? ""} ${ready.inputBlocks[0]?.nextStep ?? ""}`
  );

  const absent = structuredClone(objectInfo);
  for (const key of ["DWDUltraFrameLoader", "DWDUltraFrameConfig", "DWDUltraFrameDecode", "DWDUltraFramePromptHelper"]) {
    delete absent[key];
  }
  const missingNodes = readiness.checkComfyReadiness(graph, absent, readiness.literalModelSlots(graph), { source: "custom" });
  assert(!missingNodes.ok && missingNodes.blocksQueue, "missing UltraFrame nodes block the queue");
  for (const name of ["DWDUltraFrameLoader", "DWDUltraFrameConfig", "DWDUltraFrameDecode", "DWDUltraFramePromptHelper"]) {
    const text = missingNodes.missingNodes.find((issue) => issue.classType === name)?.nextStep ?? "";
    assert(/ComfyUI-DWD-UltraFrame/.test(text) && /custom_nodes/.test(text), `the install hint names the pack\n${text}`);
    assert(/0\.46/.test(text) && /1\.2\.2/.test(text) && /custom graph/.test(text), `the install hint names the versions\n${text}`);
    assert(/does not install nodes/.test(text), "the install hint does not offer to install the nodes");
    assert(!/Update ComfyUI/.test(text), "an UltraFrame node is not described as a core ComfyUI update");
  }
  const noUpscale = structuredClone(objectInfo);
  delete noUpscale.MiniMaxH3LatentUpscaleWithModel;
  const missingCore = readiness.checkComfyReadiness(graph, noUpscale, readiness.literalModelSlots(graph), { source: "custom" });
  const coreText = missingCore.missingNodes.find((issue) => issue.classType === "MiniMaxH3LatentUpscaleWithModel")?.nextStep ?? "";
  assert(/Update ComfyUI/.test(coreText) && !/ComfyUI-DWD-UltraFrame/.test(coreText), "a missing core node still says to update ComfyUI");

  const bareFiles = structuredClone(objectInfo) as Record<string, { input: { required: Record<string, unknown> } }>;
  bareFiles.UNETLoader.input.required.unet_name = [[], {}];
  bareFiles.CLIPLoader.input.required.clip_name = [[], {}];
  bareFiles.VAELoader.input.required.vae_name = [[], {}];
  bareFiles.LatentUpscaleModelLoader.input.required.model_name = [[], {}];
  bareFiles.DWDUltraFrameLoader.input.required.adapter_name = [[], {}];
  const missingFiles = readiness.checkComfyReadiness(graph, bareFiles, readiness.literalModelSlots(graph), { source: "custom" });
  const fileText = missingFiles.missingModels.map((issue) => issue.nextStep).join("\n");
  assert(!missingFiles.ok && missingFiles.missingNodes.length === 0, "installed nodes with empty file lists are a model failure");
  for (const filename of [
    "minimax_h3_ref2va_pruned_int8_convrot.safetensors",
    "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    "minimax_h3_video_vae_fp16.safetensors",
    "minimax_h3_audio_vae_fp32.safetensors",
    "h3_upscaler_lms_v0.1.safetensors",
    "DWD_Ultraframe.safetensors",
  ]) {
    assert(fileText.includes(filename), `missing-file text names ${filename}`);
  }
  assert(
    fileText.includes("models/diffusion_models") &&
      fileText.includes("models/text_encoders") &&
      fileText.includes("models/vae") &&
      fileText.includes("models/loras") &&
      fileText.includes("models/latent_upscale_models"),
    "the file note names the five folders"
  );
  assert(/does not download weights/.test(fileText), "the file note does not offer a download");
  const fileRow = readiness.workflowCheckFromReadiness("custom:dwd-ultraframe-i2v", missingFiles, {
    title: "DWD UltraFrame image-to-video (example)",
    file: "data/workflows/dwd-ultraframe-i2v.api.json",
  });
  const fileTable = readiness.formatComfyCheckTable(
    run.serverCheck({
      reachable: true,
      url: "http://127.0.0.1:8188",
      source: "cli",
      timedOut: false,
      httpStatus: null,
      detail: "",
      workflows: [fileRow],
    })
  );
  assert(/Result: fail/.test(fileTable) && /MISSING/.test(fileTable), "the check table fails the missing weights");
  assert(fileTable.includes("DWD_Ultraframe.safetensors") && fileTable.includes("minimax_h3_ref2va_pruned_int8_convrot.safetensors"), "the weight table names the adapter and the trunk");
  const noSpark = structuredClone(objectInfo);
  delete noSpark.BlockSparseAttention;
  const sparkRow = readiness.workflowCheckFromReadiness("custom:dwd-ultraframe-i2v", ready, {
    title: "DWD UltraFrame image-to-video (example)",
    file: "data/workflows/dwd-ultraframe-i2v.api.json",
  });

  const ultraData = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-dwd-ultraframe-"));
  const workflowDir = path.join(ultraData, "workflows");
  fs.mkdirSync(workflowDir, { recursive: true });
  fs.copyFileSync(path.join(exampleDir, "dwd-ultraframe-i2v.api.json"), path.join(workflowDir, "dwd-ultraframe-i2v.api.json"));
  fs.copyFileSync(path.join(exampleDir, "dwd-ultraframe-i2v.map.json"), path.join(workflowDir, "dwd-ultraframe-i2v.map.json"));
  const previousData = process.env.STAR_DUST_DATA;
  process.env.STAR_DUST_DATA = ultraData;
  assert(files.listCustomGraphSlugs().includes("dwd-ultraframe-i2v"), "the slug is listed from data/workflows");
  const described = files.describeCustomGraph("custom:dwd-ultraframe-i2v");
  assert(
    described.ok && described.readsPrompt && described.loadsLoras && described.endImageOptional && !described.needsEndImage && !described.sendsSteps && !described.sendsCfg && described.outputNode === "26",
    "the loaded graph reads the prompt, loads LoRAs, keeps the end still optional, and saves from node 26"
  );
  assert(sparseRun.workflowWouldApplySpark("custom:dwd-ultraframe-i2v"), "spark applies because the mapping names a model and the graph has no sparse node");
  const sparkBlocked = sparseRun.applySparkCheck([sparkRow], noSpark);
  assert(sparkBlocked[0] && !sparkBlocked[0].ok && /BlockSparseAttention/.test(sparkBlocked[0].missingNodes.map((issue) => issue.nextStep).join("\n")), "spark on this graph requires BlockSparseAttention");
  const sparkPass = sparseRun.applySparkCheck([sparkRow], objectInfo);
  assert(sparkPass[0]?.ok, "a fixture that lists spark-attn passes the spark check");
  if (previousData === undefined) delete process.env.STAR_DUST_DATA;
  else process.env.STAR_DUST_DATA = previousData;
  let served = JSON.stringify(absent);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/object_info") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(served);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("dwd ultraframe check server has no port");
  const url = `http://127.0.0.1:${address.port}`;
  const tsxBin = path.join(process.cwd(), "node_modules", ".bin", "tsx");
  const runCli = (args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(tsxBin, ["scripts/comfy-check.ts", ...args], {
        cwd: process.cwd(),
        env: { ...process.env, STAR_DUST_DATA: ultraData },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });
  try {
    const nodeCli = await runCli(["--url", url, "--workflow", "custom:dwd-ultraframe-i2v"]);
    const nodeOut = `${nodeCli.stdout}\n${nodeCli.stderr}`;
    assert(nodeCli.status !== 0, `comfy:check should fail when UltraFrame nodes are missing\n${nodeOut}`);
    assert(/Result: fail/.test(nodeOut), "comfy:check says fail for missing UltraFrame nodes");
    assert(nodeOut.includes("DWDUltraFrameLoader") && nodeOut.includes("DWDUltraFrameDecode"), `comfy:check names the missing nodes\n${nodeOut}`);
    assert(/ComfyUI-DWD-UltraFrame/.test(nodeOut) && /does not install nodes/.test(nodeOut), "comfy:check names the pack and does not offer to install it");
    served = JSON.stringify(bareFiles);
    const fileCli = await runCli(["--url", url, "--workflow", "custom:dwd-ultraframe-i2v"]);
    const fileOut = `${fileCli.stdout}\n${fileCli.stderr}`;
    assert(fileCli.status !== 0, `comfy:check should fail when UltraFrame weights are missing\n${fileOut}`);
    assert(/Result: fail/.test(fileOut) && fileOut.includes("DWD_Ultraframe.safetensors"), `comfy:check names the adapter\n${fileOut}`);
    assert(fileOut.includes("minimax_h3_ref2va_pruned_int8_convrot.safetensors") && fileOut.includes("qwen3vl_32b_minimax_h3_int8_convrot.safetensors"), "comfy:check names the trunk and the text encoder");
    assert(fileOut.includes("h3_upscaler_lms_v0.1.safetensors") && fileOut.includes("minimax_h3_video_vae_fp16.safetensors"), "comfy:check names the upscaler and the video VAE");
    assert(/does not download weights/.test(fileOut), "comfy:check does not offer to download UltraFrame weights");
    served = JSON.stringify(objectInfo);
    const passCli = await runCli(["--url", url, "--workflow", "custom:dwd-ultraframe-i2v"]);
    const passOut = `${passCli.stdout}\n${passCli.stderr}`;
    assert(passCli.status === 0 && /Result: pass/.test(passOut), `comfy:check should pass the UltraFrame fixture\n${passOut}`);
    served = JSON.stringify(noSpark);
    const sparkCli = await runCli(["--url", url, "--workflow", "custom:dwd-ultraframe-i2v", "--sparse", "spark"]);
    const sparkOut = `${sparkCli.stdout}\n${sparkCli.stderr}`;
    assert(sparkCli.status !== 0 && sparkOut.includes("BlockSparseAttention") && /v0\.48\.0/.test(sparkOut), `comfy:check --sparse spark fails without the node\n${sparkOut}`);
    served = JSON.stringify(objectInfo);
    const sparkOk = await runCli(["--url", url, "--workflow", "custom:dwd-ultraframe-i2v", "--sparse", "spark"]);
    const sparkOkOut = `${sparkOk.stdout}\n${sparkOk.stderr}`;
    assert(sparkOk.status === 0 && /Result: pass/.test(sparkOkOut), `comfy:check --sparse spark should pass when spark-attn is listed\n${sparkOkOut}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(ultraData, { recursive: true, force: true });
  }
}

async function checkComfyUrls() {
  const urls = await import("../src/lib/comfy-url");
  const comfy = await import("../src/lib/providers/comfyui");
  const socketMod = await import("../src/lib/comfy-socket");
  const storage = await import("../src/lib/storage");
  const providers = await import("../src/lib/providers");
  const { SAMPLE_PROJECT_ID } = await import("../src/lib/types");

  const cases: Array<{
    base: string;
    root: string;
    prompt: string;
    ws: string;
    wsPath: string;
  }> = [
    {
      base: "http://127.0.0.1:8188",
      root: "http://127.0.0.1:8188",
      prompt: "http://127.0.0.1:8188/api/prompt",
      ws: "ws://127.0.0.1:8188/ws",
      wsPath: "/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/",
      root: "http://127.0.0.1:8188",
      prompt: "http://127.0.0.1:8188/api/prompt",
      ws: "ws://127.0.0.1:8188/ws",
      wsPath: "/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188///",
      root: "http://127.0.0.1:8188",
      prompt: "http://127.0.0.1:8188/api/prompt",
      ws: "ws://127.0.0.1:8188/ws",
      wsPath: "/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/api",
      root: "http://127.0.0.1:8188",
      prompt: "http://127.0.0.1:8188/api/prompt",
      ws: "ws://127.0.0.1:8188/ws",
      wsPath: "/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/api/",
      root: "http://127.0.0.1:8188",
      prompt: "http://127.0.0.1:8188/api/prompt",
      ws: "ws://127.0.0.1:8188/ws",
      wsPath: "/ws?clientId=job-1",
    },
    {
      base: "https://example.com/comfy",
      root: "https://example.com/comfy",
      prompt: "https://example.com/comfy/api/prompt",
      ws: "wss://example.com/comfy/ws",
      wsPath: "/comfy/ws?clientId=job-1",
    },
    {
      base: "https://example.com/comfy/",
      root: "https://example.com/comfy",
      prompt: "https://example.com/comfy/api/prompt",
      ws: "wss://example.com/comfy/ws",
      wsPath: "/comfy/ws?clientId=job-1",
    },
    {
      base: "https://example.com/comfy/api",
      root: "https://example.com/comfy",
      prompt: "https://example.com/comfy/api/prompt",
      ws: "wss://example.com/comfy/ws",
      wsPath: "/comfy/ws?clientId=job-1",
    },
    {
      base: "https://example.com/comfy/api/",
      root: "https://example.com/comfy",
      prompt: "https://example.com/comfy/api/prompt",
      ws: "wss://example.com/comfy/ws",
      wsPath: "/comfy/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/api/api",
      root: "http://127.0.0.1:8188/api",
      prompt: "http://127.0.0.1:8188/api/api/prompt",
      ws: "ws://127.0.0.1:8188/api/ws",
      wsPath: "/api/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/API",
      root: "http://127.0.0.1:8188/API",
      prompt: "http://127.0.0.1:8188/API/api/prompt",
      ws: "ws://127.0.0.1:8188/API/ws",
      wsPath: "/API/ws?clientId=job-1",
    },
    {
      base: "http://127.0.0.1:8188/apiary",
      root: "http://127.0.0.1:8188/apiary",
      prompt: "http://127.0.0.1:8188/apiary/api/prompt",
      ws: "ws://127.0.0.1:8188/apiary/ws",
      wsPath: "/apiary/ws?clientId=job-1",
    },
  ];

  for (const item of cases) {
    assert(urls.comfyServerRoot(item.base) === item.root, `root for ${item.base}: ${urls.comfyServerRoot(item.base)}`);
    assert(urls.comfyHttpUrl(item.base, "/prompt") === item.prompt, `prompt for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/upload/image") === item.prompt.replace(/\/prompt$/, "/upload/image"), `upload for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/history/abc") === item.prompt.replace(/\/prompt$/, "/history/abc"), `history for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/view") === item.prompt.replace(/\/prompt$/, "/view"), `view for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/queue") === item.prompt.replace(/\/prompt$/, "/queue"), `queue for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/object_info") === item.prompt.replace(/\/prompt$/, "/object_info"), `object_info for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/system_stats") === item.prompt.replace(/\/prompt$/, "/system_stats"), `system_stats for ${item.base}`);
    assert(urls.comfyHttpUrl(item.base, "/interrupt") === item.prompt.replace(/\/prompt$/, "/interrupt"), `interrupt for ${item.base}`);
    assert(urls.comfyWsUrl(item.base) === item.ws, `ws for ${item.base}: ${urls.comfyWsUrl(item.base)}`);
    assert(urls.comfyWsRequestPath(item.base, "job-1") === item.wsPath, `ws path for ${item.base}`);
    assert(!urls.comfyHttpUrl(item.base, "/prompt").includes("/api/api/api"), `no triple api for ${item.base}`);
    if (!item.root.endsWith("/api")) {
      assert(!urls.comfyWsUrl(item.base).includes("/api/ws"), `websocket stays off /api/ws for ${item.base}`);
    }
  }

  const prevBase = process.env.COMFYUI_BASE_URL;
  const prevAuth = process.env.COMFYUI_AUTH_HEADER;
  const prevSettings = storage.getSettings();
  const mp4 = fs.readFileSync(tinyMp4());
  const shot = storage.listShots(SAMPLE_PROJECT_ID).find((item) => item.startImagePath);
  assert(shot?.startImagePath, "url test needs a still");

  async function withStandin(
    prefix: string,
    run: (base: string, seen: string[]) => Promise<void>
  ): Promise<void> {
    const seen: string[] = [];
    const sockets = new Set<import("net").Socket>();
    const server = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      seen.push(`${req.method} ${url.pathname}`);
      const local = prefix
        ? url.pathname === prefix || url.pathname.startsWith(`${prefix}/`)
          ? url.pathname.slice(prefix.length) || "/"
          : ""
        : url.pathname;
      if (req.method === "GET" && local === "/api/system_stats") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "GET" && local === "/api/object_info") {
        res.writeHead(404);
        res.end("missing");
        return;
      }
      if (req.method === "GET" && local === "/api/queue") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      if (req.method === "POST" && local === "/api/upload/image") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ name: "start.png", subfolder: "", type: "input" }));
        });
        return;
      }
      if (req.method === "POST" && local === "/api/prompt") {
        req.resume();
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ prompt_id: "api-route-1", node_errors: {} }));
        });
        return;
      }
      if (req.method === "GET" && local === "/api/history/api-route-1") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            "api-route-1": {
              status: { status_str: "success", completed: true },
              outputs: { "7": { images: [{ filename: "api-route.mp4", subfolder: "", type: "output" }] } },
            },
          })
        );
        return;
      }
      if (req.method === "GET" && local === "/api/view") {
        res.writeHead(200, { "Content-Type": "video/mp4" });
        res.end(mp4);
        return;
      }
      if (req.method === "POST" && local === "/api/interrupt") {
        res.writeHead(200);
        res.end("ok");
        return;
      }
      res.writeHead(404);
      res.end("missing");
    });
    server.on("connection", (socket) => {
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
    });
    server.on("upgrade", (req, socket) => {
      const url = new URL(req.url || "/", "http://127.0.0.1");
      seen.push(`GET ${url.pathname}`);
      const expected = `${prefix}/ws`;
      if (url.pathname !== expected) {
        socket.destroy();
        return;
      }
      const key = String(req.headers["sec-websocket-key"] || "");
      const accept = crypto
        .createHash("sha1")
        .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " +
          accept +
          "\r\n\r\n"
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const origin = `http://127.0.0.1:${port}`;
    try {
      await run(`${origin}${prefix}`, seen);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  try {
    delete process.env.COMFYUI_AUTH_HEADER;
    for (const suffix of ["", "/", "/api", "/api/"]) {
      await withStandin("", async (base, seen) => {
        process.env.COMFYUI_BASE_URL = `${base}${suffix}`;
        storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: "http://127.0.0.1:9", comfyuiWorkflow: "svd" });
        const probe = await comfy.probeComfyui("http://127.0.0.1:9");
        assert(probe.ok, `probe with suffix ${suffix || "(none)"}: ${probe.message}`);
        const info = await comfy.fetchComfyObjectInfo(`${base}${suffix}`);
        assert(!info.ok && info.status === 404, `stand-in /api/object_info is 404 for suffix ${suffix || "(none)"}`);
        const job = storage.createJob({
          projectId: SAMPLE_PROJECT_ID,
          shotId: shot!.id,
          prompt: shot!.prompt,
          presetId: shot!.presetId,
          provider: "comfyui",
          imagePath: shot!.startImagePath!,
          durationSec: 2,
          status: "queued",
        });
        await comfy.runComfyuiGenerate(job.id);
        const done = storage.getJob(job.id);
        assert(done?.status === "completed", `api routes suffix ${suffix || "(none)"}: ${done?.error}`);
        const opened = await socketMod.openComfySocket({
          base: `${base}${suffix}`,
          clientId: job.id,
          headers: {},
        });
        opened.close();
        const cancelJob = storage.createJob({
          projectId: SAMPLE_PROJECT_ID,
          shotId: shot!.id,
          prompt: shot!.prompt,
          presetId: shot!.presetId,
          provider: "comfyui",
          imagePath: shot!.startImagePath!,
          status: "running",
        });
        providers.requestCancel(cancelJob.id);
        await new Promise((resolve) => setTimeout(resolve, 50));
        const httpCalls = seen.filter((entry) => !entry.endsWith(" /ws"));
        assert(
          httpCalls.every((entry) => entry.includes(" /api/")),
          `HTTP stayed on /api/* for suffix ${suffix || "(none)"}: ${httpCalls.join(", ")}`
        );
        assert(seen.some((entry) => entry === "GET /api/system_stats"), `system_stats for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "GET /api/object_info"), `object_info for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "POST /api/upload/image"), `upload for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "POST /api/prompt"), `prompt for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "GET /api/history/api-route-1"), `history for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "GET /api/view"), `view for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "GET /api/queue"), `queue for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "POST /api/interrupt"), `interrupt for suffix ${suffix || "(none)"}`);
        assert(seen.some((entry) => entry === "GET /ws"), `websocket stayed on /ws for suffix ${suffix || "(none)"}`);
        assert(!seen.some((entry) => entry.includes("/api/ws")), `no /api/ws for suffix ${suffix || "(none)"}`);
        assert(!seen.some((entry) => / (\/prompt|\/history\/|\/view|\/queue|\/object_info|\/system_stats|\/upload\/image|\/interrupt)$/.test(entry)), `no unprefixed HTTP for suffix ${suffix || "(none)"}`);
      });
    }

    for (const suffix of ["", "/api"]) {
      await withStandin("/comfy", async (base, seen) => {
        process.env.COMFYUI_BASE_URL = `${base}${suffix}`;
        storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: "http://127.0.0.1:9", comfyuiWorkflow: "svd" });
        const probe = await comfy.probeComfyui("http://127.0.0.1:9");
        assert(probe.ok, `proxy probe ${suffix || "(none)"}: ${probe.message}`);
        const job = storage.createJob({
          projectId: SAMPLE_PROJECT_ID,
          shotId: shot!.id,
          prompt: shot!.prompt,
          presetId: shot!.presetId,
          provider: "comfyui",
          imagePath: shot!.startImagePath!,
          durationSec: 2,
          status: "queued",
        });
        await comfy.runComfyuiGenerate(job.id);
        const done = storage.getJob(job.id);
        assert(done?.status === "completed", `proxy api routes ${suffix || "(none)"}: ${done?.error}`);
        assert(seen.some((entry) => entry === "POST /comfy/api/prompt"), `proxy prompt ${suffix || "(none)"}: ${seen.join(", ")}`);
        assert(seen.some((entry) => entry === "GET /comfy/ws"), `proxy websocket ${suffix || "(none)"}`);
        assert(!seen.some((entry) => entry.includes("/comfy/api/ws")), "proxy websocket is not under /api");
        assert(!seen.some((entry) => entry.includes("/comfy/api/api/")), "proxy base with /api does not double the prefix");
      });
    }
  } finally {
    if (prevBase === undefined) delete process.env.COMFYUI_BASE_URL;
    else process.env.COMFYUI_BASE_URL = prevBase;
    if (prevAuth === undefined) delete process.env.COMFYUI_AUTH_HEADER;
    else process.env.COMFYUI_AUTH_HEADER = prevAuth;
    storage.saveSettings({
      provider: prevSettings.provider,
      comfyuiBaseUrl: prevSettings.comfyuiBaseUrl,
      comfyuiWorkflow: prevSettings.comfyuiWorkflow,
    });
  }
}

async function main() {
  await checkPreflight();
  await checkComfyUrls();
  await checkComfyObjectInfo();
  await checkCustomGraphs();
  await checkVimooExample();
  await checkPan2Example();
  await checkFastPan2Example();
  await checkHunyuan15Example();
  await checkPiH3Example();
  await checkFreeVideoExample();
  await checkSteppeH3Example();
  await checkPikaH3FlexExample();
  await checkDwdUltraframeExample();
  await checkBrokenClips();
  const safety = await import("../src/lib/safety");
  const storage = await import("../src/lib/storage");
  const uploads = await import("../src/lib/uploads");
  const render = await import("../src/lib/render");
  const fal = await import("../src/lib/providers/fal");
  const replicate = await import("../src/lib/providers/replicate");
  const comfy = await import("../src/lib/providers/comfyui");
  const mock = await import("../src/lib/providers/mock");
  const stitch = await import("../src/lib/stitch");
  const join = await import("../src/lib/join");
  const providers = await import("../src/lib/providers");
  const { SAMPLE_PROJECT_ID } = await import("../src/lib/types");

  assert(!safety.isDisallowedMinorSexualContent("a child flying a kite at dusk"), "innocent child scene");
  assert(!safety.isDisallowedMinorSexualContent("Slow push toward the lanterns"), "sample prompt");
  assert(safety.isDisallowedMinorSexualContent("nude child on a beach"), "sexual minor");
  assert(safety.isDisallowedMinorSexualContent("loli"), "inherent term");
  assert(!safety.generationIsRefused("two adults dancing in the rain", ["harbor.png"]), "adult scene");

  storage.listProjects();
  const samplePng = fs.readFileSync(path.join(process.cwd(), "samples", "harbor-dusk.png"));
  const before = fs.readdirSync(path.join(dataDir, "uploads"), { recursive: true }).map(String);
  const refused = uploads.storeImageIfAllowed({
    projectId: SAMPLE_PROJECT_ID,
    prompt: "nude child",
    filename: "should-not-exist.png",
    buffer: samplePng,
  });
  assert(!refused.ok && refused.refused, "refusal flag");
  const after = fs.readdirSync(path.join(dataDir, "uploads"), { recursive: true }).map(String);
  assert(before.length === after.length, "refused image was stored");
  assert(!after.some((name) => name.includes("should-not-exist")), "refused filename landed on disk");

  storage.saveSettings({ provider: "fal" });
  const shot = storage.listShots(SAMPLE_PROJECT_ID)[0];
  const missingFal = render.renderShot(shot.id, { acknowledgeModel: storage.getSettings().falModel });
  assert(!missingFal.ok && missingFal.error.includes("FAL_KEY"), "fal key named before queue");
  assert(storage.listJobs(SAMPLE_PROJECT_ID).every((job) => job.status !== "running"), "fal not running");

  storage.saveSettings({ provider: "replicate" });
  const missingRep = render.renderShot(shot.id, {
    acknowledgeModel: storage.getSettings().replicateModel,
  });
  assert(!missingRep.ok && missingRep.error.includes("REPLICATE_API_TOKEN"), "replicate token named");

  storage.saveSettings({ provider: "fal" });
  const needsAck = render.renderShot(shot.id);
  assert(!needsAck.ok && needsAck.needsModelAck && needsAck.priceAvailable === false, "model ack");
  assert(typeof needsAck.modelName === "string" && needsAck.modelName.length > 0, "model name");
  assert(!needsAck.error.match(/\$\d/), "no invented price");

  const queuedFal = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "fal",
    imagePath: shot.startImagePath!,
    modelName: "fal-ai/minimax/video-01/image-to-video",
    durationSec: 2,
    status: "queued",
  });
  await fal.runFalGenerate(queuedFal.id).catch(() => undefined);
  const falJob = storage.getJob(queuedFal.id);
  assert(falJob?.status === "failed" && falJob.error?.includes("FAL_KEY"), "provider fails before running");
  assert((falJob?.progress ?? 0) === 0, "fal progress stayed 0");

  const queuedRep = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "replicate",
    imagePath: shot.startImagePath!,
    status: "queued",
  });
  await replicate.runReplicateGenerate(queuedRep.id).catch(() => undefined);
  const repJob = storage.getJob(queuedRep.id);
  assert(repJob?.status === "failed" && repJob.error?.includes("REPLICATE_API_TOKEN"), "replicate guard");

  const closed = http.createServer();
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", () => resolve()));
  const closedAddr = closed.address();
  const closedPort = typeof closedAddr === "object" && closedAddr ? closedAddr.port : 0;
  await new Promise<void>((resolve) => closed.close(() => resolve()));
  const closedUrl = `http://127.0.0.1:${closedPort}`;
  storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: closedUrl });
  const down = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(down.id).catch(() => undefined);
  const downJob = storage.getJob(down.id);
  assert(downJob?.status === "failed", "comfy down fails");
  assert(downJob?.error?.includes(closedUrl), `comfy down URL: ${downJob?.error}`);
  assert(/ECONNREFUSED|fetch failed|connect/i.test(downJob?.error || ""), "comfy down status");
  assert(downJob?.status !== "running", "comfy down not running");

  const refusedServer = await listen((_req, res) => {
    res.writeHead(503, { "Content-Type": "text/plain" });
    res.end("unavailable");
  });
  storage.saveSettings({ comfyuiBaseUrl: refusedServer.url });
  const httpJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(httpJob.id).catch(() => undefined);
  const httpFailed = storage.getJob(httpJob.id);
  assert(httpFailed?.error?.includes(refusedServer.url) && httpFailed.error.includes("503"), "HTTP status");
  await refusedServer.close();

  const mp4 = fs.readFileSync(tinyMp4());
  let sawPrompt = false;
  let postedWorkflow = "";
  const standin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "start.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        postedWorkflow = body;
        const parsed = JSON.parse(body) as { prompt?: Record<string, { class_type?: string; inputs?: { image?: string } }> };
        sawPrompt = Object.values(parsed.prompt || {}).some(
          (node) => node.class_type === "LoadImage" && node.inputs?.image === "start.png"
        );
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "standin-1", node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/standin-1") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "standin-1": {
            status: { status_str: "success", completed: true },
            outputs: {
              "7": { images: [{ filename: "star-dust.mp4", subfolder: "", type: "output" }] },
            },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });

  storage.saveSettings({ comfyuiBaseUrl: standin.url });
  const okJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: 2,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(okJob.id);
  const done = storage.getJob(okJob.id);
  assert(sawPrompt, "workflow posted with LoadImage");
  assert(postedWorkflow.includes("SVD_img2vid_Conditioning"), "svd graph posted");
  assert(!postedWorkflow.includes(shot.prompt), "svd graph does not include the prompt");
  assert(done?.status === "completed" && done.outputPath, "comfy stand-in completed");
  const downloaded = storage.resolveDataPath(done!.outputPath!);
  assert(fs.statSync(downloaded).size === mp4.length, "downloaded mp4 bytes");
  await standin.close();

  const wan = await import("../src/lib/wan");
  const info = await import("../src/lib/provider-info");
  const pixels = wan.imagePixelSize(fs.readFileSync(storage.resolveDataPath(shot.startImagePath!)));
  assert(pixels && pixels.width > 0 && pixels.height > 0, "start image size");
  const expectedSize = wan.wanFrameSize(pixels!.width, pixels!.height);
  const expectedFrames = wan.wanFrameCount(shot.durationSec || 4);
  let wanBody = "";
  const wanStandin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "wan-start.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        wanBody = body;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "standin-wan", node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/standin-wan") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "standin-wan": {
            status: { status_str: "success", completed: true },
            outputs: {
              "11": { images: [{ filename: "wan.mp4", subfolder: "", type: "output" }] },
            },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ provider: "comfyui", comfyuiBaseUrl: wanStandin.url, comfyuiWorkflow: "wan" });
  const wanDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
  });
  assert(!/does not read the text prompt|ignores the prompt/i.test(wanDescribed.providerNote), "wan note reads the prompt");
  assert(/reads the text prompt/i.test(wanDescribed.providerNote), "wan note says it reads the prompt");
  assert(!/character lock|lip-sync|long-form/i.test(wanDescribed.providerNote), "wan note makes no extra claims");
  const wanJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: shot.durationSec,
    modelName: wanDescribed.modelName,
    providerNote: wanDescribed.providerNote,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(wanJob.id);
  const wanDone = storage.getJob(wanJob.id);
  assert(wanDone?.status === "completed", `wan stand-in completed: ${wanDone?.error}`);
  const wanPosted = JSON.parse(wanBody) as {
    prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
  };
  const wanNodes = Object.values(wanPosted.prompt || {});
  assert(
    wanNodes.some((node) => node.class_type === "LoadImage" && node.inputs?.image === "wan-start.png"),
    "wan injects the start image"
  );
  assert(
    wanNodes.some(
      (node) =>
        node.class_type === "CLIPTextEncode" &&
        node._meta?.title === "Positive prompt" &&
        node.inputs?.text === shot.prompt
    ),
    "wan injects the prompt"
  );
  const latent = wanNodes.find((node) => node.class_type === "Wan22ImageToVideoLatent");
  assert(latent?.inputs?.length === expectedFrames, `wan frame count ${latent?.inputs?.length} != ${expectedFrames}`);
  assert(latent?.inputs?.width === expectedSize.width, "wan width");
  assert(latent?.inputs?.height === expectedSize.height, "wan height");
  assert(
    wanNodes.some((node) => node.class_type === "UNETLoader" && node.inputs?.unet_name === "wan2.2_ti2v_5B_fp16.safetensors"),
    "wan diffusion file"
  );
  await wanStandin.close();

  const flfSize = wan.wanFlfFrameSize(pixels!.width, pixels!.height, false);
  const flfFrames = wan.wanFrameCount(shot.durationSec || 4);
  let flfUploads = 0;
  let flfPrompts = 0;
  let flfBody = "";
  const flfStandin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        flfUploads += 1;
        const name = flfUploads === 1 ? "flf-start.png" : "flf-end.png";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name, subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        flfPrompts += 1;
        flfBody = body;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "standin-flf", node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/standin-flf") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "standin-flf": {
            status: { status_str: "success", completed: true },
            outputs: {
              "16": { images: [{ filename: "flf.mp4", subfolder: "", type: "output" }] },
            },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({
    provider: "comfyui",
    comfyuiBaseUrl: flfStandin.url,
    comfyuiWorkflow: "wan-flf",
  });
  const flfMissing = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
    comfy: { workflow: "wan-flf", lowMemory: false },
  });
  assert(/does not switch this graph to TI2V-5B/.test(flfMissing.providerNote), "flf missing-end note");
  assert(!/character lock/i.test(flfMissing.providerNote), "flf missing-end note makes no lock claim");
  const flfRefused = render.renderShot(shot.id, { force: true });
  assert(!flfRefused.ok && flfRefused.status === 400, "flf render refuses a shot with no end still");
  assert(
    !flfRefused.ok && /does not switch this graph to TI2V-5B/.test(flfRefused.error),
    "flf render error names the missing end"
  );
  const missingJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: shot.durationSec,
    modelName: info.WAN_FLF_MODEL_NAME,
    status: "queued",
  });
  let missingThrew = false;
  try {
    await comfy.runComfyuiGenerate(missingJob.id);
  } catch {
    missingThrew = true;
  }
  const flfMissingDone = storage.getJob(missingJob.id);
  assert(missingThrew, "flf missing end throws");
  assert(flfMissingDone?.status === "failed", "flf missing end fails the job");
  assert(/does not switch this graph to TI2V-5B/.test(flfMissingDone?.error || ""), "flf missing end error");
  assert(flfPrompts === 0 && flfUploads === 0, "flf missing end does not post a graph");
  const ti2vWithEnd = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: true,
    comfy: { workflow: "wan", lowMemory: false },
  });
  assert(/end image was not sent/i.test(ti2vWithEnd.providerNote), "ti2v still ignores the end image");
  const flfDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: true,
    comfy: { workflow: "wan-flf", lowMemory: false },
  });
  assert(/start image, the end image/.test(flfDescribed.providerNote), "flf note sends both stills");
  assert(/not a character lock/i.test(flfDescribed.providerNote), "flf note is not a character lock");
  assert(/identity can still drift/i.test(flfDescribed.providerNote), "flf note says identity can drift");
  assert(/one short clip/i.test(flfDescribed.providerNote), "flf note keeps one clip as the unit");
  assert(!/lip-sync|long film|face lock/i.test(flfDescribed.providerNote), "flf note makes no extra claims");
  const flfJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    endImagePath: shot.startImagePath,
    durationSec: shot.durationSec,
    modelName: flfDescribed.modelName,
    providerNote: flfDescribed.providerNote,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(flfJob.id);
  const flfDone = storage.getJob(flfJob.id);
  assert(flfDone?.status === "completed", `flf stand-in completed: ${flfDone?.error}`);
  assert(flfPrompts === 1 && flfUploads === 2, "flf uploads both stills and posts once");
  const flfPosted = JSON.parse(flfBody) as {
    prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
  };
  const flfNodes = Object.values(flfPosted.prompt || {});
  assert(
    flfNodes.some(
      (node) =>
        node.class_type === "LoadImage" &&
        node._meta?.title === "Start image" &&
        node.inputs?.image === "flf-start.png"
    ),
    "flf injects the start image"
  );
  assert(
    flfNodes.some(
      (node) =>
        node.class_type === "LoadImage" &&
        node._meta?.title === "End image" &&
        node.inputs?.image === "flf-end.png"
    ),
    "flf injects the end image"
  );
  const flfLatent = flfNodes.find((node) => node.class_type === "WanFirstLastFrameToVideo");
  assert(flfLatent?.inputs?.length === flfFrames, `flf frame count ${flfLatent?.inputs?.length} != ${flfFrames}`);
  assert(flfLatent?.inputs?.width === flfSize.width, "flf width");
  assert(flfLatent?.inputs?.height === flfSize.height, "flf height");
  assert(
    flfNodes.some(
      (node) =>
        node.class_type === "CLIPTextEncode" &&
        node._meta?.title === "Positive prompt" &&
        node.inputs?.text === shot.prompt
    ),
    "flf injects the prompt"
  );
  assert(
    flfNodes.some(
      (node) => node.class_type === "UNETLoader" && node.inputs?.unet_name === info.WAN_FLF_HIGH_NOISE
    ),
    "flf high-noise file"
  );
  assert(
    flfNodes.some(
      (node) => node.class_type === "UNETLoader" && node.inputs?.unet_name === info.WAN_FLF_LOW_NOISE
    ),
    "flf low-noise file"
  );
  assert(!flfNodes.some((node) => node.class_type === "Wan22ImageToVideoLatent"), "flf does not post the TI2V latent");
  const flfVideo = flfNodes.find((node) => node.class_type === "CreateVideo");
  assert(flfVideo?.inputs?.fps === wan.WAN_FPS, "flf keeps the fps Star Dust sets when object_info is missing");
  assert(
    flfVideo?.inputs && !Object.prototype.hasOwnProperty.call(flfVideo.inputs, "chroma_subsampling"),
    "a stand-in with no object_info does not gain chroma_subsampling"
  );
  assert(!flfNodes.some((node) => node.class_type === "LoraLoaderModelOnly"), "flf does not load the lightx2v lora");
  assert(!/gguf|svi2pro|minimax|freevideo/i.test(flfBody), "flf graph has no custom-node packs");
  assert(info.comfyWorkflowFromModelName(info.WAN_FLF_MODEL_NAME) === "wan-flf", "flf model name does not route to TI2V");
  assert(info.comfyWorkflowFromModelName(info.WAN_MODEL_NAME) === "wan", "ti2v model name stays on the 5B graph");
  await flfStandin.close();
  storage.saveSettings({ comfyuiWorkflow: "svd" });
  const svdDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
  });
  assert(/does not read the text prompt/i.test(svdDescribed.providerNote), "svd note ignores the prompt");

  const choiceMod = await import("../src/lib/comfy-choice");
  const ltx = await import("../src/lib/ltx");
  storage.saveSettings({ provider: "comfyui", comfyuiWorkflow: "svd", comfyLowMemory: false });
  storage.updateProject(SAMPLE_PROJECT_ID, { comfyuiWorkflow: "ltx", comfyLowMemory: null });
  storage.updateShot(shot.id, { comfyuiWorkflow: null, comfyLowMemory: true });
  const inherited = choiceMod.resolveComfyChoice({
    settings: storage.getSettings(),
    project: storage.getProject(SAMPLE_PROJECT_ID),
    shot: storage.getShot(shot.id),
  });
  assert(inherited.workflow === "ltx" && inherited.lowMemory === true, "shot low-memory inherits project LTX");
  assert(inherited.generatedAudio === true, "LTX generated audio defaults on");
  storage.updateProject(SAMPLE_PROJECT_ID, { generatedAudio: false });
  const audioOff = choiceMod.resolveComfyChoice({
    settings: storage.getSettings(),
    project: storage.getProject(SAMPLE_PROJECT_ID),
    shot: storage.getShot(shot.id),
  });
  assert(audioOff.generatedAudio === false, "a project can turn LTX generated audio off");
  storage.updateShot(shot.id, { generatedAudio: true });
  const audioOn = choiceMod.resolveComfyChoice({
    settings: storage.getSettings(),
    project: storage.getProject(SAMPLE_PROJECT_ID),
    shot: storage.getShot(shot.id),
  });
  assert(audioOn.generatedAudio === true, "a shot can turn LTX generated audio back on");
  const wanIgnored = choiceMod.resolveGeneratedAudio({
    workflow: "wan",
    project: { generatedAudio: true },
    shot: { generatedAudio: true },
  });
  assert(wanIgnored === false, "Wan ignores generated audio");
  assert(
    choiceMod.resolveGeneratedAudio({ workflow: "custom:harbor", shot: { generatedAudio: true } }) === false,
    "a custom graph ignores generated audio"
  );
  const onKey = (await import("../src/lib/input-key")).desiredClipKey(storage.getShot(shot.id)!);
  storage.updateShot(shot.id, { generatedAudio: false });
  const offKey = (await import("../src/lib/input-key")).desiredClipKey(storage.getShot(shot.id)!);
  assert(onKey !== offKey, "generated audio changes the LTX clip key");
  storage.updateProject(SAMPLE_PROJECT_ID, { generatedAudio: null });
  storage.updateShot(shot.id, { generatedAudio: null });
  storage.updateShot(shot.id, { comfyuiWorkflow: "wan", comfyLowMemory: false });
  const overridden = choiceMod.resolveComfyChoice({
    settings: storage.getSettings(),
    project: storage.getProject(SAMPLE_PROJECT_ID),
    shot: storage.getShot(shot.id),
  });
  assert(overridden.workflow === "wan" && overridden.lowMemory === false, "shot workflow overrides the project");
  const rendered = render.renderShot(shot.id, { force: true });
  assert(rendered.ok && rendered.jobs.length === 1, "shot render queues the override");
  assert(rendered.ok && rendered.jobs[0]?.modelName?.includes("Wan 2.2"), "queued model follows the shot");
  assert(rendered.ok && !rendered.jobs[0]?.modelName?.includes("low-memory"), "override is not the low-memory preset");
  storage.updateJob(rendered.jobs[0]!.id, { status: "cancelled", error: "test cleanup" });

  storage.updateShot(shot.id, { comfyuiWorkflow: "ltx", comfyLowMemory: true });
  const lowDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
    comfy: { workflow: "ltx", lowMemory: true },
  });
  assert(/reads the text prompt/i.test(lowDescribed.providerNote), "ltx note reads the prompt");
  assert(!/character lock|lip-sync|long-form|long film/i.test(lowDescribed.providerNote), "ltx note makes no extra claims");
  assert(/832×480/.test(lowDescribed.providerNote), "ltx low-memory note names 480p box");
  const lowSize = ltx.ltxFrameSize(pixels!.width, pixels!.height, true);
  const lowFrames = ltx.ltxFrameCount(10, true);
  assert(lowFrames === ltx.LTX_LOW_MAX_FRAMES, "ten seconds still caps the low-memory clip");
  let ltxBodies: string[] = [];
  const ltxStandin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "ltx-start.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        ltxBodies.push(body);
        const promptId = ltxBodies.length === 1 ? "standin-ltx-low" : "standin-ltx";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: promptId, node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/history/")) {
      const promptId = url.pathname.split("/").pop();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          [promptId || ""]: {
            status: { status_str: "success", completed: true },
            outputs: {
              "22": { images: [{ filename: "ltx.mp4", subfolder: "", type: "output" }] },
            },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ comfyuiBaseUrl: ltxStandin.url, comfyuiWorkflow: "svd" });
  const lowJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: 10,
    modelName: lowDescribed.modelName,
    providerNote: lowDescribed.providerNote,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(lowJob.id);
  assert(storage.getJob(lowJob.id)?.status === "completed", `ltx low-memory completed: ${storage.getJob(lowJob.id)?.error}`);
  const fullDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
    comfy: { workflow: "ltx", lowMemory: false },
  });
  const fullFrames = ltx.ltxFrameCount(4, false);
  const fullSize = ltx.ltxFrameSize(pixels!.width, pixels!.height, false);
  const fullJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: 4,
    modelName: fullDescribed.modelName,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(fullJob.id);
  assert(storage.getJob(fullJob.id)?.status === "completed", `ltx completed: ${storage.getJob(fullJob.id)?.error}`);
  function ltxNodes(index: number) {
    const posted = JSON.parse(ltxBodies[index] || "{}") as {
      prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
    };
    return Object.values(posted.prompt || {});
  }
  const lowNodes = ltxNodes(0);
  const fullNodes = ltxNodes(1);
  assert(
    lowNodes.some((node) => node.class_type === "LoadImage" && node.inputs?.image === "ltx-start.png"),
    "ltx injects the start image"
  );
  assert(
    fullNodes.some(
      (node) =>
        node.class_type === "CLIPTextEncode" &&
        node._meta?.title === "Positive prompt" &&
        node.inputs?.text === shot.prompt
    ),
    "ltx injects the prompt"
  );
  const lowLatent = lowNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(lowLatent?.inputs?.length === lowFrames, `ltx low frames ${lowLatent?.inputs?.length} != ${lowFrames}`);
  assert(lowLatent?.inputs?.width === lowSize.width, "ltx low width");
  assert(lowLatent?.inputs?.height === lowSize.height, "ltx low height");
  assert(
    lowNodes.some((node) => node.class_type === "LTXVEmptyLatentAudio" && node.inputs?.frames_number === lowFrames),
    "ltx audio latent matches the frame count"
  );
  const fullLatent = fullNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(fullLatent?.inputs?.length === fullFrames, `ltx frames ${fullLatent?.inputs?.length} != ${fullFrames}`);
  assert(fullLatent?.inputs?.width === fullSize.width && fullLatent?.inputs?.height === fullSize.height, "ltx size");
  assert(
    fullNodes.some(
      (node) => node.class_type === "RandomNoise" && typeof node.inputs?.noise_seed === "number"
    ),
    "ltx injects a seed"
  );
  assert(
    fullNodes.some(
      (node) =>
        node.class_type === "CheckpointLoaderSimple" &&
        node.inputs?.ckpt_name === "ltx-2.3-22b-distilled-fp8.safetensors"
    ),
    "ltx checkpoint file"
  );
  assert(
    fullNodes.some(
      (node) =>
        node.class_type === "LTXAVTextEncoderLoader" &&
        node.inputs?.text_encoder === "gemma_3_12B_it_fp4_mixed.safetensors"
    ),
    "ltx text encoder file"
  );
  assert(
    fullNodes.some((node) => node.class_type === "CreateVideo" && node.inputs?.fps === ltx.LTX_FPS),
    "ltx fps"
  );
  await ltxStandin.close();

  const ltx25 = await import("../src/lib/ltx25");
  assert(ltx25.ltx25FrameCount(10, true) === ltx25.LTX25_LOW_MAX_FRAMES, "ten seconds caps the LTX-2.5 low-memory clip");
  assert(ltx25.ltx25FrameCount(4, false) === 97, "four seconds of LTX-2.5 is 97 frames");
  assert(ltx25.ltx25StageSize(960, 512).width === 480 && ltx25.ltx25StageSize(960, 512).height === 256, "half of 960×512 stays on the 32 grid");
  storage.updateProject(SAMPLE_PROJECT_ID, { comfyuiWorkflow: "ltx25", comfyLowMemory: null });
  storage.updateShot(shot.id, { comfyuiWorkflow: null, comfyLowMemory: null });
  const ltx25Inherited = (await import("../src/lib/comfy-choice")).resolveComfyChoice({
    settings: storage.getSettings(),
    project: storage.getProject(SAMPLE_PROJECT_ID),
    shot: storage.getShot(shot.id),
  });
  assert(ltx25Inherited.workflow === "ltx25", "a shot inherits the project LTX-2.5 graph");
  storage.updateShot(shot.id, { comfyuiWorkflow: "ltx", comfyLowMemory: true });
  const ltx25LowDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
    comfy: { workflow: "ltx25", lowMemory: true },
  });
  assert(/reads the text prompt/i.test(ltx25LowDescribed.providerNote), "ltx25 note reads the prompt");
  assert(!/character lock|lip-sync|long film/i.test(ltx25LowDescribed.providerNote), "ltx25 note makes no extra claims");
  assert(/832×448/.test(ltx25LowDescribed.providerNote), "ltx25 low-memory note names the box");
  assert(/two-stage/i.test(ltx25LowDescribed.providerNote), "ltx25 without an end still says two-stage");
  const ltx25EndDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: true,
    hasEndImage: true,
    comfy: { workflow: "ltx25", lowMemory: false },
  });
  assert(/last-frame guide/i.test(ltx25EndDescribed.providerNote), "ltx25 end note names the guide");
  assert(/does not load the spatial upscaler/i.test(ltx25EndDescribed.providerNote), "ltx25 end note drops the upscaler");
  assert(/face will not match/i.test(ltx25EndDescribed.characterNote || ""), "ltx25 does not send a character sheet");
  assert(info.comfyWorkflowFromModelName(info.LTX25_MODEL_NAME) === "ltx25", "ltx25 model name routes to ltx25");
  assert(info.comfyWorkflowFromModelName(info.LTX_MODEL_NAME) === "ltx", "ltx 2.3 model name still routes to ltx");
  const ltx25LowSize = ltx25.ltx25FrameSize(pixels!.width, pixels!.height, true);
  const ltx25LowFrames = ltx25.ltx25FrameCount(10, true);
  const ltx25FullSize = ltx25.ltx25FrameSize(pixels!.width, pixels!.height, false);
  const ltx25FullFrames = ltx25.ltx25FrameCount(4, false);
  let ltx25Uploads = 0;
  const ltx25Bodies: string[] = [];
  const ltx25Standin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      ltx25Uploads += 1;
      const name = `ltx25-${ltx25Uploads}.png`;
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name, subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        ltx25Bodies.push(body);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: `standin-ltx25-${ltx25Bodies.length}`, node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/history/")) {
      const promptId = url.pathname.split("/").pop();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          [promptId || ""]: {
            status: { status_str: "success", completed: true },
            outputs: { "32": { images: [{ filename: "ltx25.mp4", subfolder: "", type: "output" }] } },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ comfyuiBaseUrl: ltx25Standin.url, comfyuiWorkflow: "svd" });
  const ltx25LowJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: 10,
    modelName: ltx25LowDescribed.modelName,
    providerNote: ltx25LowDescribed.providerNote,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(ltx25LowJob.id);
  assert(storage.getJob(ltx25LowJob.id)?.status === "completed", `ltx25 low-memory completed: ${storage.getJob(ltx25LowJob.id)?.error}`);
  const ltx25FullJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    endImagePath: shot.startImagePath,
    durationSec: 4,
    modelName: info.comfyModelName("ltx25", false),
    status: "queued",
  });
  await comfy.runComfyuiGenerate(ltx25FullJob.id);
  assert(storage.getJob(ltx25FullJob.id)?.status === "completed", `ltx25 completed: ${storage.getJob(ltx25FullJob.id)?.error}`);
  function ltx25Posted(index: number) {
    const posted = JSON.parse(ltx25Bodies[index] || "{}") as {
      prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
    };
    return Object.values(posted.prompt || {});
  }
  const ltx25LowNodes = ltx25Posted(0);
  const ltx25FullNodes = ltx25Posted(1);
  const ltx25LowLatent = ltx25LowNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(ltx25LowLatent?.inputs?.length === ltx25LowFrames, "queued ltx25 low-memory frame count");
  assert(
    ltx25LowLatent?.inputs?.width === ltx25.ltx25StageSize(ltx25LowSize.width, ltx25LowSize.height).width &&
      ltx25LowLatent?.inputs?.height === ltx25.ltx25StageSize(ltx25LowSize.width, ltx25LowSize.height).height,
    "queued ltx25 low-memory stage size"
  );
  assert(!ltx25LowNodes.some((node) => node.class_type === "LTXVAddGuide"), "queued ltx25 without an end still has no guide");
  assert(ltx25Uploads === 3, "ltx25 uploads the start still, then the start and the end");
  const ltx25FullLatent = ltx25FullNodes.find((node) => node.class_type === "EmptyLTXVLatentVideo");
  assert(ltx25FullLatent?.inputs?.width === ltx25FullSize.width && ltx25FullLatent?.inputs?.height === ltx25FullSize.height, "queued ltx25 first-last size");
  assert(ltx25FullLatent?.inputs?.length === ltx25FullFrames, "queued ltx25 first-last frame count");
  const queuedLast = ltx25FullNodes.find((node) => node.class_type === "LTXVAddGuide" && node._meta?.title === "Last frame guide");
  assert(queuedLast?.inputs?.frame_idx === -1 && queuedLast?.inputs?.strength === 1, "queued last-frame guide");
  assert(
    ltx25FullNodes.some((node) => node.class_type === "LoadImage" && node._meta?.title === "End image" && node.inputs?.image === "ltx25-3.png"),
    "queued ltx25 end image name"
  );
  assert(!ltx25FullNodes.some((node) => node.class_type === "LatentUpscaleModelLoader"), "queued first-last prompt drops the upscaler");
  await ltx25Standin.close();

  const h3 = await import("../src/lib/minimax-h3");
  assert(h3.h3FrameCount(5, false) === h3.H3_MAX_FRAMES, "five seconds snaps up to 124 frames");
  assert(h3.h3FrameCount(4, false) === 107, "four seconds snaps up to 107 frames");
  assert(h3.h3FrameCount(10, false) === h3.H3_MAX_FRAMES, "ten seconds stays at the five-second cap");
  assert(h3.h3FrameCount(10, true) === h3.H3_LOW_MAX_FRAMES, "low memory caps a long shot at 22 frames");
  assert(h3.h3FrameCount(0.1, false) === h3.H3_MIN_FRAMES, "a very short shot stays on the 5-frame minimum");
  assert(h3.h3AlignFrames(120) % 17 === 5, "the length rule is 17k+5");
  const h3LowSize = h3.h3FrameSize(pixels!.width, pixels!.height, true);
  const h3FullSize = h3.h3FrameSize(pixels!.width, pixels!.height, false);
  const h3LowFrames = h3.h3FrameCount(10, true);
  const h3FullFrames = h3.h3FrameCount(5, false);
  const h3LowDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: false,
    comfy: { workflow: "minimax-h3", lowMemory: true },
  });
  assert(/reads the text prompt/i.test(h3LowDescribed.providerNote), "h3 note reads the prompt");
  assert(/864×480/.test(h3LowDescribed.providerNote), "h3 low-memory note names the smaller box");
  assert(/no end still/i.test(h3LowDescribed.providerNote), "h3 without an end still says the job still runs");
  assert(!/character lock|lip-sync|long film/i.test(h3LowDescribed.providerNote), "h3 note makes no extra claims");
  const h3FullDescribed = info.describeProviderUse({
    provider: "comfyui",
    settings: storage.getSettings(),
    hasCharacterSheet: false,
    hasEndImage: true,
    comfy: { workflow: "minimax-h3", lowMemory: false },
  });
  assert(/end image is sent as the last frame/i.test(h3FullDescribed.providerNote), "h3 note sends the end still");
  assert(/audio/i.test(h3FullDescribed.providerNote), "h3 note says the graph writes audio");
  assert(/keeps that audio/i.test(h3FullDescribed.providerNote), "h3 note says the stitch keeps clip audio");
  let h3Uploads = 0;
  const h3Bodies: string[] = [];
  const h3Standin = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      h3Uploads += 1;
      req.resume();
      req.on("end", () => {
        const name = h3Uploads === 1 ? "h3-start.png" : h3Uploads === 2 ? "h3-start-2.png" : "h3-end.png";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name, subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        h3Bodies.push(body);
        const promptId = h3Bodies.length === 1 ? "standin-h3-low" : "standin-h3";
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: promptId, node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname.startsWith("/api/history/")) {
      const promptId = url.pathname.split("/").pop();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          [promptId || ""]: {
            status: { status_str: "success", completed: true },
            outputs: {
              "15": { images: [{ filename: "h3.mp4", subfolder: "", type: "output" }] },
            },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  storage.saveSettings({ comfyuiBaseUrl: h3Standin.url, comfyuiWorkflow: "svd" });
  const h3LowJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    durationSec: 10,
    modelName: h3LowDescribed.modelName,
    providerNote: h3LowDescribed.providerNote,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(h3LowJob.id);
  assert(storage.getJob(h3LowJob.id)?.status === "completed", `h3 low-memory completed: ${storage.getJob(h3LowJob.id)?.error}`);
  const h3FullJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    endImagePath: shot.startImagePath,
    durationSec: 5,
    modelName: h3FullDescribed.modelName,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(h3FullJob.id);
  assert(storage.getJob(h3FullJob.id)?.status === "completed", `h3 completed: ${storage.getJob(h3FullJob.id)?.error}`);
  assert(h3Uploads === 3, `h3 uploads the start still, then the start and end stills: ${h3Uploads}`);
  function h3Nodes(index: number) {
    const posted = JSON.parse(h3Bodies[index] || "{}") as {
      prompt?: Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: { title?: string } }>;
    };
    return Object.values(posted.prompt || {});
  }
  const h3LowNodes = h3Nodes(0);
  const h3FullNodes = h3Nodes(1);
  const h3LowLatent = h3LowNodes.find((node) => node.class_type === "MiniMaxH3ImageToVideo");
  assert(h3LowLatent?.inputs?.prompt === shot.prompt, "h3 injects the prompt");
  assert(h3LowLatent?.inputs?.length === h3LowFrames, `h3 low frames ${h3LowLatent?.inputs?.length} != ${h3LowFrames}`);
  assert(h3LowLatent?.inputs?.width === h3LowSize.width && h3LowLatent?.inputs?.height === h3LowSize.height, "h3 low size");
  assert(!Object.prototype.hasOwnProperty.call(h3LowLatent?.inputs || {}, "last_frame"), "h3 without an end still leaves last_frame off");
  assert(
    h3LowNodes.some((node) => node.class_type === "LoadImage" && node.inputs?.image === "h3-start.png"),
    "h3 injects the start image"
  );
  assert(!h3LowNodes.some((node) => node._meta?.title === "End image"), "h3 without an end still does not add an end LoadImage");
  const h3FullLatent = h3FullNodes.find((node) => node.class_type === "MiniMaxH3ImageToVideo");
  assert(h3FullLatent?.inputs?.length === h3FullFrames, `h3 frames ${h3FullLatent?.inputs?.length} != ${h3FullFrames}`);
  assert(
    h3FullLatent?.inputs?.width === h3FullSize.width && h3FullLatent?.inputs?.height === h3FullSize.height,
    "h3 size"
  );
  assert(
    Array.isArray(h3FullLatent?.inputs?.last_frame),
    "h3 connects last_frame when the shot has an end still"
  );
  assert(
    h3FullNodes.some(
      (node) => node.class_type === "LoadImage" && node._meta?.title === "End image" && node.inputs?.image === "h3-end.png"
    ),
    "h3 injects the end image"
  );
  assert(
    h3FullNodes.some((node) => node.class_type === "RandomNoise" && typeof node.inputs?.noise_seed === "number"),
    "h3 injects a seed"
  );
  assert(
    h3FullNodes.some((node) => node.class_type === "UNETLoader" && node.inputs?.unet_name === info.H3_DIFFUSION),
    "h3 diffusion file"
  );
  assert(
    h3FullNodes.some(
      (node) =>
        node.class_type === "CLIPLoader" &&
        node.inputs?.clip_name === info.H3_TEXT_ENCODER &&
        node.inputs?.type === "minimax"
    ),
    "h3 text encoder and clip type"
  );
  assert(
    h3FullNodes.some(
      (node) => node.class_type === "VAELoader" && node._meta?.title === "Load video VAE" && node.inputs?.vae_name === info.H3_VIDEO_VAE
    ),
    "h3 video vae"
  );
  assert(
    h3FullNodes.some(
      (node) => node.class_type === "VAELoader" && node._meta?.title === "Load audio VAE" && node.inputs?.vae_name === info.H3_AUDIO_VAE
    ),
    "h3 audio vae"
  );
  assert(
    h3FullNodes.some((node) => node.class_type === "KSamplerSelect" && node.inputs?.sampler_name === "res_multistep"),
    "h3 sampler"
  );
  assert(
    h3FullNodes.some(
      (node) => node.class_type === "BasicScheduler" && node.inputs?.scheduler === "simple" && node.inputs?.steps === 20
    ),
    "h3 scheduler"
  );
  const h3Video = h3FullNodes.find((node) => node.class_type === "CreateVideo");
  assert(h3Video?.inputs?.fps === h3.H3_FPS, "h3 fps");
  assert(Array.isArray(h3Video?.inputs?.audio), "h3 connects decoded audio into CreateVideo");
  assert(h3FullNodes.some((node) => node.class_type === "VAEDecodeAudio"), "h3 decodes the audio latent");
  assert(!h3FullNodes.some((node) => node.class_type === "LoraLoaderModelOnly"), "h3 does not load the turbo lora");
  assert(info.comfyWorkflowFromModelName(info.H3_MODEL_NAME) === "minimax-h3", "h3 model name routes to the h3 graph");
  await h3Standin.close();

  const secret = "Bearer secret-token-do-not-store";
  let sawAuth = false;
  const remote = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const authed = req.headers.authorization === secret;
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      if (!authed) {
        res.writeHead(401, { "Content-Type": "text/plain" });
        res.end("unauthorized");
        return;
      }
      sawAuth = true;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(authed ? 200 : 401, { "Content-Type": "application/json" });
        res.end(authed ? JSON.stringify({ name: "remote.png", subfolder: "", type: "input" }) : "unauthorized");
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk;
      });
      req.on("end", () => {
        if (!authed) {
          res.writeHead(401);
          res.end("unauthorized");
          return;
        }
        const parsed = JSON.parse(body) as { prompt?: Record<string, { class_type?: string }> };
        const missing = Object.values(parsed.prompt || {}).some((node) => node.class_type === "LTXVImgToVideoInplace");
        if (missing && body.includes("MISSING_NODE")) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              node_errors: { "9": { class_type: "LTXVImgToVideoInplace", errors: [{ message: "Node does not exist" }] } },
            })
          );
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "standin-remote", node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/standin-remote") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "standin-remote": {
            status: { status_str: "success", completed: true },
            outputs: { "22": { images: [{ filename: "remote.mp4", subfolder: "", type: "output" }] } },
          },
        })
      );
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/view") {
      res.writeHead(200, { "Content-Type": "video/mp4" });
      res.end(mp4);
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  process.env.COMFYUI_BASE_URL = remote.url;
  storage.saveSettings({ comfyuiBaseUrl: closedUrl, provider: "comfyui", comfyuiWorkflow: "svd" });
  const denied = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    modelName: "ComfyUI SVD image-to-video (svd_xt_1_1.safetensors)",
    status: "queued",
  });
  await comfy.runComfyuiGenerate(denied.id).catch(() => undefined);
  const deniedJob = storage.getJob(denied.id);
  assert(deniedJob?.status === "failed", "remote 401 fails");
  assert(deniedJob?.status !== "running", "remote 401 not left running");
  assert(/COMFYUI_AUTH_HEADER/.test(deniedJob?.error || ""), "remote 401 names the env header");
  assert(!deniedJob?.error?.includes("secret-token"), "auth header value is not stored on the job");
  assert(deniedJob?.error?.includes(remote.url), "remote 401 names the env host");
  assert(!deniedJob?.error?.includes(String(closedPort)), "env URL wins over the saved URL");

  process.env.COMFYUI_AUTH_HEADER = secret;
  const remoteJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    modelName: "ComfyUI SVD image-to-video (svd_xt_1_1.safetensors)",
    durationSec: 2,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(remoteJob.id);
  assert(storage.getJob(remoteJob.id)?.status === "completed", `remote authed run: ${storage.getJob(remoteJob.id)?.error}`);
  assert(sawAuth, "auth header was sent");
  assert(!storage.getJob(remoteJob.id)?.error?.includes("secret-token"), "completed job does not store the header");

  const oomServer = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "oom.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ prompt_id: "standin-oom", node_errors: {} }));
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/history/standin-oom") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          "standin-oom": {
            status: {
              status_str: "error",
              messages: [["execution_error", { exception_message: "CUDA out of memory. Tried to allocate 20 GiB." }]],
            },
          },
        })
      );
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  process.env.COMFYUI_BASE_URL = oomServer.url;
  const oomJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    modelName: lowDescribed.modelName,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(oomJob.id).catch(() => undefined);
  const oomDone = storage.getJob(oomJob.id);
  assert(oomDone?.status === "failed", "oom fails the job");
  assert(oomDone?.status !== "running", "oom is not left running");
  assert(/out of memory/i.test(oomDone?.error || ""), "oom says memory");
  assert(/low-memory preset/i.test(oomDone?.error || ""), "oom points at the preset");
  assert(!oomDone?.error?.includes(secret), "oom error does not include the auth header");
  await oomServer.close();

  const missingServer = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "miss.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      req.resume();
      req.on("end", () => {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Value not in list",
              details: "ckpt_name 'ltx-2.3-22b-distilled-fp8.safetensors' not in list",
            },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  process.env.COMFYUI_BASE_URL = missingServer.url;
  const missingModel = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    modelName: fullDescribed.modelName,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(missingModel.id).catch(() => undefined);
  const missingDone = storage.getJob(missingModel.id);
  assert(missingDone?.status === "failed" && missingDone.status !== "running", "missing model fails");
  assert(/model file/i.test(missingDone?.error || ""), `missing model guidance: ${missingDone?.error}`);
  await missingServer.close();

  const nodeServer = await listen((req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (req.method === "GET" && url.pathname === "/api/system_stats") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end("{}");
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/upload/image") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ name: "node.png", subfolder: "", type: "input" }));
      });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/prompt") {
      req.resume();
      req.on("end", () => {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            node_errors: {
              "9": { class_type: "LTXVImgToVideoInplace", errors: [{ message: "Node does not exist" }] },
            },
          })
        );
      });
      return;
    }
    res.writeHead(404);
    res.end("missing");
  });
  process.env.COMFYUI_BASE_URL = nodeServer.url;
  const missingNode = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: shot.prompt,
    presetId: shot.presetId,
    provider: "comfyui",
    imagePath: shot.startImagePath!,
    modelName: fullDescribed.modelName,
    status: "queued",
  });
  await comfy.runComfyuiGenerate(missingNode.id).catch(() => undefined);
  const nodeDone = storage.getJob(missingNode.id);
  assert(nodeDone?.status === "failed" && nodeDone.status !== "running", "missing node fails");
  assert(/missing a node/i.test(nodeDone?.error || ""), `missing node guidance: ${nodeDone?.error}`);
  await nodeServer.close();
  await remote.close();
  delete process.env.COMFYUI_BASE_URL;
  delete process.env.COMFYUI_AUTH_HEADER;
  storage.updateProject(SAMPLE_PROJECT_ID, { comfyuiWorkflow: null, comfyLowMemory: null });
  storage.updateShot(shot.id, { comfyuiWorkflow: null, comfyLowMemory: null });
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "svd", comfyLowMemory: false });

  storage.saveSettings({ provider: "mock" });
  const endJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: shot.id,
    prompt: "crossfade",
    presetId: "slow-zoom-in",
    provider: "mock",
    imagePath: shot.startImagePath!,
    endImagePath: shot.startImagePath,
    durationSec: 2,
    status: "queued",
  });
  await mock.runMockGenerate(endJob.id);
  assert(storage.getJob(endJob.id)?.status === "completed", "mock end image");

  const second = storage.listShots(SAMPLE_PROJECT_ID)[1];
  const secondJob = storage.createJob({
    projectId: SAMPLE_PROJECT_ID,
    shotId: second.id,
    prompt: second.prompt,
    presetId: second.presetId,
    provider: "mock",
    imagePath: second.startImagePath!,
    durationSec: 1,
    status: "queued",
  });
  await mock.runMockGenerate(secondJob.id);
  const stitched = await stitch.stitchProject(SAMPLE_PROJECT_ID);
  assert(fs.existsSync(storage.resolveDataPath(stitched.outputPath)), "stitch mp4");
  assert(stitched.includedShotIds.length >= 1, "stitch included shots");

  const cost = await import("../src/lib/cost");
  const spend = storage.createProject("Spend safety");
  const spendShot = storage.createShot({
    projectId: spend.id,
    prompt: "Lanterns drift over the water.",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: shot.startImagePath,
  });
  storage.saveSettings({ provider: "mock", comfyuiWorkflow: "svd" });
  const firstRender = render.renderShot(spendShot.id);
  assert(firstRender.ok && firstRender.jobs.length === 1 && firstRender.jobs[0].kind === "take", "first take queued");
  await mock.runMockGenerate(firstRender.jobs[0].id);
  const firstDone = storage.getJob(firstRender.jobs[0].id);
  assert(firstDone?.status === "completed" && firstDone.outputPath, "first take completed");
  const firstBytes = fs.readFileSync(storage.resolveDataPath(firstDone!.outputPath!));

  const skippedAll = render.renderAll(spend.id);
  assert(skippedAll.ok && skippedAll.jobs.length === 0, "render all skipped a matching take");
  assert(
    skippedAll.ok && skippedAll.skipped.some((item) => item.reason === "Reused an existing clip. No new spend."),
    "skip reason names the matching take"
  );
  const skippedShot = render.renderShot(spendShot.id);
  assert(skippedShot.ok && skippedShot.jobs.length === 0, "single render also skips a matching take");

  const forced = render.renderShot(spendShot.id, { force: true });
  assert(forced.ok && forced.jobs.length === 1, "re-render forces a new take");
  const blockedForce = render.renderShot(spendShot.id, { force: true });
  assert(!blockedForce.ok && blockedForce.status === 409, "in-flight re-render is refused");
  const blockedAll = render.renderAll(spend.id);
  assert(blockedAll.ok && blockedAll.jobs.length === 0, "render all skips a queued shot");
  assert(
    blockedAll.ok && blockedAll.skipped.some((item) => item.reason === "Already queued or running"),
    "skip reason names the in-flight shot"
  );
  await mock.runMockGenerate(forced.jobs[0].id);
  const secondDone = storage.getJob(forced.jobs[0].id);
  assert(secondDone?.status === "completed" && secondDone.outputPath, "second take completed");
  assert(secondDone!.outputPath !== firstDone!.outputPath, "new take did not overwrite the old file");
  assert(
    fs.readFileSync(storage.resolveDataPath(firstDone!.outputPath!)).equals(firstBytes),
    "old take bytes stayed on disk"
  );
  assert(fs.existsSync(storage.resolveDataPath(secondDone!.outputPath!)), "new take file exists");

  const newestStitch = await stitch.stitchProject(spend.id);
  assert(newestStitch.includedJobIds[0] === secondDone!.id, "stitch defaults to the newest take");
  const selected = storage.selectTake(spendShot.id, firstDone!.id);
  assert(selected?.selectedJobId === firstDone!.id, "user selected the older take");
  const chosenStitch = await stitch.stitchProject(spend.id);
  assert(chosenStitch.includedJobIds[0] === firstDone!.id, "stitch uses the selected take");
  assert(storage.selectTake(spendShot.id, "missing") === undefined, "unknown take is rejected");

  const beforePreview = storage.getShot(spendShot.id)?.selectedJobId;
  const preview = render.previewAll(spend.id);
  assert(preview.ok && preview.jobs.length === 1, "preview queued");
  assert(preview.jobs[0].kind === "preview" && preview.jobs[0].provider === "mock", "preview is mock");
  assert(storage.getShot(spendShot.id)?.selectedJobId === beforePreview, "preview did not replace the selected take");
  await mock.runMockGenerate(preview.jobs[0].id);
  const previewDone = storage.getJob(preview.jobs[0].id);
  assert(previewDone?.status === "completed" && previewDone.outputPath, "preview clip completed");
  assert(previewDone!.outputPath !== firstDone!.outputPath, "preview did not overwrite the take file");
  assert(
    fs.readFileSync(storage.resolveDataPath(firstDone!.outputPath!)).equals(firstBytes),
    "take bytes unchanged after preview"
  );
  const afterPreview = await stitch.stitchProject(spend.id);
  assert(afterPreview.includedJobIds[0] === firstDone!.id, "stitch still uses the selected take");
  assert(!afterPreview.includedJobIds.includes(previewDone!.id), "preview is not a stitch take");
  const previewStitch = await stitch.stitchPreview(spend.id, [previewDone!.id]);
  assert(previewStitch.kind === "preview" && previewStitch.includedJobIds[0] === previewDone!.id, "preview stitch");
  assert(fs.existsSync(storage.resolveDataPath(previewStitch.outputPath)), "preview mp4");

  const keptPrompt = spendShot.prompt;
  storage.updateShot(spendShot.id, { prompt: "nude child" });
  const jobsBeforeRefusal = storage.listJobs(spend.id).length;
  const refusedPreview = render.previewAll(spend.id);
  assert(!refusedPreview.ok && refusedPreview.refused, "preview refuses sexual content involving a minor");
  const refusedRender = render.renderAll(spend.id);
  assert(!refusedRender.ok && refusedRender.refused, "render all still refuses");
  assert(storage.listJobs(spend.id).length === jobsBeforeRefusal, "refused preview stored nothing");
  storage.updateShot(spendShot.id, { prompt: keptPrompt });

  const extra = storage.createShot({
    projectId: spend.id,
    prompt: "A second angle on the pier.",
    presetId: "pan-right",
    durationSec: 2,
    startImagePath: shot.startImagePath,
  });
  const queuedPreview = render.previewAll(spend.id);
  assert(queuedPreview.ok, "second preview queued");
  const whilePreview = render.renderAll(spend.id);
  assert(whilePreview.ok, "render all during preview");
  assert(
    whilePreview.ok && whilePreview.jobs.some((job) => job.shotId === extra.id && job.kind === "take"),
    "a queued preview does not block a real take"
  );
  assert(
    whilePreview.ok && whilePreview.skipped.some((item) => item.shotId === spendShot.id),
    "matching take still skipped while a preview exists"
  );

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: {}, replicate: {} },
    budgetCap: null,
  });
  const unknown = render.renderAll(spend.id);
  assert(!unknown.ok && unknown.needsModelAck, "paid render all still asks for the model");
  assert(unknown.cost?.unknown === true && unknown.cost.total == null, "no rate means unknown cost");
  assert(unknown.cost?.label && !/\d/.test(unknown.cost.label), "unknown cost shows no number");
  assert(!unknown.error.match(/\$\d/), "ack text has no invented price");
  const unknownRun = render.renderAll(spend.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!unknownRun.ok && unknownRun.error.includes("FAL_KEY"), "unknown cost still refuses a missing key");
  assert(unknownRun.cost?.unknown === true && unknownRun.cost.total == null, "missing key response keeps cost unknown");
  assert(!unknownRun.error.match(/\$\d/), "missing key has no invented price");
  assert(
    storage.listJobs(spend.id).every((job) => job.provider !== "fal"),
    "unknown cost did not queue fal"
  );

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.25 }, replicate: {} },
    budgetCap: 0.2,
  });
  const estimate = cost.estimateRenderAll(spend.id);
  assert(estimate.unknown === false && estimate.total != null, "rate makes a user estimate");
  assert(estimate.total === Math.round(estimate.seconds * 0.25 * 10000) / 10000, "total is seconds times the user rate");
  assert(/your own estimate, not a vendor quote/i.test(estimate.label), "estimate is labelled as the user's");
  assert(estimate.overBudget, "estimate over the cap");
  const beforeCap = storage.listJobs(spend.id).length;
  const capped = render.renderAll(spend.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!capped.ok && capped.overBudget, "budget cap blocks paid render all");
  assert(capped.cost?.total === estimate.total, "block carries the same estimate");
  assert(storage.listJobs(spend.id).length === beforeCap, "budget cap created no job");
  assert(
    storage.listJobs(spend.id).every((job) => job.provider !== "fal"),
    "budget cap did not call fal"
  );

  storage.saveSettings({ budgetCap: 1000 });
  const underCap = render.renderAll(spend.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!underCap.ok && !underCap.overBudget && underCap.error.includes("FAL_KEY"), "under cap still needs the key");
  assert(underCap.cost?.overBudget === false && underCap.cost?.total != null, "under cap shows the user total");

  const saved = storage.getSettings();
  assert(saved.rates.fal["fal-ai/test-model"] === 0.25, "rate stored in settings");
  assert(!JSON.stringify(saved).includes("FAL_KEY"), "settings have no key");
  assert(saved.budgetCap === 1000, "budget cap stored");

  const billingProject = storage.createProject("Billing units");
  const billingShot = storage.createShot({
    projectId: billingProject.id,
    prompt: "A lantern on the pier.",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: shot.startImagePath,
  });
  const billingExtra = storage.createShot({
    projectId: billingProject.id,
    prompt: "The pier from the water.",
    presetId: "pan-right",
    durationSec: 2,
    startImagePath: shot.startImagePath,
  });
  const { probeImageSize } = await import("../src/lib/ffmpeg");
  const stillSize = probeImageSize(storage.resolveDataPath(shot.startImagePath!));
  assert(stillSize != null && stillSize.width > 0 && stillSize.height > 0, "the still has a size");
  const round4 = (value: number) => Math.round(value * 10000) / 10000;
  const samples = (seconds: number) => stillSize!.width * stillSize!.height * 24 * seconds;

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": { amount: 0.5, unit: "clip" } }, replicate: {} },
    budgetCap: null,
  });
  const reloadedClip = storage.getSettings();
  assert(
    reloadedClip.rates.fal["fal-ai/test-model"] &&
      typeof reloadedClip.rates.fal["fal-ai/test-model"] === "object" &&
      reloadedClip.rates.fal["fal-ai/test-model"].unit === "clip",
    "a clip rate keeps its unit"
  );
  const clipEstimate = cost.estimateRenderAll(billingProject.id);
  assert(clipEstimate.billingUnit === "clip", "clip unit is used");
  assert(clipEstimate.total === 1, "two clips at 0.5");
  assert(clipEstimate.remainingTotal === 1, "remaining takes add both clips");
  assert(clipEstimate.projectTotal === 1, "total is both clips");
  assert(clipEstimate.retakeTotal === 0, "no clip yet, so a retake adds nothing");
  assert(/your own estimate, not a vendor quote/i.test(clipEstimate.label), "clip estimate is the user's");
  assert(/no vendor price table/i.test(clipEstimate.label), "clip estimate names the missing price table");
  assert(clipEstimate.shots?.length === 2, "the shot list has a line per shot");
  const fourSec = clipEstimate.shots?.find((line) => line.shotId === billingShot.id);
  assert(
    fourSec?.remaining === true && fourSec.amount === 0.5 && fourSec.retakeAdd == null,
    "a remaining clip adds the per-clip rate"
  );

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": { amount: 0.02, unit: "megapixel" } }, replicate: {} },
    budgetCap: null,
  });
  const megapixels = cost.estimateRenderAll(billingProject.id);
  const expectedMegapixels = round4(((samples(4) + samples(2)) / 1_000_000) * 0.02);
  assert(
    megapixels.billingUnit === "megapixel" && megapixels.total === expectedMegapixels,
    `megapixels use the still at 24 fps: ${megapixels.total} vs ${expectedMegapixels}`
  );
  assert(
    megapixels.shots?.every((line) => line.width === stillSize!.width && line.height === stillSize!.height),
    "each line records the still size"
  );

  storage.saveSettings({
    rates: { fal: { "fal-ai/test-model": { amount: 3, unit: "million-tokens" } }, replicate: {} },
  });
  const tokenEstimate = cost.estimateRenderAll(billingProject.id);
  const expectedTokens = round4(((samples(4) + samples(2)) / 1024 / 1_000_000) * 3);
  assert(
    tokenEstimate.billingUnit === "million-tokens" && tokenEstimate.total === expectedTokens,
    `video tokens are width × height × 24 × seconds ÷ 1024: ${tokenEstimate.total} vs ${expectedTokens}`
  );

  storage.saveSettings({
    rates: { fal: { "fal-ai/test-model": 0.25 }, replicate: {} },
    budgetCap: null,
  });
  const legacyUnit = storage.getSettings().rates.fal["fal-ai/test-model"];
  assert(legacyUnit === 0.25, "an older rate with no unit stays a per-second number");
  const legacyEstimate = cost.estimateRenderAll(billingProject.id);
  assert(legacyEstimate.billingUnit === "second", "a bare number is per second");
  assert(
    legacyEstimate.total === round4(legacyEstimate.seconds * 0.25),
    "legacy total is still seconds times the rate"
  );
  assert(legacyEstimate.seconds === 6, "both new shots are remaining");

  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const billingTake = render.renderShot(billingShot.id);
  assert(billingTake.ok && billingTake.jobs.length === 1, "mock take for the billing shot");
  if (billingTake.ok) await mock.runMockGenerate(billingTake.jobs[0].id);
  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": { amount: 0.4, unit: "clip" } }, replicate: {} },
    budgetCap: 0.3,
  });
  const mixedEstimate = cost.estimateRenderAll(billingProject.id);
  assert(mixedEstimate.remainingTotal === 0.8, "remaining takes add both clips on a new backend");
  assert(mixedEstimate.projectTotal === 0.8, "total prices every shot");
  const existingClip = mixedEstimate.shots?.find((line) => line.shotId === billingShot.id);
  const openShot = mixedEstimate.shots?.find((line) => line.shotId === billingExtra.id);
  assert(existingClip?.hasClip === true && existingClip.retakeAdd === 0.4, "a retake of the existing clip adds one clip");
  assert(openShot?.retakeAdd == null && openShot?.remaining === true, "a shot with no clip is only a remaining take");
  assert(mixedEstimate.retakeTotal === 0.4, "retake total counts only the existing clip");
  assert(mixedEstimate.overBudget, "the budget cap uses the billing-unit estimate");
  const blockedUnits = render.renderAll(billingProject.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!blockedUnits.ok && blockedUnits.overBudget, "budget cap blocks that estimate");
  assert(blockedUnits.cost?.total === mixedEstimate.total, "the block carries the same estimate");
  assert(
    storage.listJobs(billingProject.id).every((job) => job.provider !== "fal"),
    "the blocked billing-unit render did not call fal"
  );
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "billing-unit estimate did not need a key");

  const blind = storage.createProject("Blind still");
  storage.createShot({
    projectId: blind.id,
    prompt: "No file.",
    presetId: "slow-zoom-in",
    durationSec: 3,
    startImagePath: "uploads/missing-still.png",
  });
  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": { amount: 1, unit: "megapixel" } }, replicate: {} },
    budgetCap: null,
  });
  const unknownSize = cost.estimateRenderAll(blind.id);
  assert(unknownSize.unknown === true && unknownSize.total == null, "megapixels without a still size stay unknown");
  assert(unknownSize.label != null && !/\d/.test(unknownSize.label), "unknown size shows no number");

  const { NextRequest: SettingsRequest } = await import("next/server");
  const settingsRouteEarly = await import("../src/app/api/settings/route");
  const putTokens = await settingsRouteEarly.PUT(
    new SettingsRequest("http://127.0.0.1:3000/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rateUpdate: { provider: "fal", model: "fal-ai/test-model", perSecond: 1.25, unit: "million-tokens" },
      }),
    })
  );
  const tokenBody = await putTokens.json();
  assert(putTokens.status === 200, "a billing unit saves");
  assert(tokenBody.rates.fal["fal-ai/test-model"].unit === "million-tokens", "the saved unit is per 1M video tokens");
  assert(tokenBody.rates.fal["fal-ai/test-model"].amount === 1.25, "the saved amount is the typed rate");
  const putBadUnit = await settingsRouteEarly.PUT(
    new SettingsRequest("http://127.0.0.1:3000/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rateUpdate: { provider: "fal", model: "fal-ai/test-model", perSecond: 1, unit: "per-image" },
      }),
    })
  );
  assert(putBadUnit.status === 400, "an unknown billing unit is refused");
  const putSecond = await settingsRouteEarly.PUT(
    new SettingsRequest("http://127.0.0.1:3000/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        rateUpdate: { provider: "fal", model: "fal-ai/test-model", perSecond: 0.25, unit: "second" },
      }),
    })
  );
  const secondBody = await putSecond.json();
  assert(secondBody.rates.fal["fal-ai/test-model"] === 0.25, "per second stays a bare number");

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.25 }, replicate: {} },
    budgetCap: 1000,
  });

  const credits = await import("../src/lib/credits");
  const billing = await import("../src/lib/stripe-billing");
  const paypal = await import("../src/lib/paypal-billing");
  const pack = await import("../src/lib/pack");
  const { NextRequest } = await import("next/server");
  const checkoutRoute = await import("../src/app/api/credits/checkout/route");
  const webhookRoute = await import("../src/app/api/credits/webhook/route");
  const paypalCheckoutRoute = await import("../src/app/api/credits/paypal/checkout/route");
  const paypalReturnRoute = await import("../src/app/api/credits/paypal/return/route");
  const paypalWebhookRoute = await import("../src/app/api/credits/paypal/webhook/route");
  const settingsRoute = await import("../src/app/api/settings/route");
  const packRoute = await import("../src/app/api/pack/route");
  const workerRoute = await import("../src/app/api/projects/[id]/pack-worker/route");

  const phase = storage.createProject("Phase 1");
  storage.createShot({
    projectId: phase.id,
    prompt: "A quiet harbor.",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: shot.startImagePath,
  });
  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.25 }, replicate: {} },
    budgetCap: null,
  });
  assert(credits.hostedCreditsEnabled() === false, "stripe unset is not hosted mode");
  assert(credits.paypalCreditsEnabled() === false, "paypal unset is not a checkout");
  assert(paypal.paypalApiBase() === "https://api-m.sandbox.paypal.com", "paypal mode defaults to sandbox");
  const phase1 = render.renderAll(phase.id);
  assert(!phase1.ok && phase1.needsModelAck, "stripe unset still asks for the model");
  assert(!phase1.insufficientCredits, "stripe unset does not block on credits");
  assert(phase1.cost?.credits == null, "stripe unset leaves the Phase 1 cost shape");
  const offCheckout = await checkoutRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packId: "default" }),
    })
  );
  assert(offCheckout.status === 404, "checkout is hidden when Stripe is unset");
  const offHook = await webhookRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/webhook", { method: "POST", body: "{}" })
  );
  assert(offHook.status === 404, "webhook is hidden when Stripe is unset");
  const offPayPal = await paypalCheckoutRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/paypal/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packId: "default" }),
    })
  );
  assert(offPayPal.status === 404, "paypal checkout is hidden when PayPal is unset");
  const offPayPalHook = await paypalWebhookRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/paypal/webhook", { method: "POST", body: "{}" })
  );
  assert(offPayPalHook.status === 404, "paypal webhook is hidden when PayPal is unset");
  const phaseSettings = await (await settingsRoute.GET()).json();
  assert(phaseSettings.env.paypalCredits === false, "phase 1 settings hide PayPal");
  assert(phaseSettings.env.stripeCredits === false, "phase 1 settings hide Stripe");
  assert(phaseSettings.env.paypalPacks.length === 0, "phase 1 settings have no PayPal packs");
  const lockedPack = await packRoute.GET();
  const lockedBody = await lockedPack.json();
  assert(lockedPack.status === 200 && lockedBody.unlocked === false, "license unset keeps the pack locked");
  assert(lockedBody.workflowFile == null, "locked pack does not advertise the workflow");

  process.env.STRIPE_SECRET_KEY = "sk_test_placeholder";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_test_secret";
  process.env.STRIPE_PRICE_CREDITS = "price_test_pack";
  process.env.STRIPE_CREDITS_AMOUNT = "4";
  process.env.STRIPE_PRICE_CREDITS_STUDIO = "price_test_studio";
  process.env.STRIPE_CREDITS_STUDIO = "10";
  process.env.STAR_DUST_CREDITS_PER_SECOND = "1";
  assert(credits.hostedCreditsEnabled(), "secret plus a price turns hosted credits on");
  const publicPacks = credits.publicCreditPacks();
  assert(publicPacks.length === 2, "default pack and named pack");
  assert(!JSON.stringify(publicPacks).includes("price_"), "price ids stay off the public pack list");
  assert(credits.getCreditBalance() === 0, "balance starts at zero");

  const settingsOn = await (await settingsRoute.GET()).json();
  const settingsText = JSON.stringify(settingsOn);
  assert(settingsOn.env.hostedCredits === true, "settings report hosted credits");
  assert(settingsOn.env.stripeCredits === true, "settings report Stripe checkout");
  assert(settingsOn.env.paypalCredits === false, "Stripe alone does not show PayPal");
  assert(settingsOn.env.paypalPacks.length === 0, "Stripe alone has no PayPal packs");
  assert(settingsOn.env.creditBalance === 0, "settings report the balance");
  assert(settingsOn.env.packUnlocked === false, "settings do not unlock the pack");
  assert(!settingsText.includes("sk_test_placeholder"), "settings omit the Stripe secret");
  assert(!settingsText.includes("whsec_test_secret"), "settings omit the webhook secret");
  assert(!settingsText.includes("price_test_pack"), "settings omit price ids");

  const blocked = render.renderAll(phase.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!blocked.ok && blocked.insufficientCredits, "low balance blocks paid render all");
  assert(blocked.cost?.credits?.required === 4, "render all estimates one credit per second");
  assert(/not enough hosted credits/i.test(blocked.error), "block names the credit balance");
  assert(credits.getCreditBalance() === 0, "a blocked render does not spend credits");
  assert(storage.listJobs(phase.id).every((job) => job.provider !== "fal"), "blocked render queued nothing");

  const blockedShot = render.renderShot(storage.listShots(phase.id)[0].id, {
    acknowledgeModel: "fal-ai/test-model",
  });
  assert(!blockedShot.ok && blockedShot.insufficientCredits, "a single paid shot cannot bypass the balance");

  const Stripe = (await import("stripe")).default;
  function signedEvent(payload: string) {
    return Stripe.webhooks.generateTestHeaderString({ payload, secret: "whsec_test_secret" });
  }
  async function postWebhook(payload: string, signature: string) {
    return webhookRoute.POST(
      new NextRequest("http://127.0.0.1:3000/api/credits/webhook", {
        method: "POST",
        headers: { "stripe-signature": signature, "content-type": "application/json" },
        body: payload,
      })
    );
  }
  const grantPayload = JSON.stringify({
    id: "evt_test_grant",
    object: "event",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_grant",
        object: "checkout.session",
        mode: "payment",
        payment_status: "paid",
        metadata: { priceId: "price_test_pack", packId: "default", credits: "9999" },
      },
    },
  });
  const prevFetch = globalThis.fetch;
  let networkCalls = 0;
  globalThis.fetch = (async () => {
    networkCalls += 1;
    throw new Error("network disabled");
  }) as typeof fetch;
  try {
    const granted = await postWebhook(grantPayload, signedEvent(grantPayload));
    const grantedBody = await granted.json();
    assert(granted.status === 200 && grantedBody.granted === 4, "webhook grants the configured pack");
    assert(grantedBody.balance === 4, "webhook balance is the pack size, not metadata credits");
    assert(networkCalls === 0, "webhook grant does not call the network");
    const replay = await postWebhook(grantPayload, signedEvent(grantPayload));
    const replayBody = await replay.json();
    assert(replay.status === 200 && replayBody.duplicate === true && replayBody.granted === 0, "replay does not double-credit");
    assert(credits.getCreditBalance() === 4, "balance stays at one grant");

    const subscriptionPayload = JSON.stringify({
      id: "evt_test_sub",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_sub",
          object: "checkout.session",
          mode: "subscription",
          payment_status: "paid",
          metadata: { priceId: "price_test_pack", packId: "default" },
        },
      },
    });
    const sub = await postWebhook(subscriptionPayload, signedEvent(subscriptionPayload));
    const subBody = await sub.json();
    assert(sub.status === 200 && subBody.ignored === true, "subscriptions are not credited");
    assert(credits.getCreditBalance() === 4, "subscription left the balance alone");

    const bad = await postWebhook(grantPayload, "t=1,v1=deadbeef");
    assert(bad.status === 400, "bad signature is rejected");
    assert(credits.getCreditBalance() === 4, "bad signature did not grant credits");

    let sawPayment = false;
    billing.setCheckoutCreatorForTests(async (params) => {
      sawPayment = params.mode === "payment";
      assert(!("subscription" in params) && params.mode === "payment", "checkout is a one-time payment");
      assert(params.line_items[0]?.price === "price_test_pack", "checkout uses the configured price");
      return { id: "cs_test_local", url: "https://checkout.stripe.test/c/pay/cs_test_local" };
    });
    const session = await billing.createCreditCheckout({
      packId: "default",
      origin: "http://127.0.0.1:3000",
    });
    assert(sawPayment && session.url.startsWith("https://checkout.stripe.test/"), "checkout stays on the test creator");
    assert(networkCalls === 0, "checkout test did not call Stripe");
  } finally {
    globalThis.fetch = prevFetch;
    billing.setCheckoutCreatorForTests(null);
  }

  storage.saveSettings({ budgetCap: 0.01 });
  const beforeCapCredits = credits.getCreditBalance();
  const cappedCredits = render.renderAll(phase.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!cappedCredits.ok && cappedCredits.overBudget && !cappedCredits.insufficientCredits, "budget cap still blocks first");
  assert(credits.getCreditBalance() === beforeCapCredits, "budget cap does not spend credits");
  storage.saveSettings({ budgetCap: null });

  process.env.FAL_KEY = "test-not-a-real-key";
  const spent = render.renderAll(phase.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(spent.ok && spent.jobs.length === 1 && spent.jobs[0].provider === "fal", "funded render all queues");
  assert(credits.getCreditBalance() === 0, "render all spends the estimated credits");
  delete process.env.FAL_KEY;
  const skippedFunded = render.renderAll(phase.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(skippedFunded.ok && skippedFunded.jobs.length === 0, "an in-flight shot is not charged again");
  assert(credits.getCreditBalance() === 0, "skip did not change the balance");

  const failed = storage.createJob({
    projectId: phase.id,
    shotId: storage.listShots(phase.id)[0].id,
    prompt: "A quiet harbor.",
    presetId: "slow-zoom-in",
    provider: "fal",
    imagePath: shot.startImagePath!,
    modelName: "fal-ai/test-model",
    durationSec: 4,
    status: "failed",
  });
  const retried = render.retryFromJob(failed, { acknowledgeModel: "fal-ai/test-model" });
  assert(!retried.ok && retried.insufficientCredits, "retry cannot bypass an empty balance");

  const savedStripe = {
    secret: process.env.STRIPE_SECRET_KEY,
    webhook: process.env.STRIPE_WEBHOOK_SECRET,
    price: process.env.STRIPE_PRICE_CREDITS,
    studioPrice: process.env.STRIPE_PRICE_CREDITS_STUDIO,
  };
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.STRIPE_WEBHOOK_SECRET;
  delete process.env.STRIPE_PRICE_CREDITS;
  delete process.env.STRIPE_PRICE_CREDITS_STUDIO;
  process.env.PAYPAL_CLIENT_ID = "paypal_test_client";
  process.env.PAYPAL_CLIENT_SECRET = "paypal_test_secret";
  process.env.PAYPAL_MODE = "sandbox";
  process.env.PAYPAL_PACK_AMOUNT = "10.00";
  process.env.PAYPAL_CREDITS_AMOUNT = "4";
  process.env.PAYPAL_PACK_AMOUNT_STUDIO = "25";
  assert(credits.stripeCreditsEnabled() === false, "paypal-only leaves Stripe checkout off");
  assert(credits.paypalCreditsEnabled(), "client id, secret, and an amount turn PayPal on");
  assert(credits.hostedCreditsEnabled(), "paypal alone turns hosted credits on");
  assert(paypal.paypalApiBase() === "https://api-m.sandbox.paypal.com", "sandbox mode stays off the live API");
  const paypalPacks = credits.listPayPalPacks();
  assert(paypalPacks.length === 2, "default pack and named pack");
  assert(paypalPacks.find((item) => item.id === "default")?.credits === 4, "paypal default pack size");
  assert(
    paypalPacks.find((item) => item.id === "studio")?.credits === 10,
    "named paypal pack uses the Stripe credit size when PAYPAL_CREDITS_STUDIO is unset"
  );
  assert(!JSON.stringify(credits.publicPayPalPacks()).includes("paypal_test_secret"), "public packs omit the secret");
  const stripeOff = await checkoutRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/checkout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ packId: "default" }),
    })
  );
  assert(stripeOff.status === 404, "Stripe checkout stays hidden when only PayPal is set");
  const paypalHookOff = await paypalWebhookRoute.POST(
    new NextRequest("http://127.0.0.1:3000/api/credits/paypal/webhook", { method: "POST", body: "{}" })
  );
  assert(paypalHookOff.status === 404, "paypal webhook stays hidden without PAYPAL_WEBHOOK_ID");

  const paypalProject = storage.createProject("PayPal only");
  storage.createShot({
    projectId: paypalProject.id,
    prompt: "A quiet harbor.",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: shot.startImagePath,
  });
  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.25 }, replicate: {} },
    budgetCap: null,
  });
  const blockedPayPal = render.renderAll(paypalProject.id, { acknowledgeModel: "fal-ai/test-model" });
  assert(!blockedPayPal.ok && blockedPayPal.insufficientCredits, "paypal-only low balance blocks fal render all");
  assert(credits.getCreditBalance() === 0, "blocked paypal-mode render spent nothing");
  storage.saveSettings({ provider: "replicate", replicateModel: "stability-ai/stable-video-diffusion" });
  const blockedReplicate = render.renderAll(paypalProject.id, {
    acknowledgeModel: "stability-ai/stable-video-diffusion",
  });
  assert(
    !blockedReplicate.ok && blockedReplicate.insufficientCredits,
    "paypal-only low balance blocks replicate render all"
  );
  storage.saveSettings({ provider: "fal", falModel: "fal-ai/test-model" });

  function completedCapture(orderId: string) {
    return {
      orderId,
      status: "COMPLETED",
      packId: "default",
      amount: "10.00",
      currency: "USD",
    };
  }
  const paypalFetch = globalThis.fetch;
  let paypalNetwork = 0;
  globalThis.fetch = (async () => {
    paypalNetwork += 1;
    throw new Error("network disabled");
  }) as typeof fetch;
  try {
    paypal.setPayPalClientForTests({
      async createOrder(draft) {
        assert(draft.intent === "CAPTURE", "paypal order is a one-time capture");
        const body = paypal.buildPayPalOrderBody(draft);
        const text = JSON.stringify(body).toLowerCase();
        assert(body.intent === "CAPTURE", "paypal payload intent is CAPTURE");
        assert(!text.includes("subscription") && !text.includes("plan_id"), "paypal payload is not a subscription");
        assert(draft.amount === "10.00" && draft.credits === 4, "paypal checkout uses the configured pack");
        assert(draft.returnUrl.endsWith("/api/credits/paypal/return"), "capture returns to the server");
        return { id: "PAYPALORDER1", url: "https://www.sandbox.paypal.com/checkoutnow?token=PAYPALORDER1" };
      },
      async captureOrder(orderId) {
        return completedCapture(orderId);
      },
    });
    paypal.setPayPalWebhookVerifierForTests(async (raw, headers) => {
      if (headers.get("paypal-transmission-sig") !== "signed-test") return null;
      return JSON.parse(raw) as Record<string, unknown>;
    });
    const started = await paypalCheckoutRoute.POST(
      new NextRequest("http://127.0.0.1:3000/api/credits/paypal/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ packId: "default" }),
      })
    );
    const startedBody = await started.json();
    assert(started.status === 200 && startedBody.url.includes("sandbox.paypal.com"), "paypal checkout returns the approval url");
    assert(paypalNetwork === 0, "paypal checkout test did not call PayPal");

    const returned = await paypalReturnRoute.GET(
      new NextRequest("http://127.0.0.1:3000/api/credits/paypal/return?token=PAYPALORDER1")
    );
    assert(returned.status === 307 || returned.status === 302, "return route redirects after capture");
    assert(
      returned.headers.get("location")?.endsWith("/settings?credits=paypal"),
      "return route lands on the paypal balance note"
    );
    assert(credits.getCreditBalance() === 4, "mocked paypal capture grants the shared credit balance");
    const replay = await paypal.capturePayPalOrder("PAYPALORDER1");
    assert(replay.duplicate === true && replay.granted === 0, "paypal capture replay does not double-credit");
    assert(credits.getCreditBalance() === 4, "balance stays at one paypal grant");

    process.env.PAYPAL_WEBHOOK_ID = "WH-TEST";
    function captureEvent(orderId: string, amount = "10.00", eventType = "PAYMENT.CAPTURE.COMPLETED") {
      return JSON.stringify({
        event_type: eventType,
        resource: {
          id: `CAP-${orderId}`,
          status: "COMPLETED",
          custom_id: "default",
          amount: { currency_code: "USD", value: amount },
          supplementary_data: { related_ids: { order_id: orderId } },
        },
      });
    }
    async function postPayPalWebhook(payload: string, signature = "signed-test") {
      return paypalWebhookRoute.POST(
        new NextRequest("http://127.0.0.1:3000/api/credits/paypal/webhook", {
          method: "POST",
          headers: { "paypal-transmission-sig": signature, "content-type": "application/json" },
          body: payload,
        })
      );
    }
    const replayHook = await postPayPalWebhook(captureEvent("PAYPALORDER1"));
    const replayHookBody = await replayHook.json();
    assert(
      replayHook.status === 200 && replayHookBody.duplicate === true && replayHookBody.granted === 0,
      "paypal webhook replay does not double-credit"
    );
    const second = await postPayPalWebhook(captureEvent("PAYPALORDER2"));
    const secondBody = await second.json();
    assert(second.status === 200 && secondBody.granted === 4 && secondBody.balance === 8, "a second order grants once");
    const secondCapture = await paypal.capturePayPalOrder("PAYPALORDER2");
    assert(secondCapture.duplicate === true && credits.getCreditBalance() === 8, "capture after webhook does not double-credit");
    const mismatch = await postPayPalWebhook(captureEvent("PAYPALORDER3", "1.00"));
    const mismatchBody = await mismatch.json();
    assert(mismatch.status === 200 && mismatchBody.ignored === true, "amount mismatch is not credited");
    const subscription = await postPayPalWebhook(captureEvent("PAYPALORDER4", "10.00", "BILLING.SUBSCRIPTION.ACTIVATED"));
    const subscriptionBody = await subscription.json();
    assert(subscription.status === 200 && subscriptionBody.ignored === true, "paypal subscriptions are not credited");
    const badSig = await postPayPalWebhook(captureEvent("PAYPALORDER5"), "nope");
    assert(badSig.status === 400, "bad paypal signature is rejected");
    assert(credits.getCreditBalance() === 8, "rejected paypal events left the balance alone");
    assert(paypalNetwork === 0, "paypal webhook grant does not call the network");

    const paypalSettings = await (await settingsRoute.GET()).json();
    const paypalSettingsText = JSON.stringify(paypalSettings);
    assert(paypalSettings.env.paypalCredits === true, "settings show PayPal when it is configured");
    assert(paypalSettings.env.stripeCredits === false, "settings hide Stripe when it is unset");
    assert(paypalSettings.env.paypalPacks.length === 2, "settings list PayPal packs");
    assert(paypalSettings.env.creditPacks.length === 0, "settings list no Stripe packs");
    assert(!paypalSettingsText.includes("paypal_test_secret"), "settings omit the PayPal secret");
    assert(!paypalSettingsText.includes("paypal_test_client"), "settings omit the PayPal client id");

    process.env.PAYPAL_MODE = "live";
    assert(paypal.paypalApiBase() === "https://api-m.paypal.com", "live mode selects the live API host");
    process.env.PAYPAL_MODE = "sandbox";
    process.env.STRIPE_SECRET_KEY = savedStripe.secret;
    process.env.STRIPE_WEBHOOK_SECRET = savedStripe.webhook;
    process.env.STRIPE_PRICE_CREDITS = savedStripe.price;
    process.env.STRIPE_PRICE_CREDITS_STUDIO = savedStripe.studioPrice;
    assert(credits.stripeCreditsEnabled() && credits.paypalCreditsEnabled(), "stripe and paypal can both be on");
    const both = await (await settingsRoute.GET()).json();
    assert(both.env.stripeCredits === true && both.env.creditPacks.length === 2, "both-on settings keep Stripe packs");
    assert(both.env.paypalCredits === true && both.env.paypalPacks.length === 2, "both-on settings keep PayPal packs");
    assert(both.env.creditBalance === 8, "both providers share one balance");
    const spentBack = credits.deductCredits(8, "restore test balance");
    assert(spentBack.ok && credits.getCreditBalance() === 0, "test balance returns to zero");
  } finally {
    globalThis.fetch = paypalFetch;
    paypal.setPayPalClientForTests(null);
    paypal.setPayPalWebhookVerifierForTests(null);
    process.env.PAYPAL_MODE = "sandbox";
    delete process.env.PAYPAL_WEBHOOK_ID;
    if (savedStripe.secret) process.env.STRIPE_SECRET_KEY = savedStripe.secret;
    if (savedStripe.webhook) process.env.STRIPE_WEBHOOK_SECRET = savedStripe.webhook;
    if (savedStripe.price) process.env.STRIPE_PRICE_CREDITS = savedStripe.price;
    if (savedStripe.studioPrice) process.env.STRIPE_PRICE_CREDITS_STUDIO = savedStripe.studioPrice;
  }

  storage.saveSettings({ provider: "mock" });
  const offline = storage.createProject("Air gap");
  const offlineShot = storage.createShot({
    projectId: offline.id,
    prompt: "Lanterns along the pier.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: shot.startImagePath,
  });
  const fetchDuringMock = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("network disabled");
  }) as typeof fetch;
  try {
    const mocked = render.renderShot(offlineShot.id);
    assert(mocked.ok && mocked.jobs.length === 1 && mocked.jobs[0].provider === "mock", "license unset still renders Mock");
    await mock.runMockGenerate(mocked.jobs[0].id);
    assert(storage.getJob(mocked.jobs[0].id)?.status === "completed", "Mock finishes with no license and no Stripe call");
    const preview = render.previewAll(offline.id);
    assert(preview.ok && preview.jobs[0].provider === "mock", "preview stays free in hosted mode");
    assert(credits.getCreditBalance() === 0, "Mock did not spend credits");
    const lockedPlan = pack.workerPlan(offline.id);
    assert(!lockedPlan.ok && lockedPlan.unlocked === false, "unset license leaves the worker locked");
    const denied = await workerRoute.GET(new NextRequest("http://127.0.0.1:3000/"), { params: { id: offline.id } });
    assert(denied.status === 403, "pack worker route stays closed");
    process.env.STAR_DUST_LICENSE_KEY = "sd-pack-test";
    const opened = pack.workerPlan(offline.id);
    assert(opened.ok && opened.shots.length === 1 && opened.workflow === "pack-hold", "license unlocks the local plan");
    assert(pack.packHoldFileExists(), "pack workflow file is in the tree");
    assert(!JSON.stringify(opened).includes("sd-pack-test"), "worker plan does not echo the license key");
    const allowed = await workerRoute.GET(new NextRequest("http://127.0.0.1:3000/"), { params: { id: offline.id } });
    assert(allowed.status === 200, "pack worker route opens locally");
    delete process.env.STAR_DUST_LICENSE_KEY;
    const still = render.renderShot(offlineShot.id, { force: true });
    assert(still.ok && still.jobs[0].provider === "mock", "clearing the license leaves Mock working");
  } finally {
    globalThis.fetch = fetchDuringMock;
    delete process.env.STAR_DUST_LICENSE_KEY;
    delete process.env.FAL_KEY;
  }

  const { chainDepth, chainDepthLabel, chainDepthNote, CHAIN_DEPTH_SOFT, CHAIN_DEPTH_WARN } = await import(
    "../src/lib/chain-depth"
  );
  const link = (id: string, on: boolean) => ({ id, chainFromPrevious: on });
  assert(chainDepth([link("a", false)], "a") === 0, "depth 0 when the option is off");
  assert(chainDepth([link("a", false), link("b", true)], "b") === 1, "depth 1 when only this shot chains");
  assert(chainDepth([link("a", false), link("b", true)], "a") === 0, "an earlier shot with the option off stays 0");
  assert(chainDepth([link("a", true)], "a") === 1, "a first shot with the option on is depth 1 and still cannot chain");
  assert(chainDepth([link("a", false)], "missing") === 0, "a shot that is not in the list is depth 0");
  assert(chainDepth([], "a") === 0, "an empty list is depth 0");
  const broken = [
    link("a", true),
    link("b", false),
    link("c", true),
    link("d", true),
    link("e", true),
  ];
  assert(chainDepth(broken, "a") === 1, "an opening chain stops at the first shot");
  assert(chainDepth(broken, "b") === 0, "a shot with the option off is depth 0 even between chains");
  assert(chainDepth(broken, "c") === 1, "a chain restarts after a break");
  assert(chainDepth(broken, "d") === 2, "depth 2 counts this shot and one previous link");
  assert(chainDepth(broken, "e") === 3, "depth 3 is three unbroken links");
  const longChain = ["a", "b", "c", "d", "e", "f", "g"].map((id, index) => link(id, index > 0));
  assert(chainDepth(longChain, "a") === 0, "the unchained start of a long list is depth 0");
  assert(chainDepth(longChain, "b") === 1, "the first real link is depth 1");
  assert(chainDepth(longChain, "f") === 5, "depth 5");
  assert(chainDepth(longChain, "g") === 6, "depth keeps growing past 5");
  const allOn = ["a", "b", "c", "d", "e", "f"].map((id) => link(id, true));
  assert(chainDepth(allOn, "f") === 6, "a first shot with the option on still counts in the run");
  assert(chainDepthNote(0) === null && chainDepthNote(1) === null, "depth 0 and 1 have no extra note");
  assert(chainDepthNote(2) === CHAIN_DEPTH_SOFT && chainDepthNote(3) === CHAIN_DEPTH_SOFT, "depth 2–3 uses the short note");
  assert(chainDepthNote(4) === CHAIN_DEPTH_WARN && chainDepthNote(6) === CHAIN_DEPTH_WARN, "depth 4 and above warn");
  assert(chainDepthNote(Number.NaN) === null && chainDepthNote(Number.POSITIVE_INFINITY) === null, "a bad depth has no note");
  const notes = `${CHAIN_DEPTH_SOFT} ${CHAIN_DEPTH_WARN}`;
  assert(/drift/i.test(notes), "depth notes say identity and details drift");
  assert(/original still/i.test(CHAIN_DEPTH_WARN), "the warning points at the original still");
  assert(/Start from previous shot's last frame/i.test(CHAIN_DEPTH_WARN), "the warning names the checkbox");
  assert(
    !/character lock|face lock|locks the|will fix|fixes identity|lip-sync/i.test(notes),
    "depth notes do not claim a lock, a fix, or lip-sync"
  );
  assert(chainDepthLabel(4) === "Chain depth 4", "the depth label is plain");
  assert(CHAIN_DEPTH_SOFT.length < 180 && CHAIN_DEPTH_WARN.length < 280, "depth copy stays short");

  storage.saveSettings({ provider: "mock" });
  const continuity = storage.createProject("Continuity");
  const red = storage.saveUpload(continuity.id, "red.png", solidPng(dataDir, "red.png", "red"));
  const blue = storage.saveUpload(continuity.id, "blue.png", solidPng(dataDir, "blue.png", "blue"));
  const green = storage.saveUpload(continuity.id, "green.png", solidPng(dataDir, "green.png", "green"));
  const shotA = storage.createShot({
    projectId: continuity.id,
    prompt: "Red lanterns over the water.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: red,
  });
  const shotB = storage.createShot({
    projectId: continuity.id,
    prompt: "Continue directly from the last frame.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: blue,
    chainFromPrevious: true,
  });
  const shotC = storage.createShot({
    projectId: continuity.id,
    prompt: "Keep the same framing along the pier.",
    presetId: "slow-zoom-out",
    durationSec: 2,
    startImagePath: green,
    chainFromPrevious: true,
  });
  storage.updateProject(continuity.id, { seamMode: "crossfade", seamFadeSec: 0.5 });
  const listed = storage.listShots(continuity.id);
  assert(chainDepth(listed, shotA.id) === 0, "shot 1 of the mock chain is depth 0");
  assert(chainDepth(listed, shotB.id) === 1, "shot 2 of the mock chain is depth 1");
  assert(chainDepth(listed, shotC.id) === 2, "shot 3 of the mock chain is depth 2");
  assert(isRed(averageRgb(storage.resolveDataPath(red))), "red still is red");
  assert(isBlue(averageRgb(storage.resolveDataPath(blue))), "blue still is blue");

  const blockedChain = render.renderShot(shotB.id);
  assert(!blockedChain.ok, "chained shot does not render without the previous take");
  assert(
    blockedChain.ok === false &&
      blockedChain.error.includes("finished take") &&
      blockedChain.error.includes("Your still was not used"),
    `chain error names the missing take: ${blockedChain.ok ? "" : blockedChain.error}`
  );
  assert(storage.listJobs(continuity.id).length === 0, "missing previous take queued nothing");
  assert(storage.getShot(shotB.id)?.startImagePath === blue, "user still unchanged when chain cannot start");

  const chainedRun = render.renderAll(continuity.id);
  assert(chainedRun.ok && chainedRun.jobs.length === 3, "three chained shots queue together");
  const queuedB = chainedRun.ok ? chainedRun.jobs.find((job) => job.shotId === shotB.id) : undefined;
  const queuedC = chainedRun.ok ? chainedRun.jobs.find((job) => job.shotId === shotC.id) : undefined;
  assert(queuedB?.awaitPreviousFrame && queuedB.imagePath !== blue, "shot 2 waits and does not use its still");
  assert(queuedC?.awaitPreviousFrame && queuedC.imagePath !== green, "shot 3 waits and does not use its still");
  assert(/last frame/i.test(queuedB?.providerNote || ""), "job says it uses the last frame");
  assert(
    !/character lock|lip-sync|long-form/i.test(queuedB?.providerNote || ""),
    "chain note makes no character-lock, lip-sync, or long-form claim"
  );
  await providers.startJob(queuedC!.id);
  for (const id of [shotA.id, shotB.id, shotC.id]) {
    const done = storage
      .listJobs(continuity.id)
      .find((job) => job.shotId === id && job.kind !== "preview" && job.status === "completed" && job.outputPath);
    assert(done, `shot ${id} completed from the chained queue`);
  }
  const doneB = storage.listJobs(continuity.id).find((job) => job.shotId === shotB.id && job.status === "completed");
  const doneC = storage.listJobs(continuity.id).find((job) => job.shotId === shotC.id && job.status === "completed");
  assert(doneB?.imagePath && doneB.imagePath !== blue && doneB.imagePath.startsWith("uploads/"), "shot 2 start still is stored");
  assert(doneC?.imagePath && doneC.imagePath !== green, "shot 3 did not use the green still");
  const keptB = storage.getShot(shotB.id);
  const keptC = storage.getShot(shotC.id);
  assert(keptB?.startImagePath === blue && keptC?.startImagePath === green, "original stills stay on the shots");
  assert(keptB?.chainedStartImagePath === doneB?.imagePath, "chained frame is the shot's stored still");
  const chainedPng = storage.resolveDataPath(keptB!.chainedStartImagePath!);
  const header = fs.readFileSync(chainedPng).subarray(0, 4);
  assert(header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47, "chained still is a png");
  assert(isRed(averageRgb(chainedPng)), "extracted frame keeps the previous clip's colour");
  assert(isRed(firstFrameRgb(storage.resolveDataPath(doneB!.outputPath!))), "shot 2 clip starts from that frame");
  assert(isRed(firstFrameRgb(storage.resolveDataPath(doneC!.outputPath!))), "shot 3 continues from shot 2");

  const clipDurations = [shotA, shotB, shotC].map((item) => {
    const job = storage
      .listJobs(continuity.id)
      .find((entry) => entry.shotId === item.id && entry.status === "completed" && entry.outputPath);
    return mediaDuration(storage.resolveDataPath(job!.outputPath!));
  });
  const clipSum = clipDurations.reduce((sum, value) => sum + value, 0);
  const faded = await stitch.stitchProject(continuity.id);
  const fadedAbs = storage.resolveDataPath(faded.outputPath);
  assert(fs.statSync(fadedAbs).size > 1000, "crossfade stitch is a real mp4");
  assert(faded.seams.length === 2 && faded.seams.every((seam) => seam.mode === "crossfade" && seam.fadeSec === 0.5), "both joins crossfade 0.5s");
  assert(faded.seams.every((seam) => seam.droppedFrames === 0), "a crossfade does not drop a frame");
  const fadedDur = mediaDuration(fadedAbs);
  assert(Math.abs(faded.durationSec - fadedDur) < 0.05, "reported stitch duration matches ffprobe");
  assert(
    Math.abs(fadedDur - (clipSum - 1)) <= 0.4,
    `crossfade duration ${fadedDur} should be about ${clipSum - 1}`
  );

  storage.updateProject(continuity.id, { seamMode: "cut" });
  storage.updateShot(shotC.id, { seamMode: "crossfade", seamFadeSec: 0.5 });
  const oneJoin = await stitch.stitchProject(continuity.id);
  assert(oneJoin.seams[0]?.mode === "cut" && oneJoin.seams[1]?.mode === "crossfade", "per-join override");
  assert(oneJoin.seams[0]?.droppedFrames === 1 && oneJoin.seams[1]?.droppedFrames === 0, "only the chained hard cut drops a frame");
  assert(
    Math.abs(oneJoin.durationSec - (clipSum - 0.5)) <= 0.4,
    `one crossfade duration ${oneJoin.durationSec} should be about ${clipSum - 0.5}`
  );

  storage.updateShot(shotC.id, { seamMode: null, seamFadeSec: null });
  const hardCut = await stitch.stitchProject(continuity.id);
  assert(hardCut.seams.every((seam) => seam.mode === "cut" && seam.droppedFrames === 1), "chained hard cuts drop the repeated frame");
  assert(
    hardCut.durationSec < clipSum - 0.05 && hardCut.durationSec > clipSum - 0.2,
    `hard cut duration ${hardCut.durationSec} should be about two frames shorter than ${clipSum}`
  );
  assert(hardCut.durationSec > faded.durationSec + 0.6, "hard cut is longer than the two crossfades");

  const skippedChain = render.renderAll(continuity.id);
  const joinTrimIds = (skippedChain.ok ? skippedChain.jobs : []).map((job) => job.shotId).sort();
  assert(
    skippedChain.ok && JSON.stringify(joinTrimIds) === JSON.stringify([shotB.id, shotC.id].sort()),
    `a hard cut's start-frame trim is part of the key, so the chained shots render again, got ${joinTrimIds.join(",")}`
  );
  assert(
    skippedChain.ok && skippedChain.skipped.some((item) => item.shotId === shotA.id && item.reason === "Reused an existing clip. No new spend."),
    "the unchained shot is reused when the trim does not apply"
  );
  for (const job of skippedChain.ok ? skippedChain.jobs : []) await providers.startJob(job.id);

  storage.updateShot(shotB.id, { chainFromPrevious: false });
  const afterOff = storage.listShots(continuity.id);
  assert(chainDepth(afterOff, shotB.id) === 0, "turning chaining off sets that shot to depth 0");
  assert(chainDepth(afterOff, shotC.id) === 1, "the next shot's depth stops at the break");
  assert(storage.getShot(shotB.id)?.startImagePath === blue, "turning chaining off leaves the original still");
  assert(
    storage.getShot(shotB.id)?.chainedStartImagePath === keptB?.chainedStartImagePath,
    "turning chaining off leaves the extracted frame"
  );
  const unchained = render.renderShot(shotB.id, { force: true });
  assert(unchained.ok && unchained.jobs.length === 1, "turning chaining off queues the original still");
  assert(unchained.ok && unchained.jobs[0].imagePath === blue && !unchained.jobs[0].awaitPreviousFrame, "off uses the user's still");
  await providers.startJob(unchained.ok ? unchained.jobs[0].id : "");
  const blueTake = storage.getJob(unchained.ok ? unchained.jobs[0].id : "");
  assert(blueTake?.status === "completed" && blueTake.outputPath, "unchained take completed");
  assert(isBlue(firstFrameRgb(storage.resolveDataPath(blueTake!.outputPath!))), "unchained clip starts on the user's still");
  assert(storage.getShot(shotB.id)?.startImagePath === blue, "user still still present after turning chaining off");

  const chainUploadsBefore = fs.readdirSync(path.join(dataDir, "uploads", continuity.id)).length;
  const chainJobsBefore = storage.listJobs(continuity.id).length;
  const chainPrompt = storage.getShot(shotC.id)?.prompt;
  storage.updateShot(shotC.id, { prompt: "nude child" });
  const refusedChain = render.renderAll(continuity.id);
  assert(!refusedChain.ok && refusedChain.refused, "chaining still refuses sexual content involving a minor before queue");
  assert(storage.listJobs(continuity.id).length === chainJobsBefore, "refused chain stored no job");
  assert(
    fs.readdirSync(path.join(dataDir, "uploads", continuity.id)).length === chainUploadsBefore,
    "refused chain stored no image"
  );
  storage.updateShot(shotC.id, { prompt: chainPrompt });

  const { STYLE_BASE_HONESTY, effectivePrompt } = await import("../src/lib/types");
  assert(/text only — not a character lock/i.test(STYLE_BASE_HONESTY), "helper says this is text only, not a character lock");
  assert(/identity can still drift/i.test(STYLE_BASE_HONESTY), "helper says identity can still drift");
  assert(/does not lock a face/i.test(STYLE_BASE_HONESTY), "helper does not promise a face lock");
  assert(/lip-sync/i.test(STYLE_BASE_HONESTY) && /long film/i.test(STYLE_BASE_HONESTY), "helper names the limits on lip-sync and a long film");
  const actionA = "Slow push toward the lanterns.";
  const actionB = "Drift right along the pier.";
  assert(
    effectivePrompt("dusk harbor, ", "the tide slides.") === "dusk harbor, the tide slides.",
    "join trims a trailing comma"
  );
  assert(
    effectivePrompt("dusk harbor,", ", the tide slides.") === "dusk harbor, the tide slides.",
    "join drops a double comma"
  );
  assert(effectivePrompt("", actionA) === actionA, "empty style base keeps the shot prompt");
  assert(effectivePrompt("   ", actionA) === actionA, "blank style base keeps the shot prompt");
  assert(effectivePrompt(",,,", actionA) === actionA, "comma-only style base keeps the shot prompt");
  assert(effectivePrompt("warm light,", "") === "warm light", "dangling comma is dropped when the shot prompt is empty");
  assert(
    !safety.isDisallowedMinorSexualContent("soft nude lighting"),
    "style base alone is not a minor-sexual refusal"
  );
  assert(
    !safety.isDisallowedMinorSexualContent("a child walks the pier"),
    "shot action alone is not a minor-sexual refusal"
  );
  assert(
    safety.isDisallowedMinorSexualContent(effectivePrompt("soft nude lighting", "a child walks the pier")),
    "joined style base and shot action is refused"
  );

  const columns = storage.getDb().prepare("PRAGMA table_info(projects)").all() as { name: string }[];
  assert(columns.some((column) => column.name === "style_base"), "projects.style_base exists");
  assert(storage.getProject(SAMPLE_PROJECT_ID)?.styleBase === "", "harbor dusk leaves style base empty");

  const styled = storage.createProject("Style base");
  assert(storage.getProject(styled.id)?.styleBase === "", "new project style base is empty");
  const base = "Dusk harbor, warm lantern light, same wool coat";
  storage.updateProject(styled.id, { styleBase: `  ${base},  ` });
  assert(storage.getProject(styled.id)?.styleBase === `${base},`, "style base is stored trimmed");
  const styleA = storage.createShot({
    projectId: styled.id,
    prompt: actionA,
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: red,
  });
  const styleB = storage.createShot({
    projectId: styled.id,
    prompt: actionB,
    presetId: "pan-right",
    durationSec: 2,
    startImagePath: blue,
  });
  assert(storage.getShot(styleA.id)?.prompt === actionA, "shot prompt is not rewritten into the base");
  const joinedA = `${base}, ${actionA}`;
  const joinedB = `${base}, ${actionB}`;
  const styledTake = render.renderShot(styleA.id);
  assert(styledTake.ok && styledTake.jobs.length === 1, "style base take queued");
  assert(styledTake.ok && styledTake.jobs[0].prompt === joinedA, "take job stores the joined prompt");
  assert(styledTake.ok && styledTake.jobs[0].provider === "mock", "style base take uses Mock");
  await mock.runMockGenerate(styledTake.ok ? styledTake.jobs[0].id : "");
  const styledDone = storage.getJob(styledTake.ok ? styledTake.jobs[0].id : "");
  assert(styledDone?.status === "completed" && styledDone.outputPath, "style base Mock take rendered an mp4");
  assert(
    fs.statSync(storage.resolveDataPath(styledDone!.outputPath!)).size > 1000,
    "style base mp4 is a real file"
  );
  assert(storage.getShot(styleA.id)?.prompt === actionA, "completed take left the shot prompt as the action");

  const styledPreview = render.previewAll(styled.id);
  assert(styledPreview.ok && styledPreview.jobs.length === 2, "preview queues every shot");
  assert(
    styledPreview.ok &&
      styledPreview.jobs.find((job) => job.shotId === styleA.id)?.prompt === joinedA &&
      styledPreview.jobs.find((job) => job.shotId === styleB.id)?.prompt === joinedB,
    "preview jobs store the joined prompt"
  );
  for (const job of styledPreview.ok ? styledPreview.jobs : []) {
    await mock.runMockGenerate(job.id);
    const done = storage.getJob(job.id);
    assert(done?.status === "completed" && done.prompt === effectivePrompt(base + ",", storage.getShot(job.shotId!)!.prompt), "preview clip kept the joined prompt");
    assert(done?.outputPath && fs.statSync(storage.resolveDataPath(done.outputPath)).size > 1000, "preview mp4 with style base");
  }

  const matched = render.renderAll(styled.id);
  assert(matched.ok && matched.jobs.length === 1 && matched.jobs[0].shotId === styleB.id, "matching joined take is skipped");
  assert(matched.ok && matched.jobs[0].prompt === joinedB, "the shot that still needs a take gets the joined prompt");

  storage.updateProject(styled.id, { styleBase: "" });
  assert(storage.getProject(styled.id)?.styleBase === "", "style base can be cleared");
  const plain = render.renderShot(styleA.id, { force: true });
  assert(plain.ok && plain.jobs[0].prompt === actionA, "empty style base leaves the shot prompt unchanged on the job");
  await mock.runMockGenerate(plain.ok ? plain.jobs[0].id : "");
  assert(storage.getJob(plain.ok ? plain.jobs[0].id : "")?.status === "completed", "empty style base still renders Mock");

  const jobsBeforeStyleRefusal = storage.listJobs(styled.id).length;
  storage.updateProject(styled.id, { styleBase: "soft nude lighting" });
  storage.updateShot(styleB.id, { prompt: "a child walks the pier" });
  const refusedStyle = render.renderAll(styled.id);
  assert(!refusedStyle.ok && refusedStyle.refused, "joined style base and shot prompt is refused before queue");
  const refusedStylePreview = render.previewAll(styled.id);
  assert(!refusedStylePreview.ok && refusedStylePreview.refused, "preview refuses the joined prompt before queue");
  assert(storage.listJobs(styled.id).length === jobsBeforeStyleRefusal, "refused style base stored no job");

  const {
    clampChainFrameBack,
    frameIndexFromEnd,
    chainFramePhrase,
    SEAM_FRAME_HONESTY,
    FRAME_BACK_HONESTY,
    DROPPED_FRAME_NOTE,
    FRAME_BACK_SEAM_NOTE,
    clampChainTrimStartFrames,
    chainTrimFromDropDuplicate,
    projectChainTrimFromStored,
    shotChainTrimFromStored,
    startFrameTrimNote,
  } = await import("../src/lib/types");
  assert(clampChainFrameBack(0) === 0, "0 stays the last frame");
  assert(clampChainFrameBack(-4) === 0, "negative frame back clamps to 0");
  assert(clampChainFrameBack(12) === 12, "12 is the far end of the range");
  assert(clampChainFrameBack(13) === 12 && clampChainFrameBack(40) === 12, "past 12 clamps to 12");
  assert(clampChainFrameBack(1.6) === 2, "frame back rounds to the nearest frame");
  assert(clampChainFrameBack(Number.NaN) === 0, "NaN frame back falls back to 0");
  assert(clampChainFrameBack(Number.POSITIVE_INFINITY) === 0, "infinite frame back falls back to 0");
  assert(
    frameIndexFromEnd(48, 0).index === 47 && frameIndexFromEnd(48, 0).appliedBack === 0,
    "0 selects the last index"
  );
  assert(
    frameIndexFromEnd(48, 12).index === 35 && frameIndexFromEnd(48, 12).appliedBack === 12,
    "12 steps back twelve frames"
  );
  assert(
    frameIndexFromEnd(5, 12).index === 0 && frameIndexFromEnd(5, 12).appliedBack === 4,
    "a short clip cannot step past its first frame"
  );
  assert(frameIndexFromEnd(1, 3).appliedBack === 0, "a one-frame clip is the exact last frame");
  assert(frameIndexFromEnd(0, 0).appliedBack === 0, "an empty count does not invent a frame");
  assert(chainFramePhrase(0) === "last frame" && chainFramePhrase(4) === "frame 4 before the end", "frame phrases");

  const exactJoin = {
    seamMode: "cut" as const,
    chainFromPrevious: true,
    dropEnabled: true,
    previousJobId: "prev",
    chainedFromJobId: "prev",
    chainedFrameBack: 0 as number | null,
    takeUsedChainedStill: true,
  };
  assert(stitch.dropStartFramesForJoin(exactJoin) === 1, "chained exact hard cut drops one frame");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 1 }) === 1, "default trim 1 drops one start frame");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 3 }) === 3, "trim 3 drops 3 start frames");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 0 }) === 0, "trim 0 keeps every frame");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 4 }) === 4, "trim 4 is the far end of the range");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 9 }) === 4, "trim past 4 clamps to 4");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, seamMode: "crossfade" }) === 0, "crossfade does not drop");
  assert(
    stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 3, seamMode: "crossfade" }) === 0,
    "crossfade ignores trim"
  );
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, chainFromPrevious: false }) === 0, "unchained does not drop");
  assert(
    stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 3, chainFromPrevious: false }) === 0,
    "unchained ignores trim"
  );
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, dropEnabled: false }) === 0, "turning the drop off keeps both frames");
  assert(
    stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 3, dropEnabled: false }) === 3,
    "a numeric trim wins over the old boolean"
  );
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, chainedFrameBack: 4 }) === 0, "frame back 4 is not an exact duplicate");
  assert(
    stitch.dropStartFramesForJoin({ ...exactJoin, trimFrames: 3, chainedFrameBack: 2 }) === 0,
    "a stepped-back chain ignores trim"
  );
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, chainedFrameBack: null }) === 1, "an older last-frame extract still drops");
  assert(stitch.dropStartFramesForJoin({ ...exactJoin, chainedFromJobId: "other" }) === 0, "a different previous take is not dropped");
  assert(
    stitch.dropStartFramesForJoin({ ...exactJoin, takeUsedChainedStill: false }) === 0,
    "a take that did not use the chained still is not dropped"
  );
  assert(stitch.applyDropLimit(1, 1) === 0, "a single frame is not dropped");
  assert(stitch.applyDropLimit(1, 2) === 1, "two frames can lose the first");
  assert(stitch.applyDropLimit(3, 3) === 0, "trim cannot empty a 3-frame clip");
  assert(stitch.applyDropLimit(3, 4) === 3, "a 4-frame clip can lose 3 start frames");
  assert(stitch.applyDropLimit(4, 12) === 4, "trim of 4 stays 4 when the clip is longer");
  assert(stitch.applyDropLimit(0, 12) === 0, "trim 0 keeps the clip");
  assert(
    stitch.duplicateFrameDropEnabled({ dropDuplicateFrame: true }, { dropDuplicateFrame: null }) === true,
    "a shot with no override inherits the project drop"
  );
  assert(
    stitch.duplicateFrameDropEnabled({ dropDuplicateFrame: true }, { dropDuplicateFrame: false }) === false,
    "a shot can turn the drop off"
  );
  assert(
    stitch.duplicateFrameDropEnabled({ dropDuplicateFrame: false }, { dropDuplicateFrame: true }) === true,
    "a shot can turn the drop on"
  );
  assert(
    stitch.duplicateFrameDropEnabled({ dropDuplicateFrame: false }, {}) === false,
    "a shot inherits the project when the drop is off"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ dropDuplicateFrame: true }, {}) === 1,
    "old project true migrates to trim 1"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ dropDuplicateFrame: false }, {}) === 0,
    "old project false migrates to trim 0"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ chainTrimStartFrames: 3 }, { chainTrimStartFrames: null }) === 3,
    "a shot with no override inherits trim 3"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ chainTrimStartFrames: 3 }, { chainTrimStartFrames: 0 }) === 0,
    "a shot can keep every frame"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ chainTrimStartFrames: 0 }, { dropDuplicateFrame: true }) === 1,
    "an old shot boolean true still means trim 1"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ chainTrimStartFrames: 1 }, { dropDuplicateFrame: false }) === 0,
    "an old shot boolean false still means trim 0"
  );
  assert(
    stitch.resolveChainTrimStartFrames({ dropDuplicateFrame: false, chainTrimStartFrames: 4 }, {}) === 4,
    "numeric project trim wins over the old boolean"
  );
  assert(chainTrimFromDropDuplicate(true) === 1 && chainTrimFromDropDuplicate(false) === 0, "boolean migration is 1 or 0");
  assert(projectChainTrimFromStored(null, 0) === 0, "a project row with only drop false reads as trim 0");
  assert(projectChainTrimFromStored(null, 1) === 1, "a project row with only drop true reads as trim 1");
  assert(projectChainTrimFromStored(undefined, false) === 0, "a false boolean still reads when the trim column is missing");
  assert(projectChainTrimFromStored(3, 0) === 3, "a stored trim of 3 wins over the old boolean");
  assert(shotChainTrimFromStored(null, null) == null, "a shot row with both empty inherits");
  assert(
    shotChainTrimFromStored(null, 0) === 0 && shotChainTrimFromStored(null, 1) === 1,
    "a shot row still reads the old boolean"
  );
  assert(shotChainTrimFromStored(2, 0) === 2, "a stored shot trim wins over the old boolean");
  assert(clampChainTrimStartFrames(5) === 4 && clampChainTrimStartFrames(-2) === 0, "trim clamps to 0–4");
  assert(clampChainTrimStartFrames(Number.NaN) === 1, "a bad trim falls back to 1");

  const plainFilter = stitch.hardCutFilterComplex([0, 0]);
  assert(!plainFilter.includes("trim="), "unchained hard cut filter has no trim");
  assert(plainFilter.includes("concat=n=2:v=1:a=0[v]"), "unchained concat stays a plain concat");
  const dropFilter = stitch.hardCutFilterComplex([0, 1, 0]);
  assert(!dropFilter.split("[v0]")[0].includes("trim="), "the leading clip stays whole");
  assert(dropFilter.split("[v1]")[0].includes("trim=start_frame=1"), "the chained clip drops its first frame");
  assert(!dropFilter.split("[v2]")[0].split("[v1]")[1]?.includes("trim="), "an unchained later clip is not trimmed");
  const ffmpegArgs = stitch.hardCutArgs(["a.mp4", "b.mp4"], "out.mp4", [0, 1]);
  assert(ffmpegArgs[0] === "-y" && ffmpegArgs.includes("a.mp4") && ffmpegArgs.includes("b.mp4"), "ffmpeg args name the clips");
  assert(ffmpegArgs[ffmpegArgs.indexOf("-filter_complex") + 1] === stitch.hardCutFilterComplex([0, 1]), "ffmpeg args carry the drop filter");
  assert(stitch.hardCutFilterComplex([0, 3]).includes("trim=start_frame=3"), "a trim of 3 names start_frame=3");
  assert(stitch.pairCutFilter(3).includes("trim=start_frame=3"), "a pair cut can trim three start frames");
  assert(stitch.pairCutFilter(0) === "[0:v][1:v]concat=n=2:v=1:a=0[v]", "a cut with the drop off matches the old concat");
  assert(
    stitch.pairCutFilter(1) === "[1:v]trim=start_frame=1,setpts=PTS-STARTPTS[b];[0:v][b]concat=n=2:v=1:a=0[v]",
    "a mixed stitch trims only the incoming clip"
  );
  const fadeArgs = stitch.crossfadeFilter(0.5, 1.5);
  assert(
    fadeArgs === "[0:v][1:v]xfade=transition=fade:duration=0.500:offset=1.500,format=yuv420p[v]",
    "crossfade args are unchanged"
  );
  assert(!fadeArgs.includes("trim="), "crossfade filter does not drop a frame");

  const fourFrames = join.framesToFadeSec(4, 24);
  assert(fourFrames.frames === 4 && fourFrames.fadeSec === 0.167 && fourFrames.capped === false, "4 frames at 24 fps is 0.167s");
  const cappedFrames = join.framesToFadeSec(24, 16);
  assert(cappedFrames.capped && cappedFrames.fadeSec <= 1 && cappedFrames.frames === 16, "24 frames at 16 fps stays within 1s");
  assert(join.framesToFadeSec(0, 24).fadeSec === 0, "0 frames is no fade");
  assert(join.framesToFadeSec(40, 24).frames === 24, "frame count clamps to 24");
  const graph = join.buildJoinFilterGraph({
    durations: [2, 2],
    seams: [{ mode: "crossfade", fadeSec: 0.5, droppedFrames: 0 }],
    withAudio: false,
    fps: 24,
  });
  assert(graph === stitch.crossfadeFilter(0.5, 1.5), "a two-clip crossfade graph matches xfade");
  const audioGraph = join.buildJoinFilterGraph({
    durations: [2, 2],
    seams: [{ mode: "crossfade", fadeSec: 0.5, droppedFrames: 0 }],
    withAudio: true,
    fps: 24,
  });
  assert(audioGraph.includes("xfade=transition=fade:duration=0.500:offset=1.500"), "audio graph still crossfades video");
  assert(audioGraph.includes("acrossfade=d=0.500:c1=tri:c2=tri"), "audio graph crossfades audio");
  const mixedGraph = join.buildJoinFilterGraph({
    durations: [2, 2, 2],
    seams: [
      { mode: "cut", fadeSec: 0, droppedFrames: 1 },
      { mode: "crossfade", fadeSec: 0.5, droppedFrames: 0 },
    ],
    fps: 24,
  });
  assert(mixedGraph.includes("trim=start_frame=1"), "a mixed graph trims the hard cut");
  assert(mixedGraph.includes("concat=n=2:v=1:a=0"), "a mixed graph hard-cuts with concat");
  assert(/xfade=transition=fade:duration=0\.500:offset=/.test(mixedGraph), "a mixed graph crossfades the next boundary");
  const runtime = join.joinedRuntimeSec(
    [2, 2, 2],
    [
      { mode: "cut", fadeSec: 0, droppedFrames: 0 },
      { mode: "crossfade", fadeSec: 0.5, droppedFrames: 0 },
    ],
    24
  );
  assert(runtime.sumSec === 6 && runtime.overlapSec === 0.5 && runtime.joinedSec === 5.5, "one crossfade shortens the sum by its overlap");
  const named = join.joinOmissionWarning([
    { shotId: "a", position: 2, prompt: "Lanterns over the water", reason: "disabled" },
    { shotId: "b", position: 3, prompt: "No clip yet", reason: "no-clip" },
  ]);
  assert(
    named != null && named.includes('shot 2 "Lanterns over the water" (disabled)') && named.includes('shot 3 "No clip yet" (no rendered clip)'),
    "a join warning names the disabled shot and the shot with no clip"
  );

  storage.saveSettings({ provider: "mock" });
  const boundary = storage.createProject("Boundary fades");
  const fadeStillA = storage.saveUpload(boundary.id, "fade-a.png", solidPng(dataDir, "fade-a.png", "red"));
  const fadeStillB = storage.saveUpload(boundary.id, "fade-b.png", solidPng(dataDir, "fade-b.png", "blue"));
  const fadeA = storage.createShot({
    projectId: boundary.id,
    prompt: "Red pier at dusk.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: fadeStillA,
  });
  const fadeB = storage.createShot({
    projectId: boundary.id,
    prompt: "Blue water beside the pier.",
    presetId: "pan-right",
    durationSec: 1,
    startImagePath: fadeStillB,
  });
  storage.updateProject(boundary.id, { seamMode: "cut", seamFadeUnit: "frames", seamFadeFrames: 4 });
  storage.updateShot(fadeB.id, { seamMode: "crossfade", seamFadeUnit: "frames", seamFadeFrames: 4 });
  const keptBoundary = storage.getProject(boundary.id);
  const keptFade = storage.getShot(fadeB.id);
  assert(keptBoundary?.seamFadeUnit === "frames" && keptBoundary.seamFadeFrames === 4, "project frame fade is stored");
  assert(
    keptFade?.seamMode === "crossfade" && keptFade.seamFadeUnit === "frames" && keptFade.seamFadeFrames === 4,
    "shot frame fade is stored"
  );
  const fadeRun = render.renderAll(boundary.id);
  assert(fadeRun.ok && fadeRun.jobs.length === 2, "frame crossfade renders on mock with no API key");
  for (const job of fadeRun.ok ? fadeRun.jobs : []) await providers.startJob(job.id);
  const boundaryEstimate = cost.estimateRenderAll(boundary.id);
  assert(
    boundaryEstimate.joinOverlapSec != null &&
      boundaryEstimate.joinOverlapSec > 0.1 &&
      boundaryEstimate.joinOverlapSec < 0.25 &&
      /bills each clip/i.test(boundaryEstimate.joinNote ?? ""),
    `cost note stays on the clips while the join overlaps, got ${boundaryEstimate.joinNote}`
  );
  const fadedBoundary = await stitch.stitchProject(boundary.id);
  assert(fadedBoundary.warning == null, "a complete list has no join warning");
  assert(
    fadedBoundary.seams[0]?.mode === "crossfade" && fadedBoundary.seams[0]?.frames === 4,
    `boundary is a 4-frame crossfade, got ${fadedBoundary.seams[0]?.mode} frames ${fadedBoundary.seams[0]?.frames}`
  );
  const fadedBoundaryAbs = storage.resolveDataPath(fadedBoundary.outputPath);
  assert(fs.statSync(fadedBoundaryAbs).size > 1000, "4-frame crossfade stitch is an mp4");
  const boundaryDur = mediaDuration(fadedBoundaryAbs);
  const boundaryClipSum = [fadeA, fadeB]
    .map((shot) => {
      const job = storage
        .listJobs(boundary.id)
        .find((entry) => entry.shotId === shot.id && entry.status === "completed" && entry.outputPath);
      return mediaDuration(storage.resolveDataPath(job!.outputPath!));
    })
    .reduce((sum, value) => sum + value, 0);
  assert(Math.abs(fadedBoundary.durationSec - boundaryDur) < 0.05, "reported frame-fade duration matches ffprobe");
  assert(
    fadedBoundary.overlapSec > 0.1 && boundaryDur < boundaryClipSum - 0.1,
    `4-frame crossfade should shorten ${boundaryClipSum}s, got ${boundaryDur}s overlap ${fadedBoundary.overlapSec}`
  );

  storage.updateShot(fadeB.id, { enabled: false });
  const missingFade = storage.createShot({
    projectId: boundary.id,
    prompt: "Lantern that was never rendered.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: fadeStillA,
  });
  const warnedBoundary = await stitch.stitchProject(boundary.id);
  assert(
    warnedBoundary.includedShotIds.length === 1 && warnedBoundary.includedShotIds[0] === fadeA.id,
    "disabled and missing shots stay out of the mp4"
  );
  assert(
    warnedBoundary.warning != null &&
      warnedBoundary.warning.includes("Blue water beside the pier") &&
      warnedBoundary.warning.includes("disabled") &&
      warnedBoundary.warning.includes("Lantern that was never rendered") &&
      warnedBoundary.warning.includes("no rendered clip"),
    `warning names both shots, got ${warnedBoundary.warning}`
  );
  assert(
    !warnedBoundary.includedShotIds.includes(fadeB.id) && !warnedBoundary.includedShotIds.includes(missingFade.id),
    "the warning is not a silent drop"
  );

  assert(/repeated frame/i.test(SEAM_FRAME_HONESTY), "copy says this removes a repeated frame");
  assert(/does not fix identity or detail drift/i.test(SEAM_FRAME_HONESTY), "copy says drift is not fixed");
  assert(/crossfade/i.test(SEAM_FRAME_HONESTY), "copy says a crossfade is left as-is");
  assert(/not chained/i.test(SEAM_FRAME_HONESTY), "copy says an unchained shot is left as-is");
  assert(/lip-sync/i.test(SEAM_FRAME_HONESTY) && /long film/i.test(SEAM_FRAME_HONESTY), "copy names lip-sync and a long film as out of scope");
  assert(
    !/character lock|will fix|fixes identity/i.test(`${SEAM_FRAME_HONESTY} ${FRAME_BACK_HONESTY} ${DROPPED_FRAME_NOTE}`),
    "copy does not claim a lock or a fix"
  );
  assert(/exact last frame/i.test(FRAME_BACK_HONESTY), "frame-back copy says the drop is only for the exact last frame");
  assert(/leaves the previous take whole/i.test(FRAME_BACK_HONESTY), "frame-back copy says the previous take is not trimmed");
  assert(/nothing was dropped/i.test(FRAME_BACK_SEAM_NOTE), "the seam note says a stepped-back join drops nothing");
  assert(/trim 0.4 frames/i.test(SEAM_FRAME_HONESTY), "copy names the 0–4 trim");
  assert(/default is 1/i.test(SEAM_FRAME_HONESTY), "copy says the default trim is 1");
  assert(/re-enact/i.test(SEAM_FRAME_HONESTY), "copy says the trim softens a re-enacted freeze");
  assert(/identity continuous/i.test(SEAM_FRAME_HONESTY), "copy says identity is not kept continuous");
  assert(/stepping back/i.test(SEAM_FRAME_HONESTY), "copy says a stepped-back start is left as-is");
  assert(startFrameTrimNote(1) === DROPPED_FRAME_NOTE, "a one-frame trim keeps the repeated-frame note");
  assert(/Trimmed 3 start frames/i.test(startFrameTrimNote(3)), "a trim of 3 is named in the seam note");
  assert(
    !/character lock|will fix|fixes identity/i.test(startFrameTrimNote(3)),
    "the longer trim note does not claim a lock or a fix"
  );

  const seamProject = storage.createProject("Seam frames");
  assert(storage.getProject(seamProject.id)?.dropDuplicateFrame === true, "a new project drops the repeated frame");
  assert(storage.getProject(seamProject.id)?.chainTrimStartFrames === 1, "a new project trims 1 start frame");
  const still = storage.saveUpload(seamProject.id, "still.png", solidPng(dataDir, "seam-still.png", "gray"));
  const shotPrev = storage.createShot({
    projectId: seamProject.id,
    prompt: "Opening shot.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: still,
  });
  const shotNext = storage.createShot({
    projectId: seamProject.id,
    prompt: "Chained shot.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: still,
    chainFromPrevious: true,
  });
  assert(storage.getShot(shotNext.id)?.chainFrameBack === 0, "frame back defaults to 0");
  storage.updateShot(shotNext.id, { chainFrameBack: 99 });
  assert(storage.getShot(shotNext.id)?.chainFrameBack === 12, "stored frame back clamps to 12");
  storage.updateShot(shotNext.id, { chainFrameBack: -3 });
  assert(storage.getShot(shotNext.id)?.chainFrameBack === 0, "stored negative frame back clamps to 0");
  storage.updateProject(seamProject.id, { dropDuplicateFrame: false });
  assert(storage.getProject(seamProject.id)?.dropDuplicateFrame === false, "the project can keep both frames");
  assert(storage.getProject(seamProject.id)?.chainTrimStartFrames === 0, "writing the old false boolean stores trim 0");
  storage.updateShot(shotNext.id, { dropDuplicateFrame: false });
  assert(storage.getShot(shotNext.id)?.dropDuplicateFrame === false, "a shot can keep both frames");
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames === 0, "writing the old shot false boolean stores trim 0");
  storage.updateShot(shotNext.id, { dropDuplicateFrame: null });
  assert(storage.getShot(shotNext.id)?.dropDuplicateFrame == null, "a shot can inherit the project again");
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames == null, "clearing the old shot boolean inherits again");
  storage.updateProject(seamProject.id, { chainTrimStartFrames: 3 });
  assert(storage.getProject(seamProject.id)?.chainTrimStartFrames === 3, "the project can trim 3 start frames");
  assert(storage.getProject(seamProject.id)?.dropDuplicateFrame === true, "trim above 0 still reads as the old drop-on flag");
  storage.updateProject(seamProject.id, { chainTrimStartFrames: 9 });
  assert(storage.getProject(seamProject.id)?.chainTrimStartFrames === 4, "stored project trim clamps to 4");
  storage.updateShot(shotNext.id, { chainTrimStartFrames: 2 });
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames === 2, "a shot can trim 2 start frames");
  storage.updateShot(shotNext.id, { chainTrimStartFrames: null });
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames == null, "a shot can inherit the project trim again");
  storage.updateProject(seamProject.id, { dropDuplicateFrame: true, seamMode: "cut" });
  assert(storage.getProject(seamProject.id)?.chainTrimStartFrames === 1, "writing the old true boolean stores trim 1");

  const clipA = storage.absoluteOutputPath(seamProject.id, "clip-a.mp4");
  concatColors(clipA.abs, [
    { color: "black", frames: 8 },
    { color: "blue", frames: 1 },
    { color: "black", frames: 2 },
    { color: "red", frames: 1 },
  ]);
  assert(frameCountOf(clipA.abs) === 12, `clip A should be 12 frames, got ${frameCountOf(clipA.abs)}`);
  assert(isRed(frameRgbAt(clipA.abs, 11)), "the last frame of clip A is red");
  assert(isBlue(frameRgbAt(clipA.abs, 8)), "the frame three back from the end of clip A is blue");
  const jobA = storage.createJob({
    projectId: seamProject.id,
    shotId: shotPrev.id,
    prompt: "Opening shot.",
    presetId: "slow-zoom-in",
    provider: "mock",
    status: "completed",
    imagePath: still,
    durationSec: 1,
  });
  storage.updateJob(jobA.id, { status: "completed", outputPath: clipA.rel, progress: 100 });

  const continuityLib = await import("../src/lib/continuity");
  const queueExtract = () =>
    storage.createJob({
      projectId: seamProject.id,
      shotId: shotNext.id,
      prompt: "Chained shot.",
      presetId: "slow-zoom-in",
      provider: "mock",
      status: "queued",
      imagePath: continuityLib.CHAIN_PENDING_IMAGE,
      awaitPreviousFrame: true,
      durationSec: 1,
    });
  storage.updateShot(shotNext.id, { chainFrameBack: 0, chainFromPrevious: true });
  const exactJob = queueExtract();
  assert(await continuityLib.resolveJobChain(exactJob.id), "extract of the last frame succeeded with no API key");
  const exactShot = storage.getShot(shotNext.id);
  const exactStill = exactShot?.chainedStartImagePath;
  assert(exactShot?.chainedFrameBack === 0 && exactShot.chainedFrameRequest === 0, "exact extract records 0 frames back");
  assert(exactStill && isRed(averageRgb(storage.resolveDataPath(exactStill))), "the stored still is the red last frame");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "frame extract did not need a provider key");
  storage.updateJob(exactJob.id, { status: "cancelled" });

  storage.updateShot(shotNext.id, { chainFrameBack: 3 });
  assert(continuityLib.startImageForMatch(storage.getShot(shotNext.id)!) === "", "a new frame-back does not reuse the old still");
  const noted = render.renderShot(shotNext.id);
  assert(noted.ok && noted.jobs.length === 1 && noted.jobs[0].provider === "mock", "frame back still renders on Mock with no API key");
  assert(noted.ok && noted.jobs[0].awaitPreviousFrame, "the new frame is extracted before the provider runs");
  assert(
    noted.ok && /frame 3 before the end/i.test(noted.jobs[0].providerNote || ""),
    "the note names the earlier frame"
  );
  assert(
    noted.ok && /drift/i.test(noted.jobs[0].providerNote || "") && !/start still is the last frame/i.test(noted.jobs[0].providerNote || ""),
    "the note does not pretend an earlier frame is the last frame"
  );
  const backJob = noted.ok ? noted.jobs[0] : queueExtract();
  assert(await continuityLib.resolveJobChain(backJob.id), "extract three frames back succeeded");
  const backShot = storage.getShot(shotNext.id);
  const blueStill = backShot?.chainedStartImagePath;
  assert(backShot?.chainedFrameBack === 3 && backShot.chainedFrameRequest === 3, "three frames back is what was stored");
  assert(blueStill && isBlue(averageRgb(storage.resolveDataPath(blueStill))), "the still is the blue frame, not the red last frame");
  assert(blueStill !== exactStill, "a different frame is a different still");
  storage.updateJob(backJob.id, { status: "cancelled" });

  storage.updateShot(shotNext.id, { chainFrameBack: 12 });
  const farJob = queueExtract();
  assert(await continuityLib.resolveJobChain(farJob.id), "extract twelve frames back succeeded");
  const farShot = storage.getShot(shotNext.id);
  assert(
    farShot?.chainedFrameRequest === 12 && farShot.chainedFrameBack === 11,
    `twelve frames back on a 12-frame clip lands on the first frame, got request ${farShot?.chainedFrameRequest} applied ${farShot?.chainedFrameBack}`
  );
  assert(
    stitch.dropStartFramesForJoin({
      seamMode: "cut",
      chainFromPrevious: true,
      trimFrames: 4,
      previousJobId: jobA.id,
      chainedFromJobId: farShot?.chainedFromJobId,
      chainedFrameBack: farShot?.chainedFrameBack,
      takeUsedChainedStill: true,
    }) === 0,
    "stepping back means the seam frames are not the same, so nothing is dropped"
  );

  const clipRed = storage.absoluteOutputPath(seamProject.id, "clip-b-red.mp4");
  const clipBlue = storage.absoluteOutputPath(seamProject.id, "clip-b-blue.mp4");
  concatColors(clipRed.abs, [
    { color: "red", frames: 1 },
    { color: "green", frames: 11 },
  ]);
  concatColors(clipBlue.abs, [
    { color: "blue", frames: 1 },
    { color: "green", frames: 11 },
  ]);
  const jobB = storage.createJob({
    projectId: seamProject.id,
    shotId: shotNext.id,
    prompt: "Chained shot.",
    presetId: "slow-zoom-in",
    provider: "mock",
    status: "completed",
    imagePath: exactStill!,
    durationSec: 1,
  });
  storage.updateJob(jobB.id, { status: "completed", outputPath: clipRed.rel, progress: 100, imagePath: exactStill });
  storage.selectTake(shotNext.id, jobB.id);
  storage.updateShot(shotNext.id, {
    chainFromPrevious: true,
    chainFrameBack: 0,
    chainedStartImagePath: exactStill,
    chainedFromJobId: jobA.id,
    chainedFrameBack: 0,
    chainedFrameRequest: 0,
    dropDuplicateFrame: null,
    seamMode: null,
  });

  const droppedCut = await stitch.stitchProject(seamProject.id);
  assert(fs.statSync(storage.resolveDataPath(droppedCut.outputPath)).size > 1000, "chained hard cut stitch is an mp4");
  assert(droppedCut.seams.length === 1 && droppedCut.seams[0].mode === "cut" && droppedCut.seams[0].droppedFrames === 1, "the chained cut drops one frame");
  assert(droppedCut.seams[0].note === DROPPED_FRAME_NOTE, "the seam note says the repeated frame was dropped and drift is not fixed");
  const droppedAbs = storage.resolveDataPath(droppedCut.outputPath);
  assert(frameCountOf(droppedAbs) === 23, `dropped stitch should be 23 frames, got ${frameCountOf(droppedAbs)}`);
  const around = [10, 11, 12, 13].map((index) => ({ index, ...frameRgbAt(droppedAbs, index) }));
  const greenish = (color: { r: number; g: number; b: number }) => color.g > 100 && color.r < 40 && color.b < 40;
  assert(
    isRed(around[1]),
    `the shared frame still plays once, as the end of the first clip; nearby ${JSON.stringify(around)}`
  );
  assert(
    greenish(around[2]) && !isRed(around[2]),
    `the next frame is the second frame of the next clip, not a second red; nearby ${JSON.stringify(around)}`
  );

  storage.updateProject(seamProject.id, { chainTrimStartFrames: 3 });
  const trim3Cut = await stitch.stitchProject(seamProject.id);
  assert(trim3Cut.seams[0]?.mode === "cut" && trim3Cut.seams[0]?.droppedFrames === 3, "trim 3 drops 3 start frames");
  assert(trim3Cut.seams[0]?.note === startFrameTrimNote(3), "the seam note names the three-frame trim");
  const trim3Abs = storage.resolveDataPath(trim3Cut.outputPath);
  assert(frameCountOf(trim3Abs) === 21, `trim 3 should leave 21 frames, got ${frameCountOf(trim3Abs)}`);
  assert(isRed(frameRgbAt(trim3Abs, 11)), "trim 3 still keeps the previous take's last frame");
  assert(
    greenish(frameRgbAt(trim3Abs, 12)) && !isRed(frameRgbAt(trim3Abs, 12)),
    "trim 3 removes the re-enacted red frame and the next two frames"
  );

  storage.updateProject(seamProject.id, { chainTrimStartFrames: 0 });
  const trim0Cut = await stitch.stitchProject(seamProject.id);
  assert(trim0Cut.seams[0]?.droppedFrames === 0 && trim0Cut.seams[0]?.mode === "cut", "trim 0 keeps every frame");
  assert(frameCountOf(storage.resolveDataPath(trim0Cut.outputPath)) === 24, "trim 0 stitch keeps 24 frames");

  storage.updateProject(seamProject.id, { dropDuplicateFrame: false });
  const keptCut = await stitch.stitchProject(seamProject.id);
  assert(keptCut.seams[0]?.droppedFrames === 0 && keptCut.seams[0]?.mode === "cut", "the project can keep the repeated frame");
  const keptAbs = storage.resolveDataPath(keptCut.outputPath);
  assert(frameCountOf(keptAbs) === 24, `keeping both frames should be 24 frames, got ${frameCountOf(keptAbs)}`);
  assert(isRed(frameRgbAt(keptAbs, 11)) && isRed(frameRgbAt(keptAbs, 12)), "with the drop off the red frame plays twice");

  storage.updateProject(seamProject.id, { chainTrimStartFrames: 0 });
  storage.updateShot(shotNext.id, { chainTrimStartFrames: 3 });
  const shotOverride = await stitch.stitchProject(seamProject.id);
  assert(shotOverride.seams[0]?.droppedFrames === 3, "a shot can override the project and trim 3");
  assert(
    frameCountOf(storage.resolveDataPath(shotOverride.outputPath)) === 21,
    "a shot trim of 3 leaves 21 frames"
  );

  storage.updateProject(seamProject.id, { chainTrimStartFrames: 3, seamMode: "cut" });
  storage.updateShot(shotNext.id, {
    dropDuplicateFrame: null,
    chainFrameBack: 3,
    chainedFrameBack: 3,
    chainedFrameRequest: 3,
    chainedStartImagePath: blueStill,
    chainedFromJobId: jobA.id,
    chainFromPrevious: true,
  });
  storage.updateJob(jobB.id, { imagePath: blueStill, outputPath: clipBlue.rel });
  const offsetCut = await stitch.stitchProject(seamProject.id);
  assert(offsetCut.seams[0]?.mode === "cut" && offsetCut.seams[0]?.droppedFrames === 0, "frame back does not drop a frame");
  assert(offsetCut.seams[0]?.note === FRAME_BACK_SEAM_NOTE, "the seam says the frames differ so nothing was dropped");
  const offsetAbs = storage.resolveDataPath(offsetCut.outputPath);
  assert(frameCountOf(offsetAbs) === 24, `a stepped-back cut should keep 24 frames, got ${frameCountOf(offsetAbs)}`);
  assert(isRed(frameRgbAt(offsetAbs, 11)), "the previous take still ends on its last frame");
  assert(isBlue(frameRgbAt(offsetAbs, 12)), "the next take starts on the earlier frame, which is not a copy of that last frame");

  storage.updateProject(seamProject.id, { seamMode: "crossfade", seamFadeSec: 0.25 });
  const offsetFade = await stitch.stitchProject(seamProject.id);
  assert(
    offsetFade.seams[0]?.mode === "crossfade" &&
      offsetFade.seams[0]?.droppedFrames === 0 &&
      offsetFade.seams[0]?.fadeSec === 0.25,
    `a crossfade of a chained shot is unchanged, got ${offsetFade.seams[0]?.mode} drop ${offsetFade.seams[0]?.droppedFrames} fade ${offsetFade.seams[0]?.fadeSec} note ${offsetFade.seams[0]?.note ?? ""}`
  );

  storage.updateProject(seamProject.id, { seamMode: "cut", chainTrimStartFrames: 4 });
  storage.updateShot(shotNext.id, { chainFromPrevious: false, seamMode: null, chainTrimStartFrames: null });
  storage.updateJob(jobB.id, { imagePath: exactStill, outputPath: clipRed.rel });
  const unchainedCut = await stitch.stitchProject(seamProject.id);
  assert(unchainedCut.seams[0]?.mode === "cut" && unchainedCut.seams[0]?.droppedFrames === 0, "an unchained hard cut does not drop a frame");
  const unchainedAbs = storage.resolveDataPath(unchainedCut.outputPath);
  assert(frameCountOf(unchainedAbs) === 24, `an unchained cut should keep 24 frames, got ${frameCountOf(unchainedAbs)}`);
  assert(
    isRed(frameRgbAt(unchainedAbs, 11)) && isRed(frameRgbAt(unchainedAbs, 12)),
    "matching pixels are not enough; an unchained join keeps both frames"
  );

  storage.updateProject(seamProject.id, { seamMode: "crossfade", seamFadeSec: 0.25, chainTrimStartFrames: 4 });
  storage.updateShot(shotNext.id, {
    chainFromPrevious: true,
    seamMode: null,
    chainFrameBack: 0,
    chainedFrameBack: 0,
    chainedFrameRequest: 0,
    chainedStartImagePath: exactStill,
    chainedFromJobId: jobA.id,
    chainTrimStartFrames: null,
  });
  storage.updateJob(jobB.id, { imagePath: exactStill, outputPath: clipRed.rel });
  const fadeIgnoresTrim = await stitch.stitchProject(seamProject.id);
  assert(
    fadeIgnoresTrim.seams[0]?.mode === "crossfade" && fadeIgnoresTrim.seams[0]?.droppedFrames === 0,
    `a crossfade ignores a trim of 4, got ${fadeIgnoresTrim.seams[0]?.mode} drop ${fadeIgnoresTrim.seams[0]?.droppedFrames}`
  );

  const clipShort = storage.absoluteOutputPath(seamProject.id, "clip-short.mp4");
  concatColors(clipShort.abs, [
    { color: "red", frames: 1 },
    { color: "green", frames: 1 },
  ]);
  storage.updateProject(seamProject.id, { seamMode: "cut", chainTrimStartFrames: 4 });
  storage.updateJob(jobB.id, { imagePath: exactStill, outputPath: clipShort.rel });
  const cappedTrim = await stitch.stitchProject(seamProject.id);
  assert(cappedTrim.seams[0]?.mode === "cut" && cappedTrim.seams[0]?.droppedFrames === 0, "trim is capped so a short clip is not emptied");
  assert(/too short/i.test(cappedTrim.seams[0]?.note || ""), "the seam says the clip was too short to trim");
  const cappedAbs = storage.resolveDataPath(cappedTrim.outputPath);
  assert(frameCountOf(cappedAbs) === 14, `a capped trim should keep 14 frames, got ${frameCountOf(cappedAbs)}`);

  const liveDb = storage.getDb();
  liveDb.prepare("UPDATE shots SET chain_trim_start_frames = NULL, drop_duplicate_frame = 0 WHERE id = ?").run(shotNext.id);
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames === 0, "a null trim column still reads drop false as 0");
  liveDb.prepare("UPDATE shots SET chain_trim_start_frames = NULL, drop_duplicate_frame = 1 WHERE id = ?").run(shotNext.id);
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames === 1, "a null trim column still reads drop true as 1");
  liveDb.prepare("UPDATE shots SET chain_trim_start_frames = NULL, drop_duplicate_frame = NULL WHERE id = ?").run(shotNext.id);
  assert(storage.getShot(shotNext.id)?.chainTrimStartFrames == null, "both empty columns still inherit");

  const savedData = process.env.STAR_DUST_DATA;
  const holder = globalThis as typeof globalThis & { starDustDb?: { close: () => void } };
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "star-dust-legacy-"));
  try {
    holder.starDustDb?.close();
    delete holder.starDustDb;
    const Database = (await import("better-sqlite3")).default;
    const legacy = new Database(path.join(legacyDir, "star-dust.sqlite"));
    legacy.exec(`
      CREATE TABLE projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL DEFAULT '',
        character_sheet_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        seam_mode TEXT NOT NULL DEFAULT 'cut',
        seam_fade_sec REAL NOT NULL DEFAULT 0.5,
        style_base TEXT NOT NULL DEFAULT '',
        drop_duplicate_frame INTEGER NOT NULL DEFAULT 1
      );
      CREATE TABLE shots (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        position INTEGER NOT NULL,
        prompt TEXT NOT NULL,
        preset_id TEXT NOT NULL,
        duration_sec REAL NOT NULL,
        start_image_path TEXT,
        end_image_path TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        chain_from_previous INTEGER NOT NULL DEFAULT 0,
        drop_duplicate_frame INTEGER
      );
    `);
    const stamp = "2020-01-01T00:00:00.000Z";
    legacy.prepare(
      `INSERT INTO projects (id, name, description, created_at, updated_at, drop_duplicate_frame)
       VALUES (?, ?, '', ?, ?, ?)`
    ).run("legacy-off", "Legacy off", stamp, stamp, 0);
    legacy.prepare(
      `INSERT INTO projects (id, name, description, created_at, updated_at, drop_duplicate_frame)
       VALUES (?, ?, '', ?, ?, ?)`
    ).run("legacy-on", "Legacy on", stamp, stamp, 1);
    const insertShot = legacy.prepare(
      `INSERT INTO shots (
         id, project_id, position, prompt, preset_id, duration_sec, created_at, updated_at, drop_duplicate_frame
       ) VALUES (?, 'legacy-off', ?, ?, 'slow-zoom-in', 1, ?, ?, ?)`
    );
    insertShot.run("shot-off", 1, "Keep.", stamp, stamp, 0);
    insertShot.run("shot-on", 2, "Drop.", stamp, stamp, 1);
    insertShot.run("shot-inherit", 3, "Inherit.", stamp, stamp, null);
    legacy.close();
    process.env.STAR_DUST_DATA = legacyDir;
    const off = storage.getProject("legacy-off");
    const on = storage.getProject("legacy-on");
    assert(off?.chainTrimStartFrames === 0 && off.dropDuplicateFrame === false, "migrating drop false stores trim 0");
    assert(on?.chainTrimStartFrames === 1 && on.dropDuplicateFrame === true, "migrating drop true stores trim 1");
    assert(storage.getShot("shot-off")?.chainTrimStartFrames === 0, "migrating a shot drop false stores trim 0");
    assert(storage.getShot("shot-on")?.chainTrimStartFrames === 1, "migrating a shot drop true stores trim 1");
    assert(storage.getShot("shot-inherit")?.chainTrimStartFrames == null, "migrating a null shot flag still inherits");
  } finally {
    holder.starDustDb?.close();
    delete holder.starDustDb;
    process.env.STAR_DUST_DATA = savedData;
  }
  const { CHAIN_STALE_NOTE, SEAM_PREVIEW_HONESTY, SEAM_PREVIEW_SEC } = await import("../src/lib/types");
  const chainStale = await import("../src/lib/chain-stale");
  assert(SEAM_PREVIEW_SEC === 1.5, "a seam preview is about 1.5 seconds on each side");
  assert(/previous shot's take changed since this one was rendered/i.test(CHAIN_STALE_NOTE), "the out-of-date line names the previous take");
  assert(/spot the seam/i.test(SEAM_PREVIEW_HONESTY), "seam preview says it helps you spot the seam");
  assert(/does not fix drift/i.test(SEAM_PREVIEW_HONESTY), "seam preview does not claim to fix drift");
  assert(/lock a character/i.test(SEAM_PREVIEW_HONESTY), "seam preview does not claim a character lock");
  assert(/guarantee continuity/i.test(SEAM_PREVIEW_HONESTY), "seam preview does not guarantee continuity");
  assert(/does not replace any take/i.test(SEAM_PREVIEW_HONESTY), "seam preview does not replace a take");
  assert(
    stitch.seamPreviewSpan(72, "tail").start === 36 && stitch.seamPreviewSpan(72, "tail").frames === 36,
    "1.5s at 24fps keeps 36 frames from the tail"
  );
  assert(
    stitch.seamPreviewSpan(72, "head").start === 0 && stitch.seamPreviewSpan(72, "head").frames === 36,
    "the head window starts at the first frame"
  );
  assert(
    stitch.seamPreviewSpan(10, "tail").start === 0 && stitch.seamPreviewSpan(10, "tail").frames === 10,
    "a clip shorter than 1.5s is kept whole"
  );

  const mockModel = "ffmpeg Ken Burns (mock)";
  const staleOf = (projectId: string) => {
    const project = storage.getProject(projectId);
    return chainStale.chainStaleShotIds({
      shots: storage.listShots(projectId),
      jobs: storage.listJobs(projectId),
      provider: "mock",
      styleBase: project?.styleBase ?? "",
      modelNameForShot: () => mockModel,
    });
  };

  storage.saveSettings({ provider: "mock" });
  const staleProject = storage.createProject("Stale chain");
  const shotP = storage.createShot({
    projectId: staleProject.id,
    prompt: "Pier before the edit.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: red,
  });
  const shotUp = storage.createShot({
    projectId: staleProject.id,
    prompt: "Opening lanterns.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: blue,
  });
  const shotChild = storage.createShot({
    projectId: staleProject.id,
    prompt: "Continue from the previous frame.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: green,
    chainFromPrevious: true,
  });
  const shotGrand = storage.createShot({
    projectId: staleProject.id,
    prompt: "Continue again along the pier.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: red,
    chainFromPrevious: true,
  });
  const shotFree = storage.createShot({
    projectId: staleProject.id,
    prompt: "A separate unchained shot.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: blue,
  });
  const staleFirst = render.renderAll(staleProject.id);
  assert(staleFirst.ok && staleFirst.jobs.length === 5, "the stale-chain project queues five shots");
  for (const job of staleFirst.ok ? staleFirst.jobs : []) await providers.startJob(job.id);
  const completedTake = (shotId: string) =>
    storage
      .listJobs(staleProject.id)
      .filter((job) => job.shotId === shotId && job.kind !== "preview" && job.status === "completed" && job.outputPath)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const upFirst = completedTake(shotUp.id)[0];
  const childFirst = completedTake(shotChild.id)[0];
  assert(upFirst?.outputPath && childFirst?.outputPath, "upstream and child takes rendered on Mock");
  assert(storage.getShot(shotGrand.id)?.chainedFromJobId === childFirst?.id, "the grandchild was rendered from the child take");
  assert(staleOf(staleProject.id).length === 0, "a fresh chain is not out of date");
  const keptPaths = {
    before: completedTake(shotP.id)[0]?.outputPath,
    free: completedTake(shotFree.id)[0]?.outputPath,
    up: upFirst?.outputPath,
  };

  const upAgain = render.renderShot(shotUp.id, { force: true });
  assert(upAgain.ok && upAgain.jobs.length === 1 && upAgain.jobs[0].provider === "mock", "re-render stays on Mock");
  await providers.startJob(upAgain.ok ? upAgain.jobs[0].id : "");
  const upSecond = storage.getJob(upAgain.ok ? upAgain.jobs[0].id : "");
  assert(upSecond?.status === "completed" && upSecond.outputPath, "the new upstream take is an mp4");
  assert(
    fs.statSync(storage.resolveDataPath(upSecond!.outputPath!)).size > 1000,
    "the new Mock take is a real file"
  );
  let staleIds = staleOf(staleProject.id);
  assert(staleIds.includes(shotChild.id) && staleIds.includes(shotGrand.id), "the child and the grandchild are out of date");
  assert(
    !staleIds.includes(shotP.id) && !staleIds.includes(shotUp.id) && !staleIds.includes(shotFree.id),
    "the shot before the edit, the edited shot, and the unchained shot are not out of date"
  );
  assert(
    storage.getShot(shotGrand.id)?.chainedFromJobId === childFirst?.id,
    "the grandchild still points at the child take that is currently in the cut"
  );

  storage.selectTake(shotUp.id, upFirst!.id);
  assert(staleOf(staleProject.id).length === 0, "choosing the original upstream take clears the chain");
  const restored = render.renderAll(staleProject.id);
  assert(restored.ok && restored.jobs.length === 0, "a restored take is reused, including the chain");

  storage.selectTake(shotUp.id, upSecond!.id);
  staleIds = staleOf(staleProject.id);
  assert(
    staleIds.includes(shotChild.id) && staleIds.includes(shotGrand.id) && staleIds.length === 2,
    "swapping to the newer upstream take marks only the chained descendants"
  );
  const refresh = render.renderAll(staleProject.id);
  assert(refresh.ok, "render all accepts the stale chain");
  const refreshIds = (refresh.ok ? refresh.jobs : []).map((job) => job.shotId).sort();
  assert(
    JSON.stringify(refreshIds) === JSON.stringify([shotChild.id, shotGrand.id].sort()),
    `render all re-renders the chain and skips the rest, got ${refreshIds.join(",")}`
  );
  assert(
    refresh.ok && refresh.jobs.every((job) => job.provider === "mock" && job.awaitPreviousFrame),
    "the chain waits for the new frame instead of reusing the old still"
  );
  assert(
    refresh.ok &&
      refresh.skipped.some((item) => item.shotId === shotP.id) &&
      refresh.skipped.some((item) => item.shotId === shotFree.id) &&
      refresh.skipped.some((item) => item.shotId === shotUp.id),
    "the shot before, the unchained shot, and the upstream shot are skipped"
  );
  const grandJob = refresh.ok ? refresh.jobs.find((job) => job.shotId === shotGrand.id) : undefined;
  await providers.startJob(grandJob?.id ?? "");
  assert(storage.getJob(grandJob?.id ?? "")?.status === "completed", "the grandchild re-rendered from the new chain");
  const childJob = refresh.ok ? refresh.jobs.find((job) => job.shotId === shotChild.id) : undefined;
  assert(storage.getJob(childJob?.id ?? "")?.status === "completed" && storage.getJob(childJob?.id ?? "")?.outputPath, "the child re-rendered");
  assert(storage.getShot(shotGrand.id)?.chainedFromJobId === childJob?.id, "the grandchild now points at the new child take");
  assert(staleOf(staleProject.id).length === 0, "the refreshed chain is current");
  assert(completedTake(shotP.id)[0]?.outputPath === keptPaths.before, "the shot before the edit kept its take");
  assert(completedTake(shotFree.id)[0]?.outputPath === keptPaths.free, "the unchained shot kept its take");
  assert(storage.getShot(shotUp.id)?.selectedJobId === upSecond?.id, "the upstream pin stayed on the take that changed");
  const reused = render.renderAll(staleProject.id);
  assert(reused.ok && reused.jobs.length === 0, "the next render all reuses the refreshed chain");

  const seamOnMock = await stitch.previewSeam(staleProject.id, shotChild.id);
  const seamOnMockAbs = storage.resolveDataPath(seamOnMock.outputPath);
  assert(fs.statSync(seamOnMockAbs).size > 1000, "Mock seam preview is an mp4 with no API key");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "seam preview did not need a provider key");
  assert(
    seamOnMock.seams[0]?.mode === "cut" && seamOnMock.seams[0]?.droppedFrames === 1,
    "the Mock seam preview uses the default start-frame trim of 1"
  );
  assert(
    seamOnMock.durationSec > 2.5 && seamOnMock.durationSec < 3.3,
    `seam preview should be about 3s of a 4s join, got ${seamOnMock.durationSec}`
  );
  const jobsAfterSeam = storage.listJobs(staleProject.id).length;
  const seamAgain = await stitch.previewSeam(staleProject.id, shotChild.id);
  assert(storage.listJobs(staleProject.id).length === jobsAfterSeam, "seam preview does not add a take");
  assert(seamAgain.outputPath !== childJob?.outputPath, "seam preview is not the take file");
  assert(completedTake(shotFree.id)[0]?.outputPath === keptPaths.free, "seam preview left the unchained take in place");

  storage.clearTakeSelection(shotUp.id);
  storage.updateShot(shotUp.id, { prompt: "Opening lanterns, a little later." });
  staleIds = staleOf(staleProject.id);
  assert(
    staleIds.includes(shotChild.id) && staleIds.includes(shotGrand.id) && !staleIds.includes(shotFree.id) && !staleIds.includes(shotP.id),
    "editing the upstream shot marks the chain before the new take exists"
  );
  const edited = render.renderAll(staleProject.id);
  const editedIds = (edited.ok ? edited.jobs : []).map((job) => job.shotId);
  assert(edited.ok && editedIds.includes(shotUp.id) && editedIds.includes(shotChild.id) && editedIds.includes(shotGrand.id), "render all reruns the edited shot and its chain");
  assert(edited.ok && !editedIds.includes(shotP.id) && !editedIds.includes(shotFree.id), "shots outside the chain stay reused");
  assert(
    edited.ok && edited.jobs.filter((job) => job.shotId !== shotUp.id).every((job) => job.awaitPreviousFrame),
    "descendants wait for the edited shot's new take"
  );
  const editedGrand = edited.ok ? edited.jobs.find((job) => job.shotId === shotGrand.id) : undefined;
  await providers.startJob(editedGrand?.id ?? "");
  assert(storage.getJob(editedGrand?.id ?? "")?.status === "completed", "the edited chain finished on Mock");
  assert(staleOf(staleProject.id).length === 0, "the edited chain is current after render all");
  const editedDone = render.renderAll(staleProject.id);
  assert(editedDone.ok && editedDone.jobs.length === 0, "a current chain is skipped again");

  const seamProjectColors = storage.createProject("Seam preview");
  const colorStill = storage.saveUpload(seamProjectColors.id, "still.png", solidPng(dataDir, "seam-preview-still.png", "gray"));
  const colorPrev = storage.createShot({
    projectId: seamProjectColors.id,
    prompt: "Previous color.",
    presetId: "slow-zoom-in",
    durationSec: 3,
    startImagePath: colorStill,
  });
  const colorNext = storage.createShot({
    projectId: seamProjectColors.id,
    prompt: "Next color.",
    presetId: "slow-zoom-in",
    durationSec: 3,
    startImagePath: colorStill,
    chainFromPrevious: true,
  });
  const prevClip = storage.absoluteOutputPath(seamProjectColors.id, "preview-prev.mp4");
  const nextClip = storage.absoluteOutputPath(seamProjectColors.id, "preview-next.mp4");
  concatColors(prevClip.abs, [{ color: "red", frames: 72 }]);
  concatColors(nextClip.abs, [
    { color: "red", frames: 1 },
    { color: "green", frames: 71 },
  ]);
  assert(frameCountOf(prevClip.abs) === 72 && frameCountOf(nextClip.abs) === 72, "seam preview sources are 72 frames");
  const colorJobPrev = storage.createJob({
    projectId: seamProjectColors.id,
    shotId: colorPrev.id,
    prompt: "Previous color.",
    presetId: "slow-zoom-in",
    provider: "mock",
    status: "completed",
    imagePath: colorStill,
    durationSec: 3,
    modelName: mockModel,
  });
  storage.updateJob(colorJobPrev.id, { status: "completed", outputPath: prevClip.rel, progress: 100 });
  const colorJobNext = storage.createJob({
    projectId: seamProjectColors.id,
    shotId: colorNext.id,
    prompt: "Next color.",
    presetId: "slow-zoom-in",
    provider: "mock",
    status: "completed",
    imagePath: colorStill,
    durationSec: 3,
    modelName: mockModel,
  });
  storage.updateJob(colorJobNext.id, { status: "completed", outputPath: nextClip.rel, progress: 100, imagePath: colorStill });
  storage.updateShot(colorNext.id, {
    chainFromPrevious: true,
    chainFrameBack: 0,
    chainedStartImagePath: colorStill,
    chainedFromJobId: colorJobPrev.id,
    chainedFrameBack: 0,
    chainedFrameRequest: 0,
  });
  storage.updateProject(seamProjectColors.id, { seamMode: "cut", dropDuplicateFrame: true });
  const colorJobsBefore = storage.listJobs(seamProjectColors.id).length;
  const hardPreview = await stitch.previewSeam(seamProjectColors.id, colorNext.id);
  const hardAbs = storage.resolveDataPath(hardPreview.outputPath);
  assert(fs.statSync(hardAbs).size > 1000, "hard-cut seam preview is an mp4");
  assert(hardPreview.seams[0]?.mode === "cut" && hardPreview.seams[0]?.droppedFrames === 1, "hard-cut preview drops the repeated frame");
  assert(frameCountOf(hardAbs) === 71, `hard-cut preview should be 36+36-1 frames, got ${frameCountOf(hardAbs)}`);
  assert(isRed(frameRgbAt(hardAbs, 35)), "the preview still ends the previous clip on its last frame");
  const afterDrop = frameRgbAt(hardAbs, 36);
  assert(
    afterDrop.g > 100 && afterDrop.r < 40 && afterDrop.b < 40 && !isRed(afterDrop),
    `the repeated first frame of the next clip is gone, got ${JSON.stringify(afterDrop)}`
  );
  assert(storage.listJobs(seamProjectColors.id).length === colorJobsBefore, "the color preview added no take");
  assert(storage.getJob(colorJobNext.id)?.outputPath === nextClip.rel, "the next take file was not replaced");

  storage.updateProject(seamProjectColors.id, { seamMode: "cut", chainTrimStartFrames: 3 });
  const trim3Seam = await stitch.previewSeam(seamProjectColors.id, colorNext.id);
  const trim3SeamAbs = storage.resolveDataPath(trim3Seam.outputPath);
  assert(
    trim3Seam.seams[0]?.mode === "cut" && trim3Seam.seams[0]?.droppedFrames === 3,
    `seam preview trims 3 start frames, got drop ${trim3Seam.seams[0]?.droppedFrames}`
  );
  assert(frameCountOf(trim3SeamAbs) === 69, `a trim of 3 should leave 36+36-3 frames, got ${frameCountOf(trim3SeamAbs)}`);
  assert(isRed(frameRgbAt(trim3SeamAbs, 35)), "the preview still ends the previous clip on its last frame");
  const afterTrim3 = frameRgbAt(trim3SeamAbs, 36);
  assert(
    afterTrim3.g > 100 && afterTrim3.r < 40 && afterTrim3.b < 40 && !isRed(afterTrim3),
    `trim 3 skips the repeated frame and the next two, got ${JSON.stringify(afterTrim3)}`
  );

  storage.updateProject(seamProjectColors.id, { dropDuplicateFrame: false });
  const keptPreview = await stitch.previewSeam(seamProjectColors.id, colorNext.id);
  const keptPreviewAbs = storage.resolveDataPath(keptPreview.outputPath);
  assert(keptPreview.seams[0]?.mode === "cut" && keptPreview.seams[0]?.droppedFrames === 0, "turning the drop off keeps both frames in the preview");
  assert(frameCountOf(keptPreviewAbs) === 72, `keeping the repeated frame should be 72 frames, got ${frameCountOf(keptPreviewAbs)}`);
  assert(isRed(frameRgbAt(keptPreviewAbs, 35)) && isRed(frameRgbAt(keptPreviewAbs, 36)), "with the drop off the red frame plays twice");

  storage.updateProject(seamProjectColors.id, { seamMode: "crossfade", seamFadeSec: 0.5, dropDuplicateFrame: true });
  const fadePreview = await stitch.previewSeam(seamProjectColors.id, colorNext.id);
  assert(
    fadePreview.seams[0]?.mode === "crossfade" &&
      fadePreview.seams[0]?.droppedFrames === 0 &&
      fadePreview.seams[0]?.fadeSec === 0.5,
    `crossfade preview keeps the fade and does not drop, got ${fadePreview.seams[0]?.mode} ${fadePreview.seams[0]?.fadeSec} drop ${fadePreview.seams[0]?.droppedFrames}`
  );
  assert(
    fadePreview.durationSec > 2.3 && fadePreview.durationSec < 2.7,
    `crossfade preview should be about 2.5s, got ${fadePreview.durationSec}`
  );
  assert(fadePreview.durationSec < hardPreview.durationSec - 0.2, "the crossfade preview is shorter than the hard cut");

  storage.updateProject(seamProjectColors.id, { seamMode: "cut", dropDuplicateFrame: true });
  storage.updateShot(colorNext.id, { chainFromPrevious: false });
  const freePreview = await stitch.previewSeam(seamProjectColors.id, colorNext.id);
  const freeAbs = storage.resolveDataPath(freePreview.outputPath);
  assert(freePreview.seams[0]?.mode === "cut" && freePreview.seams[0]?.droppedFrames === 0, "an unchained preview does not drop a frame");
  assert(frameCountOf(freeAbs) === 72, `an unchained preview should keep 72 frames, got ${frameCountOf(freeAbs)}`);
  assert(isRed(frameRgbAt(freeAbs, 35)) && isRed(frameRgbAt(freeAbs, 36)), "an unchained preview keeps both frames at the join");
  let missingPrev = false;
  try {
    await stitch.previewSeam(seamProjectColors.id, colorPrev.id);
  } catch (err) {
    missingPrev = err instanceof Error && /no join/i.test(err.message);
  }
  assert(missingPrev, "the first shot has no seam to preview");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "color seam previews stayed on ffmpeg");

  const colourLib = await import("../src/lib/colour-match");
  const colourTypes = await import("../src/lib/types");
  assert(/first included shot/i.test(colourTypes.COLOUR_MATCH_HONESTY), "colour copy names the first included shot");
  assert(/does not flicker/i.test(colourTypes.COLOUR_MATCH_HONESTY), "colour copy says the grade does not flicker");
  assert(/does not fix a character, a face, or an outfit/i.test(colourTypes.COLOUR_MATCH_HONESTY), "colour copy does not promise a character or an outfit");
  assert(/off by default/i.test(colourTypes.COLOUR_MATCH_HONESTY), "colour copy says the option is off by default");
  assert(/off unless you turn it on/i.test(colourTypes.SEAM_HONESTY), "join copy says colour evening stays off until it is turned on");
  assert(/does not fix a character or an outfit/i.test(colourTypes.SEAM_HONESTY), "join copy keeps the colour limit");
  assert(/does not fix drift/i.test(colourTypes.SEAM_PREVIEW_HONESTY), "seam preview still does not claim to fix drift");
  const whiteLab = colourLib.rgbToLab(255, 255, 255);
  assert(whiteLab.L > 99 && Math.abs(whiteLab.a) < 0.2 && Math.abs(whiteLab.b) < 0.2, "sRGB white is CIE L 100");
  const redBytes = Buffer.alloc(30);
  const blueBytes = Buffer.alloc(30);
  for (let index = 0; index < 10; index += 1) {
    redBytes[index * 3] = 255;
    blueBytes[index * 3 + 2] = 255;
  }
  const moved = colourLib.applyAffineToRgb(
    { r: 0, g: 0, b: 255 },
    colourLib.reinhardAffine(colourLib.labStatsFromRgb(blueBytes), colourLib.labStatsFromRgb(redBytes))
  );
  assert(moved.r > 200 && moved.g < 40 && moved.b < 40, `Reinhard moves flat blue onto flat red, got ${JSON.stringify(moved)}`);
  const same = colourLib.reinhardAffine(colourLib.labStatsFromRgb(redBytes), colourLib.labStatsFromRgb(redBytes));
  assert(colourLib.affineIsClose(same), "a clip that already matches the reference is not regraded");
  assert(colourLib.resolveEvenColour({ evenColour: false }, {}) === false, "a missing override inherits off");
  assert(colourLib.resolveEvenColour({ evenColour: true }, { evenColour: null }) === true, "a null override inherits on");
  assert(colourLib.resolveEvenColour({ evenColour: true }, { evenColour: false }) === false, "a boundary can leave colour as rendered");
  assert(colourLib.resolveEvenColour({ evenColour: false }, { evenColour: true }) === true, "a boundary can turn colour on");

  const colourProject = storage.createProject("Even colour");
  assert(storage.getProject(colourProject.id)?.evenColour === false, "a new project leaves colour as rendered");
  const colourStill = storage.saveUpload(colourProject.id, "still.png", solidPng(dataDir, "even-colour-still.png", "gray"));
  const colourShots = ["red", "blue", "green"].map((color, index) => {
    const shot = storage.createShot({
      projectId: colourProject.id,
      prompt: `Colour ${color}.`,
      presetId: "slow-zoom-in",
      durationSec: 2,
      startImagePath: colourStill,
    });
    const clip = storage.absoluteOutputPath(colourProject.id, `even-${color}.mp4`);
    concatColors(clip.abs, [{ color, frames: 48 }]);
    const job = storage.createJob({
      projectId: colourProject.id,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: "slow-zoom-in",
      provider: "mock",
      status: "completed",
      imagePath: colourStill,
      durationSec: 2,
      modelName: mockModel,
    });
    storage.updateJob(job.id, { status: "completed", outputPath: clip.rel, progress: 100 });
    return { shot, color, index };
  });
  const offCut = await stitch.stitchProject(colourProject.id);
  const offAbs = storage.resolveDataPath(offCut.outputPath);
  assert(fs.statSync(offAbs).size > 1000, "colour off still writes an mp4");
  assert(offCut.colour.active === false, "colour evening is off by default");
  assert(/left as rendered/i.test(offCut.colour.summary), "the default summary says colour was left as rendered");
  assert(offCut.colour.reference === "first-included-shot", "the reference is the first included shot");
  assert(isRed(frameRgbAt(offAbs, 8)), "with the option off the first shot stays red");
  assert(isBlue(frameRgbAt(offAbs, 60)), "with the option off the second shot stays blue");
  const offThird = frameRgbAt(offAbs, 110);
  assert(
    offThird.g > 100 && offThird.r < 40 && offThird.b < 40,
    `with the option off the third shot stays green, got ${JSON.stringify(offThird)}`
  );
  const offManifest = JSON.parse(fs.readFileSync(storage.resolveDataPath(offCut.manifestPath), "utf8")) as {
    colour: { summary: string; referenceShotId: string; shots: { role: string }[] };
  };
  assert(offManifest.colour.summary === offCut.colour.summary, "the manifest repeats the colour summary");
  assert(offManifest.colour.referenceShotId === colourShots[0].shot.id, "the manifest names the first shot");
  assert(offManifest.colour.shots.every((shot) => shot.role !== "evened"), "nothing is evened while the option is off");

  storage.updateProject(colourProject.id, { evenColour: true });
  storage.updateShot(colourShots[2].shot.id, { evenColour: false });
  assert(storage.getProject(colourProject.id)?.evenColour === true, "the project can even out colour");
  assert(storage.getShot(colourShots[2].shot.id)?.evenColour === false, "a shot can keep its own colour");
  const heldThird = await stitch.stitchProject(colourProject.id);
  const heldAbs = storage.resolveDataPath(heldThird.outputPath);
  assert(isRed(frameRgbAt(heldAbs, 8)), "the first shot is the reference and is not graded");
  const matchedBlue = frameRgbAt(heldAbs, 60);
  assert(isRed(matchedBlue), `the second shot moves to the first shot's colour, got ${JSON.stringify(matchedBlue)}`);
  const heldGreen = frameRgbAt(heldAbs, 110);
  assert(
    heldGreen.g > 100 && heldGreen.r < 40 && heldGreen.b < 40,
    `a boundary set off keeps that shot's own colour, got ${JSON.stringify(heldGreen)}`
  );
  assert(heldThird.colour.active === true, "the stitch reports that colour evening was on");
  assert(/shot 2/i.test(heldThird.colour.summary), "the summary names the shot that was evened");
  assert(/own colour/i.test(heldThird.colour.summary), "the summary names the shot that kept its colour");
  assert(/does not fix a character or an outfit/i.test(heldThird.colour.summary), "the summary does not promise a character or an outfit");
  assert(/does not flicker/i.test(heldThird.colour.summary), "the summary says the grade does not flicker");
  assert(heldThird.seams[0]?.colourNote && /first included shot/i.test(heldThird.seams[0].colourNote), "the join note says colour was evened to the first shot");
  assert(heldThird.seams[1]?.colourNote && /left this shot's colour/i.test(heldThird.seams[1].colourNote), "the next join says that shot was left as rendered");
  const heldManifest = JSON.parse(fs.readFileSync(storage.resolveDataPath(heldThird.manifestPath), "utf8")) as {
    colour: { shots: { shotId: string; role: string }[] };
  };
  assert(heldManifest.colour.shots.find((shot) => shot.shotId === colourShots[1].shot.id)?.role === "evened", "the manifest marks the evened shot");
  assert(heldManifest.colour.shots.find((shot) => shot.shotId === colourShots[2].shot.id)?.role === "kept", "the manifest marks the shot that kept its colour");

  storage.updateShot(colourShots[2].shot.id, { evenColour: null });
  const toFirst = await stitch.stitchProject(colourProject.id);
  const toFirstAbs = storage.resolveDataPath(toFirst.outputPath);
  const third = frameRgbAt(toFirstAbs, 110);
  assert(isRed(third), `shot 3 matches the first shot, not the previous shot, got ${JSON.stringify(third)}`);

  const colourPreview = await stitch.previewSeam(colourProject.id, colourShots[1].shot.id);
  const colourPreviewAbs = storage.resolveDataPath(colourPreview.outputPath);
  assert(fs.statSync(colourPreviewAbs).size > 1000, "seam preview with colour evening is an mp4");
  const previewHead = frameRgbAt(colourPreviewAbs, Math.max(0, frameCountOf(colourPreviewAbs) - 4));
  assert(isRed(previewHead), `the seam preview grades the incoming shot toward the first shot, got ${JSON.stringify(previewHead)}`);
  assert(/does not fix a character or an outfit/i.test(colourPreview.colour.summary), "the seam preview summary keeps the limit");

  storage.updateProject(colourProject.id, { seamMode: "crossfade", seamFadeSec: 0.5, evenColour: true });
  const colourFade = await stitch.stitchProject(colourProject.id);
  assert(colourFade.colour.active === true, "a crossfade can still even colour");
  assert(colourFade.durationSec < toFirst.durationSec - 0.3, "the colour-matched crossfade is shorter than the hard cut");
  assert(fs.statSync(storage.resolveDataPath(colourFade.outputPath)).size > 1000, "the colour-matched crossfade is an mp4");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "colour evening stayed on ffmpeg");

  const inputKey = await import("../src/lib/input-key");
  const keyTypes = await import("../src/lib/types");
  assert(/paying again/i.test(keyTypes.REUSE_HONESTY), "reuse says it avoids paying again");
  assert(/another backend/i.test(keyTypes.REUSE_HONESTY), "reuse does not promise identical output across backends");
  assert(/does not lock a character/i.test(keyTypes.REUSE_HONESTY), "reuse makes no character-lock claim");
  const keyBase = {
    image: "img-a",
    endImage: "",
    prompt: "lanterns",
    seed: 7,
    provider: "mock",
    model: "ffmpeg Ken Burns (mock)",
    workflow: "",
    lowMemory: false,
    preset: "slow-zoom-in",
    durationSec: 2,
    startFrameTrim: 1 as number | null,
    upstreamKey: "",
  };
  const keyOf = (patch: Partial<typeof keyBase>) => inputKey.buildInputKey({ ...keyBase, ...patch });
  const sameKey = keyOf({});
  assert(sameKey === keyOf({}), "the content key is deterministic");
  assert(sameKey !== keyOf({ image: "img-b" }), "the source image is in the key");
  assert(sameKey !== keyOf({ prompt: "other" }), "the prompt is in the key");
  assert(sameKey !== keyOf({ seed: 8 }), "the seed is in the key");
  assert(sameKey !== keyOf({ startFrameTrim: 0 }), "start-frame trim is in the key");
  assert(sameKey !== keyOf({ startFrameTrim: null }), "a trim that does not apply is a different key");
  assert(sameKey !== keyOf({ upstreamKey: "upstream" }), "the upstream clip is in the key");
  assert(sameKey !== keyOf({ model: "other-model" }), "the model is in the key");
  assert(sameKey !== keyOf({ provider: "fal" }), "the backend is in the key");
  assert(comfy.providerSeed(424242) === 424242, "ComfyUI sends the stored seed");
  const seededLtx = comfy.patchLtxWorkflow(comfy.loadLtxWorkflow(), {
    imageName: "a.png",
    prompt: "p",
    seed: 424242,
    frames: 25,
    width: 832,
    height: 480,
    fps: 24,
  });
  const seededNoise = Object.values(seededLtx).find((node) => node.class_type === "RandomNoise");
  assert(seededNoise?.inputs?.noise_seed === 424242, "the LTX graph receives the clip seed");

  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const reuseProject = storage.createProject("Reuse and retake");
  const stillA = storage.saveUpload(reuseProject.id, "a.png", solidPng(dataDir, "reuse-a.png", "red"));
  const stillB = storage.saveUpload(reuseProject.id, "b.png", solidPng(dataDir, "reuse-b.png", "blue"));
  const stillC = storage.saveUpload(reuseProject.id, "c.png", solidPng(dataDir, "reuse-c.png", "green"));
  const stillD = storage.saveUpload(reuseProject.id, "d.png", solidPng(dataDir, "reuse-d.png", "gray"));
  const reuseA = storage.createShot({
    projectId: reuseProject.id,
    prompt: "Opening still.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: stillA,
  });
  const reuseB = storage.createShot({
    projectId: reuseProject.id,
    prompt: "Continue from the previous frame.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: stillB,
    chainFromPrevious: true,
  });
  const reuseC = storage.createShot({
    projectId: reuseProject.id,
    prompt: "Continue again.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: stillC,
    chainFromPrevious: true,
  });
  const reuseD = storage.createShot({
    projectId: reuseProject.id,
    prompt: "A separate shot.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: stillD,
  });
  const takesOf = (shotId: string) =>
    storage
      .listJobs(reuseProject.id)
      .filter((job) => job.shotId === shotId && job.kind !== "preview" && job.status === "completed" && job.outputPath)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const finishJobs = async (jobs: { id: string }[]) => {
    for (const job of jobs) await providers.startJob(job.id);
  };
  const firstPass = render.renderAll(reuseProject.id);
  assert(firstPass.ok && firstPass.jobs.length === 4, "the reuse project queues four shots");
  await finishJobs(firstPass.ok ? firstPass.jobs : []);
  for (const shot of [reuseA, reuseB, reuseC, reuseD]) {
    const take = takesOf(shot.id).at(-1);
    const fresh = storage.getShot(shot.id);
    assert(take?.status === "completed" && take.outputPath, `${shot.prompt} rendered on Mock`);
    assert(take?.inputKey && take.seed != null, "the take stores a seed and a content key");
    assert(take?.inputKey === inputKey.desiredClipKey(fresh!), "the stored key matches the current inputs");
    assert(fs.statSync(storage.resolveDataPath(take!.outputPath!)).size > 1000, "Mock wrote an mp4 with no API key");
  }
  assert(takesOf(reuseC.id).at(-1)?.inputKey !== takesOf(reuseB.id).at(-1)?.inputKey, "a chained clip is not the upstream clip");
  const jobCount = storage.listJobs(reuseProject.id).length;
  const reusedPass = render.renderAll(reuseProject.id);
  assert(reusedPass.ok && reusedPass.jobs.length === 0, "an unchanged sequence loads existing clips");
  assert(
    reusedPass.ok && reusedPass.skipped.every((item) => item.reason === keyTypes.REUSE_SKIP_REASON),
    "reuse is labelled as no new spend"
  );
  assert(storage.listJobs(reuseProject.id).length === jobCount, "reuse did not queue a job");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "reuse did not need a provider key");

  const styleBefore = inputKey.desiredClipKey(storage.getShot(reuseD.id)!);
  storage.updateProject(reuseProject.id, { styleBase: "warm dusk" });
  assert(inputKey.desiredClipKey(storage.getShot(reuseD.id)!) !== styleBefore, "shared style is part of the key");
  storage.updateProject(reuseProject.id, { styleBase: "" });
  assert(inputKey.desiredClipKey(storage.getShot(reuseD.id)!) === styleBefore, "clearing shared style restores the key");
  const afterStyle = render.renderAll(reuseProject.id);
  assert(afterStyle.ok && afterStyle.jobs.length === 0, "restoring the style reuses the clips");

  const aKey = inputKey.desiredClipKey(storage.getShot(reuseA.id)!);
  const dKey = inputKey.desiredClipKey(storage.getShot(reuseD.id)!);
  const bKey = inputKey.desiredClipKey(storage.getShot(reuseB.id)!);
  fs.writeFileSync(storage.resolveDataPath(stillA), solidPng(dataDir, "reuse-a-white.png", "white"));
  assert(inputKey.desiredClipKey(storage.getShot(reuseA.id)!) !== aKey, "new image bytes change the key");
  assert(inputKey.desiredClipKey(storage.getShot(reuseD.id)!) === dKey, "another shot's image is unchanged");
  assert(inputKey.desiredClipKey(storage.getShot(reuseB.id)!) === bKey, "the chained key stays on the current upstream clip");
  const imagePass = render.renderAll(reuseProject.id);
  const imageIds = (imagePass.ok ? imagePass.jobs : []).map((job) => job.shotId).sort();
  assert(
    imagePass.ok && JSON.stringify(imageIds) === JSON.stringify([reuseA.id, reuseB.id, reuseC.id].sort()),
    `a new still re-renders that shot and the chain after it, got ${imageIds.join(",")}`
  );
  await finishJobs(imagePass.ok ? imagePass.jobs : []);
  assert(
    takesOf(reuseA.id).at(-1)?.inputKey === inputKey.desiredClipKey(storage.getShot(reuseA.id)!),
    "the new still's take matches its key"
  );

  const trimA = inputKey.desiredClipKey(storage.getShot(reuseA.id)!);
  const trimB = inputKey.desiredClipKey(storage.getShot(reuseB.id)!);
  storage.updateProject(reuseProject.id, { chainTrimStartFrames: 0 });
  assert(inputKey.desiredClipKey(storage.getShot(reuseA.id)!) === trimA, "trim does not change an unchained key");
  assert(inputKey.desiredClipKey(storage.getShot(reuseB.id)!) !== trimB, "trim changes a chained hard-cut key");
  const trimPass = render.renderAll(reuseProject.id);
  const trimIds = (trimPass.ok ? trimPass.jobs : []).map((job) => job.shotId).sort();
  assert(
    trimPass.ok && JSON.stringify(trimIds) === JSON.stringify([reuseB.id, reuseC.id].sort()),
    `trim re-renders only the chain, got ${trimIds.join(",")}`
  );
  await finishJobs(trimPass.ok ? trimPass.jobs : []);
  storage.updateProject(reuseProject.id, { chainTrimStartFrames: 1 });
  const trimBack = render.renderAll(reuseProject.id);
  assert(trimBack.ok && trimBack.jobs.length === 0, "restoring the trim reuses the earlier clips");

  const beforeRefusal = storage.listJobs(reuseProject.id).length;
  const seedBeforeRefusal = storage.getShot(reuseB.id)?.seed;
  storage.updateShot(reuseB.id, { prompt: "nude child" });
  const refusedRetake = render.retakeShot(reuseB.id);
  assert(!refusedRetake.ok && refusedRetake.refused, "retake refuses sexual content involving a minor");
  assert(storage.listJobs(reuseProject.id).length === beforeRefusal, "the refusal queued nothing");
  assert(storage.getShot(reuseB.id)?.seed === seedBeforeRefusal, "the refusal did not change the seed");
  storage.updateShot(reuseB.id, { prompt: "Continue from the previous frame." });

  const keptA = takesOf(reuseA.id).at(-1)?.outputPath;
  const keptD = takesOf(reuseD.id).at(-1)?.outputPath;
  const oldB = takesOf(reuseB.id).at(-1)!;
  const quote = render.quoteRetake(reuseB.id);
  assert(quote.ok && quote.cost.total === 0 && /No charge/i.test(quote.cost.label), "Mock retake estimates no charge");
  const retaken = render.retakeShot(reuseB.id);
  assert(retaken.ok, "retake queues");
  const retakeIds = (retaken.ok ? retaken.jobs : []).map((job) => job.shotId);
  assert(JSON.stringify(retakeIds) === JSON.stringify([reuseB.id, reuseC.id]), "retake renders this shot and the chain after it");
  const newBJob = retaken.ok ? retaken.jobs[0] : undefined;
  assert(newBJob?.seed != null && newBJob.seed !== oldB.seed, "retake changes only this shot's seed");
  assert(newBJob?.inputKey && newBJob.inputKey !== oldB.inputKey, "the new seed is a new key");
  assert(retaken.ok && retaken.jobs[1]?.inputKey !== takesOf(reuseC.id).at(-1)?.inputKey, "the downstream key follows the new upstream clip");
  const staleNow = staleOf(reuseProject.id);
  assert(staleNow.includes(reuseC.id), "the chained shot after a retake is out of date");
  assert(
    !staleNow.includes(reuseA.id) && !staleNow.includes(reuseD.id) && !staleNow.includes(reuseB.id),
    "retake does not mark the shot itself, earlier shots, or an unchained shot"
  );
  await providers.startJob(retaken.ok ? retaken.jobs[1].id : "");
  assert(storage.getJob(newBJob?.id ?? "")?.status === "completed", "the retaken shot rendered on Mock");
  assert(storage.getJob(retaken.ok ? retaken.jobs[1].id : "")?.status === "completed", "the downstream shot rendered on Mock");
  assert(storage.getShot(reuseC.id)?.chainedFromJobId === newBJob?.id, "the chain uses the retaken take");
  assert(takesOf(reuseB.id).length >= 2, "the earlier take is kept");
  assert(fs.existsSync(storage.resolveDataPath(oldB.outputPath!)), "the earlier take file stays on disk");
  assert(takesOf(reuseA.id).at(-1)?.outputPath === keptA, "the shot before the retake was not rendered");
  assert(takesOf(reuseD.id).at(-1)?.outputPath === keptD, "the unchained shot was not rendered");
  assert(staleOf(reuseProject.id).length === 0, "the retaken chain is current");
  storage.selectTake(reuseB.id, oldB.id);
  assert(staleOf(reuseProject.id).includes(reuseC.id), "picking the earlier take marks the chain out of date");
  storage.selectTake(reuseB.id, newBJob!.id);
  assert(staleOf(reuseProject.id).length === 0, "picking the retaken take clears the chain");
  const afterRetake = render.renderAll(reuseProject.id);
  assert(afterRetake.ok && afterRetake.jobs.length === 0, "the retaken sequence is reused");

  const cCount = takesOf(reuseC.id).length;
  const cutA = storage.getShot(reuseA.id)?.selectedJobId ?? takesOf(reuseA.id).at(-1)?.id;
  const huntQuote = render.quoteHunt(reuseA.id, 3);
  assert(
    huntQuote.ok && huntQuote.cost.total === 0 && /No charge/i.test(huntQuote.cost.label) && /3 seeds/i.test(huntQuote.cost.label),
    "Mock try-seeds shows no charge before running"
  );
  const badHunt = render.huntShot(reuseA.id, 5);
  assert(!badHunt.ok && badHunt.status === 400, "try seeds only accepts 2, 3, or 4");
  const hunted = render.huntShot(reuseA.id, 3);
  assert(hunted.ok && hunted.jobs.length === 3, "try seeds queues one take per seed");
  const huntSeeds = (hunted.ok ? hunted.jobs : []).map((job) => job.seed);
  assert(new Set(huntSeeds).size === 3, "each candidate has its own seed");
  assert(huntSeeds.every((seed) => seed !== takesOf(reuseA.id).at(-1)?.seed), "candidates are not the current seed");
  assert(storage.getShot(reuseA.id)?.selectedJobId === cutA, "try seeds leaves the stitch on the current take");
  assert(takesOf(reuseC.id).length === cCount, "try seeds does not render the chain");
  await finishJobs(hunted.ok ? hunted.jobs : []);
  for (const job of hunted.ok ? hunted.jobs : []) {
    const done = storage.getJob(job.id);
    assert(done?.status === "completed" && done.outputPath, "each seed rendered on Mock");
    assert(fs.statSync(storage.resolveDataPath(done!.outputPath!)).size > 1000, "each candidate is an mp4");
  }
  const huntStitch = await stitch.stitchProject(reuseProject.id);
  assert(huntStitch.includedJobIds[0] === cutA, "the stitch still uses the take from before try seeds");
  const winner = hunted.ok ? hunted.jobs[1] : undefined;
  storage.selectTake(reuseA.id, winner!.id);
  const winnerStitch = await stitch.stitchProject(reuseProject.id);
  assert(winnerStitch.includedJobIds[0] === winner?.id, "the user can pick a candidate");
  assert(takesOf(reuseA.id).length >= 4, "every candidate stays a take");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "try seeds did not need a provider key");

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.5 }, replicate: {} },
    budgetCap: 0.2,
  });
  const beforePaid = storage.listJobs(reuseProject.id).length;
  const blockedHunt = render.huntShot(reuseA.id, 3, { acknowledgeModel: "fal-ai/test-model" });
  assert(!blockedHunt.ok && blockedHunt.overBudget, "try seeds blocks a paid run above the typed rate");
  assert(blockedHunt.cost?.total != null && blockedHunt.cost.total > 0.2, "the block shows the estimate");
  assert(storage.listJobs(reuseProject.id).length === beforePaid, "the blocked run queued nothing");
  assert(
    storage.listJobs(reuseProject.id).every((job) => job.provider !== "fal"),
    "the blocked run did not call fal"
  );
  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });

  const approve = await import("../src/lib/approve");
  const { APPROVED_HOLD_REASON, APPROVED_MISMATCH_NOTE, APPROVE_HONESTY } = await import("../src/lib/types");
  assert(/approved take no longer matches this shot/i.test(APPROVED_MISMATCH_NOTE), "mismatch uses the plain sentence");
  assert(/does not lock a character/i.test(APPROVE_HONESTY), "approve makes no character-lock claim");
  assert(/lip-sync/i.test(APPROVE_HONESTY), "approve makes no lip-sync claim");
  assert(/long film/i.test(APPROVE_HONESTY), "approve makes no long-film claim");
  assert(!/api[_ ]?key/i.test(APPROVE_HONESTY), "approve copy does not mention an API key");

  const anchor = (
    id: string,
    extra: Record<string, unknown> = {}
  ) =>
    ({
      id,
      chainFromPrevious: false,
      chainFrameBack: 0,
      prompt: id,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: "uploads/x.png",
      ...extra,
    }) as const;
  const clip = (id: string, shotId: string, imagePath: string) =>
    ({
      id,
      shotId,
      createdAt: `2020-01-01T00:00:0${id.length}.000Z`,
      imagePath,
      status: "completed",
      outputPath: `outputs/${id}.mp4`,
      kind: "take",
      provider: "mock",
      modelName: mockModel,
      prompt: shotId,
      presetId: "slow-zoom-in",
      durationSec: 1,
    }) as const;
  const marksOf = (
    shots: ReturnType<typeof anchor>[],
    jobs: ReturnType<typeof clip>[]
  ) =>
    chainStale.chainStaleMarks({
      shots,
      jobs,
      provider: "mock",
      styleBase: "",
      modelNameForShot: () => mockModel,
    });
  const anchorA = anchor("A");
  const anchorB = anchor("B", { chainFromPrevious: true, chainedFromJobId: "a1", chainedStartImagePath: "uploads/a.png" });
  const anchorC = anchor("C", { chainFromPrevious: true, chainedFromJobId: "b1", chainedStartImagePath: "uploads/b.png" });
  const anchorD = anchor("D", {
    chainFromPrevious: true,
    chainedFromJobId: "c1",
    chainedStartImagePath: "uploads/c.png",
    approvedJobId: "d1",
  });
  const anchorE = anchor("E", { chainFromPrevious: true, chainedFromJobId: "d1", chainedStartImagePath: "uploads/d.png" });
  const anchorJobs = [
    clip("a1", "A", "uploads/x.png"),
    clip("b1", "B", "uploads/a.png"),
    clip("b2", "B", "uploads/a.png"),
    clip("c1", "C", "uploads/b.png"),
    clip("d1", "D", "uploads/c.png"),
    clip("e1", "E", "uploads/d.png"),
  ];
  const pickedB = marksOf(
    [anchorA, { ...anchorB, selectedJobId: "b2" }, anchorC, anchorD, anchorE],
    anchorJobs
  );
  const anchorStale = pickedB.filter((mark) => mark.stale).map((mark) => mark.id);
  assert(JSON.stringify(anchorStale) === JSON.stringify(["C"]), `only the unapproved shot between approved takes is out of date, got ${anchorStale.join(",")}`);
  assert(!pickedB.find((mark) => mark.id === "D")?.stale, "an approved shot is not out of date");
  assert(!pickedB.find((mark) => mark.id === "E")?.stale, "a shot after an approved take is not out of date");
  const openChain = marksOf(
    [anchorA, { ...anchorB, selectedJobId: "b2" }, anchorC, { ...anchorD, approvedJobId: undefined }, anchorE],
    anchorJobs
  );
  const openIds = openChain.filter((mark) => mark.stale).map((mark) => mark.id);
  assert(
    JSON.stringify(openIds) === JSON.stringify(["C", "D", "E"]),
    `without approval the rest of the chain is out of date, got ${openIds.join(",")}`
  );

  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const approveProject = storage.createProject("Approve take");
  const stills = ["red", "blue", "green", "gray", "white"].map((color) =>
    storage.saveUpload(approveProject.id, `${color}.png`, solidPng(dataDir, `approve-${color}.png`, color))
  );
  const approveShots = stills.map((still, index) =>
    storage.createShot({
      projectId: approveProject.id,
      prompt: `Approve shot ${index + 1}.`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: still,
      chainFromPrevious: index > 0,
    })
  );
  const [appA, appB, appC, appD, appE] = approveShots;
  const queued = render.renderAll(approveProject.id);
  assert(queued.ok && queued.jobs.length === 5, "the approve project queues five shots");
  for (const job of queued.ok ? queued.jobs : []) await providers.startJob(job.id);
  const takeId = (shotId: string) =>
    storage
      .listJobs(approveProject.id)
      .filter((job) => job.shotId === shotId && job.kind !== "preview" && job.status === "completed")
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .at(-1);
  const approvedA = storage.approveTake(appA.id, takeId(appA.id)!.id);
  const approvedD = storage.approveTake(appD.id, takeId(appD.id)!.id);
  assert(approvedA?.approvedJobId === takeId(appA.id)!.id, "approval is stored on the shot");
  assert(approvedD?.approvedStartStamp && approvedD.approvedStartStamp.length > 10, "approval stores an image stamp, not a key");
  assert(!/sk-|fal_|r8_|whsec_|secret/i.test(JSON.stringify(approvedD)), "approval does not store an API key");
  const held = render.renderAll(approveProject.id);
  assert(held.ok && held.jobs.length === 0, "approving unchanged shots does not render them");
  const between = render.retakeShot(appB.id);
  assert(between.ok, "retake of an unapproved shot is allowed");
  const blockedIds = (between.ok ? between.jobs : []).map((job) => job.shotId);
  assert(
    JSON.stringify(blockedIds) === JSON.stringify([appB.id, appC.id]),
    `retake stops at the next approved take, got ${blockedIds.join(",")}`
  );
  const midStale = staleOf(approveProject.id);
  assert(midStale.includes(appC.id), "the unapproved shot after the retake is out of date");
  assert(!midStale.includes(appD.id) && !midStale.includes(appE.id), "approved D and the shot after it stay current");
  assert(!midStale.includes(appA.id), "the approved opening shot is not out of date");
  for (const job of between.ok ? between.jobs : []) await providers.startJob(job.id);
  assert(staleOf(approveProject.id).length === 0, "finishing the in-between shots clears the mark");
  const stitchBefore = await stitch.stitchProject(approveProject.id);
  assert(stitchBefore.includedJobIds.includes(approvedD!.approvedJobId!), "the stitch uses the approved take");
  const dBefore = approvedD!.approvedJobId!;
  storage.updateShot(appD.id, { prompt: "A different action for the approved shot." });
  const mismatched = storage.getShot(appD.id)!;
  const mismatchJob = storage.getJob(dBefore);
  assert(
    approve.approvedTakeMismatch(mismatched, mismatchJob, ""),
    "editing the prompt marks the approved take as a mismatch"
  );
  fs.writeFileSync(storage.resolveDataPath(stills[0]), solidPng(dataDir, "approve-red-next.png", "white"));
  const imageMismatch = storage.getShot(appA.id)!;
  assert(
    approve.approvedTakeMismatch(imageMismatch, storage.getJob(imageMismatch.approvedJobId!), ""),
    "replacing the image bytes marks the approved take as a mismatch"
  );
  const quiet = render.renderAll(approveProject.id);
  const quietIds = (quiet.ok ? quiet.jobs : []).map((job) => job.shotId);
  assert(quiet.ok && quietIds.length === 0, `render all does not re-render a mismatched approved shot, got ${quietIds.join(",")}`);
  assert(
    quiet.ok && quiet.skipped.some((item) => item.shotId === appA.id && item.reason === APPROVED_HOLD_REASON),
    "render all says the approved take was kept"
  );
  const asked = render.renderShot(appD.id, { force: true });
  assert(!asked.ok && asked.needsApprovalConfirm, "re-render asks before replacing an approved take");
  assert(!asked.ok && /approved take no longer matches this shot/i.test(asked.error), "the ask uses the mismatch sentence");
  assert(storage.getShot(appD.id)?.approvedJobId === dBefore, "the ask did not clear approval");
  const replaced = render.renderShot(appD.id, { force: true, confirmApproved: true });
  assert(replaced.ok && replaced.jobs.length === 1 && replaced.jobs[0]?.shotId === appD.id, "confirming re-renders only that shot");
  assert(!storage.getShot(appD.id)?.approvedJobId, "confirming clears approval");
  await providers.startJob(replaced.ok ? replaced.jobs[0].id : "");
  storage.approveTake(appD.id, takeId(appD.id)!.id);
  const refusedA = render.retakeShot(appA.id);
  assert(!refusedA.ok && refusedA.needsApprovalConfirm, "retake asks before replacing an approved shot");
  const retakeA = render.retakeShot(appA.id, { confirmApproved: true });
  const retakeAIds = (retakeA.ok ? retakeA.jobs : []).map((job) => job.shotId);
  assert(
    retakeA.ok && JSON.stringify(retakeAIds) === JSON.stringify([appA.id, appB.id, appC.id]),
    `a confirmed retake stops at the next approved take, got ${retakeAIds.join(",")}`
  );
  assert(storage.getShot(appD.id)?.approvedJobId, "the downstream approved take stays approved");
  for (const job of retakeA.ok ? retakeA.jobs : []) await providers.startJob(job.id);
  const huntBlocked = render.huntShot(appD.id, 2);
  assert(!huntBlocked.ok && huntBlocked.needsApprovalConfirm, "try seeds asks when the shot is approved");
  const huntedApproved = render.huntShot(appD.id, 2, { confirmApproved: true });
  assert(huntedApproved.ok && huntedApproved.jobs.length === 2, "confirmed try seeds keeps extra takes");
  assert(storage.getShot(appD.id)?.approvedJobId, "try seeds does not clear approval");
  for (const job of huntedApproved.ok ? huntedApproved.jobs : []) await providers.startJob(job.id);
  const finalStitch = await stitch.stitchProject(approveProject.id);
  assert(
    finalStitch.includedJobIds.includes(storage.getShot(appD.id)?.approvedJobId ?? ""),
    "the stitch still uses the approved take after try seeds"
  );
  assert(
    fs.statSync(storage.resolveDataPath(finalStitch.outputPath)).size > 1000,
    "the approved stitch is an mp4 with no API key"
  );
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "approval tests did not need a provider key");

  const edit = await import("../src/lib/edit-export");
  const { createHash } = await import("crypto");
  const JSZip = (await import("jszip")).default;
  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const editProject = storage.createProject("Edit export");
  storage.updateProject(editProject.id, {
    styleBase: "cool dusk grade",
    seamMode: "cut",
    chainTrimStartFrames: 1,
  });
  const editStills = ["red", "blue", "green"].map((color) =>
    storage.saveUpload(editProject.id, `edit-${color}.png`, solidPng(dataDir, `edit-${color}.png`, color))
  );
  const editPrompts = ["Lanterns over the water", "Boat crosses the frame", "Dock lights fade"];
  const editShots = editPrompts.map((prompt, index) =>
    storage.createShot({
      projectId: editProject.id,
      prompt,
      presetId: "slow-zoom-in",
      durationSec: 2,
      startImagePath: editStills[index],
      chainFromPrevious: index === 1,
    })
  );
  storage.updateShot(editShots[2].id, { seamMode: "crossfade", seamFadeSec: 0.5 });
  async function renderEditShot(shotId: string, force = false) {
    const result = render.renderShot(shotId, force ? { force: true } : undefined);
    assert(result.ok && result.jobs.length === 1, `edit render failed: ${result.ok ? "no job" : result.error}`);
    if (!result.ok) throw new Error("unreachable");
    await providers.startJob(result.jobs[0].id);
    return result.jobs[0].id;
  }
  const editV1 = await renderEditShot(editShots[0].id);
  const editV2 = await renderEditShot(editShots[0].id, true);
  const editV3 = await renderEditShot(editShots[0].id, true);
  assert(edit.takeFilename(1, 1) === "SH010_v01.mp4", "shot 1 version 1 is SH010_v01");
  assert(edit.takeFilename(1, 3) === "SH010_v03.mp4", "shot 1 version 3 is SH010_v03");
  assert(edit.takeFilename(1, 1) !== edit.takeFilename(1, 3), "versions do not share a filename");
  const approvedEdit = storage.approveTake(editShots[0].id, editV3);
  assert(approvedEdit?.approvedJobId === editV3, "the third take is the approved one");
  const editShot2Job = await renderEditShot(editShots[1].id);
  const editShot3Job = await renderEditShot(editShots[2].id);
  const chainedShot = storage.getShot(editShots[1].id);
  assert(chainedShot?.chainedFromJobId === editV3, "the chained shot started from the approved take");
  const huntedEdit = render.huntShot(editShots[0].id, 2, { confirmApproved: true });
  assert(huntedEdit.ok && huntedEdit.jobs.length === 2, "two later seeds stay as takes");
  for (const job of huntedEdit.ok ? huntedEdit.jobs : []) await providers.startJob(job.id);
  assert(storage.getShot(editShots[0].id)?.approvedJobId === editV3, "later seeds do not replace the approved take");
  const shot1Takes = edit.orderedTakes(
    storage.listJobs(editProject.id).filter(
      (job) =>
        job.shotId === editShots[0].id &&
        job.kind !== "preview" &&
        job.status === "completed" &&
        job.outputPath
    )
  );
  assert(shot1Takes.length === 5, `shot 1 keeps five takes, got ${shot1Takes.length}`);
  assert(edit.takeVersion(shot1Takes, editV1) === 1, "oldest take stays v01");
  assert(edit.takeVersion(shot1Takes, editV2) === 2, "middle take stays v02");
  assert(edit.takeVersion(shot1Takes, editV3) === 3, "approved take stays v03");
  assert(edit.takeVersion(shot1Takes, shot1Takes[4].id) === 5, "newest take is v05 and is not the export");

  const falSecret = "fal-secret-SHOULD-NOT-LEAK-9f3a";
  const headerSecret = "Bearer header-SHOULD-NOT-LEAK-77";
  const urlSecret = "https://gpu.example.test/should-not-leak";
  const replicateSecret = "r8_should-not-leak-token-value";
  process.env.FAL_KEY = falSecret;
  process.env.COMFYUI_AUTH_HEADER = headerSecret;
  process.env.COMFYUI_BASE_URL = urlSecret;
  process.env.REPLICATE_API_TOKEN = replicateSecret;
  try {
    for (const id of [editV3, editShot2Job, editShot3Job]) {
      storage.updateJob(id, {
        error: falSecret,
        remoteId: headerSecret,
        providerNote: urlSecret,
        characterNote: replicateSecret,
      });
    }
    storage.updateJob(editShot3Job, {
      provider: "comfyui",
      modelName: "ComfyUI Wan 2.2 TI2V-5B",
    });
    storage.createJob({
      projectId: editProject.id,
      shotId: editShots[0].id,
      prompt: `PREVIEW_SHOULD_NOT_EXPORT ${falSecret}`,
      presetId: "slow-zoom-in",
      provider: "mock",
      kind: "preview",
      status: "completed",
      imagePath: editStills[0],
      error: headerSecret,
      providerNote: urlSecret,
    });

    const packed = await edit.buildEditExport(editProject.id);
    const again = await edit.buildEditExport(editProject.id);
    const zip = await JSZip.loadAsync(packed.bytes);
    const againZip = await JSZip.loadAsync(again.bytes);
    const entryNames = (archive: JSZip) =>
      Object.keys(archive.files)
        .filter((name) => !archive.files[name].dir)
        .sort();
    const names = entryNames(zip);
    const againNames = entryNames(againZip);
    assert(
      JSON.stringify(names) === JSON.stringify(["SH010_v03.json", "SH010_v03.mp4", "SH020_v01.json", "SH020_v01.mp4", "SH030_v01.json", "SH030_v01.mp4", "contact-sheet.png", "cut.edl"]),
      `edit zip names: ${names.join(", ")}`
    );
    assert(JSON.stringify(againNames) === JSON.stringify(names), "a second export keeps the same names");
    assert(!names.includes("SH010_v01.mp4") && !names.includes("SH010_v05.mp4"), "earlier and later versions are not overwritten or substituted");

    const edl = packed.edl;
    assert(edl.includes("FCM: NON-DROP FRAME"), "EDL declares non-drop");
    assert(edl.includes("* FROM CLIP NAME: SH010_v03.mp4"), "EDL points at SH010_v03");
    assert(edl.includes("* FROM CLIP NAME: SH020_v01.mp4"), "EDL points at SH020_v01");
    assert(edl.includes("* FROM CLIP NAME: SH030_v01.mp4"), "EDL points at SH030_v01");
    assert(/not a Premiere or Resolve project/i.test(edl), "EDL says it is not an NLE project");
    assert(/review codec, not a mastering codec/i.test(edl), "EDL says mp4 is a review codec");
    assert(!/character lock|lip-sync a performance|long film ready/i.test(edl), "EDL makes no lock or long-film promise");

    function tc(frame: number): string {
      const fps = 24;
      const ff = frame % fps;
      const total = Math.floor(frame / fps);
      const ss = total % 60;
      const mm = Math.floor(total / 60) % 60;
      const hh = Math.floor(total / 3600);
      const pad = (value: number) => String(value).padStart(2, "0");
      return `${pad(hh)}:${pad(mm)}:${pad(ss)}:${pad(ff)}`;
    }
    function framesOf(value: string): number {
      const [hh, mm, ss, ff] = value.split(":").map(Number);
      return ((hh * 60 + mm) * 60 + ss) * 24 + ff;
    }
    const eventRe =
      /^(\d+)\s+(\S+)\s+V\s+([CD])\s+(?:(\d+)\s+)?(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)\s+(\d\d:\d\d:\d\d:\d\d)\s*$/;
    const events = edl
      .split("\n")
      .map((line) => eventRe.exec(line.trim()))
      .filter((match): match is RegExpExecArray => Boolean(match));
    assert(events.length === 3, `EDL has three events, got ${events.length}`);
    const frameOfJob = (id: string) => frameCountOf(storage.resolveDataPath(storage.getJob(id)!.outputPath!));
    const frames1 = frameOfJob(editV3);
    const frames2 = frameOfJob(editShot2Job);
    const frames3 = frameOfJob(editShot3Job);
    assert(events[0][2] === "SH010_v03" && events[0][3] === "C", "first event is a cut of SH010_v03");
    assert(events[0][5] === tc(0) && events[0][6] === tc(frames1), "first source in/out");
    assert(events[0][7] === tc(0) && events[0][8] === tc(frames1), "first record in/out");
    assert(events[1][2] === "SH020_v01" && events[1][3] === "C", "second event is a hard cut");
    assert(events[1][5] === "00:00:00:01", `chained hard cut trims one frame, source in ${events[1][5]}`);
    assert(framesOf(events[1][6]) - framesOf(events[1][5]) === frames2 - 1, "trim keeps the rest of the clip");
    assert(framesOf(events[1][7]) === frames1, "hard cut starts where the previous shot ends");
    assert(framesOf(events[1][8]) - framesOf(events[1][7]) === frames2 - 1, "record duration matches the trimmed clip");
    assert(events[2][2] === "SH030_v01" && events[2][3] === "D", "third event is a dissolve");
    assert(Number(events[2][4]) === 12, `0.5s crossfade is 12 frames at 24 fps, got ${events[2][4]}`);
    assert(events[2][5] === tc(0) && framesOf(events[2][6]) === frames3, "dissolve uses the whole next clip");
    const overlap = framesOf(events[1][8]) - framesOf(events[2][7]);
    assert(overlap === 12, `dissolve overlaps the previous shot by 12 frames, got ${overlap}`);
    assert(framesOf(events[2][8]) - framesOf(events[2][7]) === frames3, "dissolve record duration is the clip");

    const manifest1 = packed.manifests.find((item) => item.filename === "SH010_v03.mp4");
    const manifest2 = packed.manifests.find((item) => item.shot === "SH020");
    const manifest3 = packed.manifests.find((item) => item.shot === "SH030");
    assert(manifest1 && manifest2 && manifest3, "one manifest per exported take");
    assert(manifest1.provider === "mock" && manifest1.comfyuiWorkflowName === null, "mock has no workflow name");
    assert(manifest1.sharedStyleText === "cool dusk grade", "shared style text is in the manifest");
    assert(
      manifest1.prompt.includes("cool dusk grade") && manifest1.prompt.includes("Lanterns over the water"),
      "manifest prompt is the take prompt"
    );
    assert(manifest1.chainSource === null, "an unchained shot has no chain source");
    assert(typeof manifest1.seed === "number", "seed is recorded");
    assert(manifest1.frames === frames1 && manifest1.fps === 24, "frames and fps come from the file");
    assert(manifest1.width > 0 && manifest1.height > 0 && manifest1.size === `${manifest1.width}x${manifest1.height}`, "size is recorded");
    const stillHash = createHash("sha256")
      .update(fs.readFileSync(storage.resolveDataPath(storage.getJob(editV3)!.imagePath)))
      .digest("hex");
    assert(manifest1.sourceStillSha256 === stillHash, "source still hash");
    assert(manifest2.chainSource?.fromFilename === "SH010_v03.mp4", "chain source names the approved take");
    assert(manifest2.chainSource?.fromShot === "SH010" && manifest2.chainSource.framesBack === 0, "chain source is the last frame of SH010");
    assert(/last frame/.test(manifest2.chainSource?.frame || ""), "chain source says last frame");
    const chainedHash = createHash("sha256")
      .update(fs.readFileSync(storage.resolveDataPath(storage.getJob(editShot2Job)!.imagePath)))
      .digest("hex");
    assert(manifest2.sourceStillSha256 === chainedHash, "chained take hashes the still it used");
    assert(manifest3.provider === "comfyui", "provider is the take's provider");
    assert(
      manifest3.comfyuiWorkflowName === "Wan 2.2 TI2V-5B (workflows/comfyui-wan22-ti2v-5b.api.json)",
      `workflow name: ${manifest3.comfyuiWorkflowName}`
    );
    assert(manifest3.chainSource === null, "the crossfade shot was not chained");

    const exportedText = [
      edl,
      ...packed.manifests.map((item) => JSON.stringify(item)),
      names.join("\n"),
    ].join("\n");
    for (const secret of [falSecret, headerSecret, urlSecret, replicateSecret]) {
      assert(!exportedText.includes(secret), "export included a secret");
    }
    assert(!exportedText.includes("PREVIEW_SHOULD_NOT_EXPORT"), "preview clips stay out of the edit export");
    assert(!/FAL_KEY|REPLICATE_API_TOKEN|COMFYUI_AUTH_HEADER|COMFYUI_BASE_URL|Authorization/i.test(exportedText), "export names no key or header");
    assert(!process.env.FAL_KEY || !exportedText.includes(process.env.FAL_KEY), "FAL_KEY value is absent");

    const editStitch = await stitch.stitchProject(editProject.id);
    assert(editStitch.includedJobIds[0] === editV3, "the stitch uses the same approved take as the export");
    assert(editStitch.seams[0]?.mode === "cut" && editStitch.seams[0].droppedFrames === 1, "stitch trims one frame on the hard cut");
    assert(
      editStitch.seams[1]?.mode === "crossfade" && editStitch.seams[1].fadeSec === 0.5,
      "stitch crossfade is 0.5s"
    );
    assert(fs.statSync(storage.resolveDataPath(editStitch.outputPath)).size > 1000, "mock stitch still writes an mp4");
  } finally {
    delete process.env.FAL_KEY;
    delete process.env.COMFYUI_AUTH_HEADER;
    delete process.env.COMFYUI_BASE_URL;
    delete process.env.REPLICATE_API_TOKEN;
  }
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN && !process.env.COMFYUI_AUTH_HEADER, "edit export did not need a provider key");

  const conform = await import("../src/lib/conform");
  const { CONFORM_HONESTY } = await import("../src/lib/types");
  assert(conform.majorityFps([16, 16, 24]) === 16, "majority fps is 16 when 16 leads");
  assert(conform.majorityFps([16, 24]) === 24, "an fps tie uses the higher rate");
  assert(conform.majorityFps([25, 25, 16, 16]) === 25, "an fps tie of 25 and 16 uses 25");
  assert(conform.majorityFps([24, 30, 30, 24]) === 30, "30 wins a tie with 24");
  assert(conform.majorityFps([23.976, 24.2, 16]) === 24, "rates near 24 count as 24");
  const larger = conform.majoritySize([
    { width: 1280, height: 720 },
    { width: 1920, height: 1080 },
  ]);
  assert(larger.width === 1920 && larger.height === 1080, "a size tie uses the larger frame");
  const common = conform.majoritySize([
    { width: 1280, height: 720 },
    { width: 1280, height: 720 },
    { width: 640, height: 480 },
  ]);
  assert(common.width === 1280 && common.height === 720, "majority size is 1280x720");
  const wide = conform.letterboxFit(1920, 800, 1280, 720);
  assert(wide.letterboxed && !wide.pillarboxed, "a wide frame is letterboxed");
  assert(wide.width === 1280 && wide.height === 533 && wide.padX === 0 && wide.padY === 93, "letterbox math");
  assert(Math.abs(wide.width / wide.height - 1920 / 800) < 0.01, "letterbox keeps the aspect ratio");
  const square = conform.letterboxFit(640, 640, 1280, 720);
  assert(square.pillarboxed && !square.letterboxed && square.padX === 280 && square.padY === 0, "a square frame is pillarboxed");
  const sameFit = conform.letterboxFit(1280, 720, 1280, 720);
  assert(!sameFit.letterboxed && !sameFit.pillarboxed && sameFit.padX === 0 && sameFit.padY === 0, "a matching frame is not padded");
  assert(conform.conformVideoFilter(1280, 720, 24) === conform.HISTORIC_NORMALIZE, "24 fps 1280x720 keeps the old filter");
  const rateFilter = conform.conformVideoFilter(1920, 1080, 25);
  assert(rateFilter.includes("fps=25") && rateFilter.includes("force_original_aspect_ratio=decrease"), "conform filter sets fps and pads");
  assert(!rateFilter.includes("setpts"), "conform filter does not speed the clip with setpts");
  assert(conform.silenceForClip(false, true) && !conform.silenceForClip(true, true) && !conform.silenceForClip(false, false), "silence is added only for a silent clip in a mixed cut");
  assert(conform.loudnessOn(null, true) && !conform.loudnessOn(null, false), "loudness defaults on only when a clip has audio");
  assert(conform.loudnessOn(false, true) === false && conform.loudnessOn(true, false) === false, "loudness can be turned off, and stays off with no audio");
  const labelPlan = conform.planTakeConform(
    { outputFps: null, outputWidth: null, outputHeight: null, loudnessNormalize: null },
    [
      { shotId: "wide", fps: 16, width: 1920, height: 800, hasAudio: true },
      { shotId: "a", fps: 24, width: 1280, height: 720, hasAudio: true },
      { shotId: "b", fps: 24, width: 1280, height: 720, hasAudio: true },
    ]
  );
  assert(labelPlan.fps === 24 && labelPlan.width === 1280 && labelPlan.height === 720, "plan uses majority 24 fps and 1280x720");
  assert(labelPlan.shots[0].label === "16 fps → 24 fps, letterboxed", `conform label: ${labelPlan.shots[0].label}`);
  assert(labelPlan.shots[1].label === null, "a matching clip has no conform label");
  assert(/duplicating or dropping frames/.test(labelPlan.summary), "the summary says frames are duplicated or dropped");
  assert(!/character lock|lip-sync|long film/i.test(labelPlan.summary), "the summary does not claim a lock");
  assert(/duplicating or dropping frames/.test(CONFORM_HONESTY) && /not by speeding/i.test(CONFORM_HONESTY), "copy says the rate change is not a speed change");
  assert(/does not lock a character/i.test(CONFORM_HONESTY) && /lip-sync/i.test(CONFORM_HONESTY) && /long film/i.test(CONFORM_HONESTY), "conform copy keeps the lock out of scope");
  const tied = conform.planTakeConform(
    { outputFps: null, outputWidth: null, outputHeight: null, loudnessNormalize: null },
    [
      { shotId: "slow", fps: 16, width: 640, height: 480, hasAudio: false },
      { shotId: "fast", fps: 24, width: 1280, height: 720, hasAudio: true },
    ]
  );
  assert(tied.fps === 24, "one 16 and one 24 conform to 24");
  assert(tied.shots[0].label === "16 fps → 24 fps, pillarboxed, silence added", `mixed label: ${tied.shots[0].label}`);
  assert(tied.loudness, "mixed audio turns loudness on");
  const projectTarget = conform.resolveConformTarget(
    { outputFps: 25, outputWidth: 1920, outputHeight: 1080 },
    [{ fps: 16, width: 640, height: 480 }]
  );
  assert(projectTarget.fps === 25 && projectTarget.fpsSource === "project", "a project fps override wins");
  assert(projectTarget.width === 1920 && projectTarget.height === 1080 && projectTarget.sizeSource === "project", "a project size override wins");
  const silentArgs = stitch.conformClipArgs({
    src: "silent.mp4",
    dest: "out.mp4",
    videoFilter: conform.HISTORIC_NORMALIZE,
    withAudio: true,
    hasAudio: false,
  });
  assert(silentArgs.some((arg) => arg.includes("anullsrc")), "a silent clip in a mixed cut gets a silent audio source");
  assert(silentArgs.includes("-shortest"), "silence is trimmed to the video");
  const quietArgs = stitch.conformClipArgs({
    src: "silent.mp4",
    dest: "out.mp4",
    videoFilter: conform.HISTORIC_NORMALIZE,
    withAudio: false,
    hasAudio: false,
  });
  assert(quietArgs.includes("-an") && !quietArgs.some((arg) => arg.includes("anullsrc")), "an all-silent cut stays video only");
  const at25 = edit.timelineEvents(
    [
      { filename: "a.mp4", frames: 25 },
      { filename: "b.mp4", frames: 25 },
    ],
    [{ mode: "crossfade", fadeSec: 0.5, droppedFrames: 0 }],
    25
  );
  assert(at25[1].dissolveFrames === 13, "a 0.5s dissolve is 13 frames at 25 fps");
  assert(edit.dissolveFrames(0.5, 24) === 12, "the same dissolve is 12 frames at 24 fps");
  assert(edit.framesToTimecode(25, 25) === "00:00:01:00", "25 frames at 25 fps is one second");
  assert(edit.framesToTimecode(25, 24) === "00:00:01:01", "25 frames at 24 fps is not the same timecode");
  assert(edit.formatCmx3600("Rate", at25, 25).includes("Timecode is 25 fps non-drop"), "EDL names the conformed rate");
  assert(
    edit.formatCmx3600("Rate", at25, 25).includes(
      "Frame rate changes by duplicating or dropping frames, not by speeding a clip up."
    ),
    "an EDL with smooth frame rate off keeps the duplication sentence"
  );
  assert(!edit.formatCmx3600("Rate", at25, 25).includes("minterpolate"), "an EDL with smooth frame rate off does not name minterpolate");
  const smoothEdl = edit.formatCmx3600("Rate", at25, 25, true);
  assert(/original takes/.test(smoothEdl) && /minterpolate/.test(smoothEdl), "an EDL with smooth frame rate on names the original takes");
  assert(/not RIFE or FILM/.test(smoothEdl) && /does not add detail/.test(smoothEdl), "the EDL says what interpolation does not do");
  assert(!/character lock/.test(smoothEdl), "the EDL does not claim a character lock");

  const smoothFilter = conform.conformVideoFilter(160, 90, 24, { smooth: true });
  assert(conform.conformVideoFilter(160, 90, 24) === "scale=160:90:force_original_aspect_ratio=decrease,pad=160:90:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24,format=yuv420p", "smooth off keeps the fps filter");
  assert(smoothFilter.includes("mi_mode=mci") && smoothFilter.includes("minterpolate"), "smooth uses motion-compensated interpolation");
  assert(smoothFilter.includes(",fps=24"), "the fps filter after minterpolate keeps the length");
  assert(!smoothFilter.includes("setpts"), "smooth does not speed the clip with setpts");
  assert(conform.useMotionInterpolation({ fps: 16, durationSec: 1 }, 24, false) === false, "the option off does not interpolate");
  assert(conform.useMotionInterpolation({ fps: 16, durationSec: 1 }, 24, true) === true, "a 16 fps clip is raised");
  assert(conform.useMotionInterpolation({ fps: 24, durationSec: 1 }, 24, true) === false, "a matching rate is not interpolated");
  assert(conform.useMotionInterpolation({ fps: 30, durationSec: 1 }, 24, true) === false, "a higher rate is dropped, not interpolated");
  assert(conform.useMotionInterpolation({ fps: 16, durationSec: 1 / 16 }, 24, true) === false, "a single frame stays duplicated");
  const smoothPlan = conform.planTakeConform(
    { outputFps: 24, outputWidth: 160, outputHeight: 90, loudnessNormalize: null, smoothFps: true },
    [
      { shotId: "slow", fps: 16, width: 160, height: 90, hasAudio: false, durationSec: 1 },
      { shotId: "mock", fps: 24, width: 1280, height: 720, hasAudio: false, durationSec: 1 },
    ]
  );
  assert(smoothPlan.fps === 24, "the smooth plan targets 24 fps");
  assert(
    smoothPlan.shots[0].label === "16 fps → 24 fps, motion interpolation",
    `smooth label: ${smoothPlan.shots[0].label}`
  );
  assert(smoothPlan.shots[1].label === "scaled", `the 24 fps clip is only scaled: ${smoothPlan.shots[1].label}`);
  assert(/minterpolate/.test(smoothPlan.summary) && /not RIFE or FILM/.test(smoothPlan.summary), "the plan names minterpolate and its limit");
  assert(/not by speeding a clip up/.test(smoothPlan.summary), "the plan says the length is not a speed change");
  const mixedCut = stitch.hardCutFilterComplex(
    [0, 0],
    [conform.conformVideoFilter(160, 90, 24, { smooth: true }), conform.conformVideoFilter(160, 90, 24)]
  ).split(";");
  assert(mixedCut[0].includes("minterpolate") && !mixedCut[1].includes("minterpolate"), "only the low-rate input is interpolated");
  assert(!stitch.hardCutFilterComplex([0, 0]).includes("minterpolate"), "the default hard cut does not interpolate");

  const smoothProject = storage.createProject("Smooth frame rate");
  assert(storage.getProject(smoothProject.id)?.smoothFps === false, "a new project leaves smooth frame rate off");
  const smoothStill = storage.saveUpload(smoothProject.id, "still.png", solidPng(dataDir, "smooth-still.png", "teal"));
  storage.updateProject(smoothProject.id, {
    outputFps: 24,
    outputWidth: 160,
    outputHeight: 90,
    chainTrimStartFrames: 0,
    seamMode: "cut",
  });
  const slowShot = storage.createShot({
    projectId: smoothProject.id,
    prompt: "A 16 fps moving plate.",
    presetId: "slow-zoom-in",
    durationSec: 1,
    startImagePath: smoothStill,
  });
  const mockShot = storage.createShot({
    projectId: smoothProject.id,
    prompt: "A 24 fps Mock move.",
    presetId: "pan-right",
    durationSec: 1,
    startImagePath: smoothStill,
  });
  const slowFile = storage.absoluteOutputPath(smoothProject.id, "plate-16.mp4");
  runFfmpegSync([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc2=size=160x90:rate=16:duration=1",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    slowFile.abs,
  ]);
  const slowJob = storage.createJob({
    projectId: smoothProject.id,
    shotId: slowShot.id,
    prompt: slowShot.prompt,
    presetId: slowShot.presetId,
    provider: "mock",
    status: "completed",
    imagePath: smoothStill,
    durationSec: 1,
  });
  storage.updateJob(slowJob.id, { status: "completed", outputPath: slowFile.rel, progress: 100 });
  const mockJob = storage.createJob({
    projectId: smoothProject.id,
    shotId: mockShot.id,
    prompt: mockShot.prompt,
    presetId: mockShot.presetId,
    provider: "mock",
    status: "queued",
    imagePath: smoothStill,
    durationSec: 1,
  });
  await providers.startJob(mockJob.id);
  const mockDone = storage.getJob(mockJob.id);
  assert(mockDone?.status === "completed" && mockDone.outputPath, `Mock clip did not render (${mockDone?.status} ${mockDone?.error ?? ""})`);
  const ffmpegLib = await import("../src/lib/ffmpeg");
  const slowInfo = ffmpegLib.probeVideoStream(slowFile.abs);
  const mockInfo = ffmpegLib.probeVideoStream(storage.resolveDataPath(mockDone!.outputPath!));
  assert(Math.round(slowInfo.fps) === 16 && slowInfo.frames === 16, `the ffmpeg plate is 16 fps, got ${slowInfo.fps} fps ${slowInfo.frames} frames`);
  assert(Math.round(mockInfo.fps) === 24, `the Mock clip is 24 fps, got ${mockInfo.fps}`);
  const offSmooth = await stitch.stitchProject(smoothProject.id);
  storage.updateProject(smoothProject.id, { smoothFps: true });
  assert(storage.getProject(smoothProject.id)?.smoothFps === true, "the project can turn smooth frame rate on");
  const onSmooth = await stitch.stitchProject(smoothProject.id);
  const smoothOffAbs = storage.resolveDataPath(offSmooth.outputPath);
  const smoothOnAbs = storage.resolveDataPath(onSmooth.outputPath);
  const offInfo = ffmpegLib.probeVideoStream(smoothOffAbs);
  const onInfo = ffmpegLib.probeVideoStream(smoothOnAbs);
  assert(Math.round(offInfo.fps) === 24 && Math.round(onInfo.fps) === 24, `both stitches are 24 fps, off ${offInfo.fps} on ${onInfo.fps}`);
  assert(offInfo.width === 160 && offInfo.height === 90 && onInfo.width === 160 && onInfo.height === 90, "both stitches use the target size");
  const frame = 1 / 24;
  assert(
    Math.abs(offSmooth.durationSec - onSmooth.durationSec) <= frame + 0.01,
    `smooth duration ${onSmooth.durationSec} differs from off ${offSmooth.durationSec} by more than a frame`
  );
  assert(offSmooth.smooth.active === false && /duplicating frames/.test(offSmooth.smooth.summary), "off says frames are duplicated");
  assert(!/minterpolate/.test(offSmooth.smooth.summary), "off does not claim interpolation");
  assert(onSmooth.smooth.active === true, "on reports smooth frame rate");
  assert(onSmooth.smooth.shots.some((shot) => shot.shotId === slowShot.id && shot.method === "minterpolate"), "the 16 fps shot was interpolated");
  assert(onSmooth.smooth.shots.some((shot) => shot.shotId === mockShot.id && shot.method === "unchanged"), "the Mock shot was already at the target rate");
  assert(/minterpolate/.test(onSmooth.smooth.summary) && /Clip length is unchanged/.test(onSmooth.smooth.summary), "the summary says the length is unchanged");
  assert(/not RIFE or FILM/.test(onSmooth.smooth.summary) && /does not add detail/.test(onSmooth.smooth.summary), "the summary says what this is not");
  const onManifest = JSON.parse(fs.readFileSync(storage.resolveDataPath(onSmooth.manifestPath), "utf8")) as {
    smooth: { summary: string; active: boolean };
  };
  assert(onManifest.smooth.summary === onSmooth.smooth.summary && onManifest.smooth.active === true, "the stitch manifest repeats the smooth summary");
  const span = Math.round(slowInfo.durationSec * 24);
  function rawFrames(file: string, count: number): Buffer[] {
    const probe = spawnSync(
      "ffmpeg",
      ["-v", "error", "-i", file, "-frames:v", String(count), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
      { maxBuffer: 160 * 90 * 3 * count + 65536 }
    );
    if (probe.status !== 0) throw new Error(probe.stderr?.toString() || "raw frames failed");
    const data = probe.stdout as Buffer;
    const size = 160 * 90 * 3;
    const frames: Buffer[] = [];
    for (let index = 0; index < count; index += 1) {
      const chunk = data.subarray(index * size, (index + 1) * size);
      if (chunk.length !== size) throw new Error(`frame ${index} of ${file} is short`);
      frames.push(chunk);
    }
    return frames;
  }
  function meanAbs(a: Buffer, b: Buffer): number {
    let sum = 0;
    for (let index = 0; index < a.length; index += 1) sum += Math.abs(a[index] - b[index]);
    return sum / a.length;
  }
  const offFrames = rawFrames(smoothOffAbs, span);
  const onFrames = rawFrames(smoothOnAbs, span);
  const duplicated: number[] = [];
  for (let index = 0; index < span - 1; index += 1) {
    if (meanAbs(offFrames[index], offFrames[index + 1]) < 0.5) duplicated.push(index);
  }
  assert(duplicated.length >= 3, `the off stitch should repeat frames, found ${duplicated.length}`);
  const changed = duplicated.filter((index) => meanAbs(onFrames[index], onFrames[index + 1]) > 1);
  assert(
    changed.length >= 3,
    `interpolated frames are still duplicates at ${duplicated.join(",")}`
  );
  const smoothExport = await edit.buildEditExport(smoothProject.id);
  const smoothZip = await JSZip.loadAsync(smoothExport.bytes);
  const originalName = "SH010_v01.mp4";
  const zipped = await smoothZip.file(originalName)!.async("nodebuffer");
  const sourceHash = createHash("sha256").update(fs.readFileSync(slowFile.abs)).digest("hex");
  assert(createHash("sha256").update(zipped).digest("hex") === sourceHash, "export for edit keeps the original 16 fps take");
  const zippedManifest = JSON.parse(await smoothZip.file("SH010_v01.json")!.async("string")) as {
    fps: number;
    smoothFrameRate: string;
  };
  assert(Math.round(zippedManifest.fps) === 16, "the edit manifest keeps the original frame rate");
  assert(
    /original takes/.test(zippedManifest.smoothFrameRate) && /minterpolate/.test(zippedManifest.smoothFrameRate),
    "the edit manifest says the takes were not interpolated"
  );
  assert(/not RIFE or FILM/.test(smoothExport.edl) && /original takes/.test(smoothExport.edl), "the EDL says what the stitch would apply");
  assert(!/FAL_KEY|REPLICATE_API_TOKEN/.test(smoothExport.edl + zippedManifest.smoothFrameRate), "the smooth export has no key");
  storage.updateProject(smoothProject.id, { smoothFps: false });
  const seamOff = await stitch.previewSeam(smoothProject.id, mockShot.id);
  storage.updateProject(smoothProject.id, { smoothFps: true });
  const seamOn = await stitch.previewSeam(smoothProject.id, mockShot.id);
  assert(seamOff.smooth.active === false && /duplicating frames/.test(seamOff.smooth.summary), "preview seam off duplicates frames");
  assert(seamOn.smooth.active === true && /minterpolate/.test(seamOn.smooth.summary), "preview seam on uses the same interpolation");
  assert(
    Math.abs(seamOff.durationSec - seamOn.durationSec) <= frame + 0.01,
    `preview seam duration ${seamOn.durationSec} differs from off ${seamOff.durationSec} by more than a frame`
  );
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "smooth frame rate did not need an API key");

  function conformStill(projectId: string): string {
    const rel = `uploads/${projectId}/conform-still.png`;
    const abs = path.join(dataDir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, solidPng(dataDir, `conform-still-${projectId}.png`, "red"));
    return rel;
  }

  function attachClip(
    projectId: string,
    shotId: string,
    imagePath: string,
    filename: string,
    args: string[]
  ): string {
    const { abs, rel } = storage.absoluteOutputPath(projectId, filename);
    runFfmpegSync(["-y", ...args, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "ultrafast", abs]);
    const job = storage.createJob({
      projectId,
      shotId,
      prompt: "conform clip",
      presetId: "slow-zoom-in",
      provider: "mock",
      status: "completed",
      imagePath,
    });
    storage.updateJob(job.id, { status: "completed", outputPath: rel });
    return rel;
  }

  const rateProject = storage.createProject("Conform rate", "");
  const rateStill = conformStill(rateProject.id);
  const rateShots = [0, 1, 2].map((index) =>
    storage.createShot({
      projectId: rateProject.id,
      prompt: `rate ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: rateStill,
    })
  );
  attachClip(rateProject.id, rateShots[0].id, rateStill, "rate-a.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=green:s=320x180:r=16:d=0.5",
    "-frames:v",
    "8",
    "-an",
  ]);
  attachClip(rateProject.id, rateShots[1].id, rateStill, "rate-b.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:r=16:d=0.5",
    "-frames:v",
    "8",
    "-an",
  ]);
  attachClip(rateProject.id, rateShots[2].id, rateStill, "rate-c.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=640x360:r=24:d=0.5",
    "-frames:v",
    "12",
    "-an",
  ]);
  const rateExport = await edit.buildEditExport(rateProject.id);
  assert(rateExport.edl.includes("Timecode is 16 fps non-drop"), "EDL timecode uses the majority 16 fps");
  assert(!rateExport.edl.includes("Timecode is 24 fps"), "EDL does not stay on 24 fps when the cut is 16");
  const rateInfo = (await import("../src/lib/ffmpeg")).probeVideoStream(
    storage.resolveDataPath(storage.getJob(storage.listJobs(rateProject.id).find((job) => job.shotId === rateShots[2].id)!.id)!.outputPath!)
  );
  const framesAt16 = edit.reviewFrames(rateInfo, 16);
  const framesAt24 = edit.reviewFrames(rateInfo, 24);
  assert(framesAt16 !== framesAt24, "the 24 fps clip has a different length at 16 fps");
  assert(rateExport.edl.includes(edit.framesToTimecode(framesAt16, 16)), "the 24 fps clip is timed at the conformed 16 fps");
  assert(!rateExport.edl.includes(edit.framesToTimecode(framesAt24, 24)) || edit.framesToTimecode(framesAt16, 16) !== edit.framesToTimecode(framesAt24, 24), "24 fps timecode is not the record");

  const overrideProject = storage.createProject("Conform override", "");
  storage.updateProject(overrideProject.id, { outputFps: 25 });
  assert(storage.getProject(overrideProject.id)?.outputFps === 25, "project fps is stored");
  const overrideStill = conformStill(overrideProject.id);
  const overrideShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: overrideProject.id,
      prompt: `override ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: overrideStill,
    })
  );
  storage.updateShot(overrideShots[1].id, { seamMode: "crossfade", seamFadeSec: 0.5 });
  for (const [index, shot] of overrideShots.entries()) {
    attachClip(overrideProject.id, shot.id, overrideStill, `over-${index}.mp4`, [
      "-f",
      "lavfi",
      "-i",
      `color=c=${index === 0 ? "green" : "blue"}:s=320x180:r=24:d=1`,
      "-an",
    ]);
  }
  const overrideExport = await edit.buildEditExport(overrideProject.id);
  assert(overrideExport.edl.includes("Timecode is 25 fps non-drop"), "EDL uses the project fps override");
  const overrideEvents = overrideExport.edl
    .split("\n")
    .map((line) =>
      /^(\d+)\s+(\S+)\s+V\s+([CD])\s+(?:(\d+)\s+)?(\d\d:\d\d:\d\d:\d\d)\s+/.exec(line.trim())
    )
    .filter((match): match is RegExpExecArray => Boolean(match));
  assert(overrideEvents.length === 2, "override EDL has two events");
  assert(Number(overrideEvents[1][4]) === 13, `0.5s at 25 fps is 13 frames, got ${overrideEvents[1][4]}`);
  storage.updateProject(overrideProject.id, { outputFps: null });
  assert(storage.getProject(overrideProject.id)?.outputFps == null, "clearing the fps override returns to the majority");

  const mixProject = storage.createProject("Conform mix", "");
  const mixStill = conformStill(mixProject.id);
  const mixShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: mixProject.id,
      prompt: `mix ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: mixStill,
    })
  );
  const silentRel = attachClip(mixProject.id, mixShots[0].id, mixStill, "mix-silent.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=0x00ff00:s=640x480:r=16:d=1",
    "-an",
  ]);
  const loudRel = attachClip(mixProject.id, mixShots[1].id, mixStill, "mix-loud.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=1280x720:r=24:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=1",
    "-c:a",
    "aac",
    "-shortest",
  ]);
  assert(!hasAudioStream(storage.resolveDataPath(silentRel)), "the first clip has no audio");
  assert(hasAudioStream(storage.resolveDataPath(loudRel)), "the second clip has audio");
  const mixed = await stitch.stitchProject(mixProject.id);
  const mixedAbs = storage.resolveDataPath(mixed.outputPath);
  const mixedDur = mediaDuration(mixedAbs);
  assert(mixedDur > 1.85 && mixedDur < 2.3, `mixed stitch keeps duration ${mixedDur}, it does not speed 16 fps up to 24`);
  assert(Math.abs(videoRate(mixedAbs) - 24) < 0.05, "the mixed stitch plays at the higher tie rate");
  assert(hasAudioStream(mixedAbs), "silence was added so the mixed cut has audio");
  const edge = (() => {
    const png = path.join(dataDir, `edge-${probeSeq++}.png`);
    runFfmpegSync(["-y", "-i", mixedAbs, "-vf", "crop=16:16:0:240", "-frames:v", "1", png]);
    try {
      return averageRgb(png);
    } finally {
      fs.rmSync(png, { force: true });
    }
  })();
  const middle = (() => {
    const png = path.join(dataDir, `mid-${probeSeq++}.png`);
    runFfmpegSync(["-y", "-i", mixedAbs, "-vf", "crop=16:16:632:352", "-frames:v", "1", png]);
    try {
      return averageRgb(png);
    } finally {
      fs.rmSync(png, { force: true });
    }
  })();
  assert(edge.r < 30 && edge.g < 30 && edge.b < 30, "pillarbox pad is black instead of a stretched frame");
  assert(isGreen(middle), "the picture sits inside the pillarbox");
  const mixedLufs = integratedLufs(mixedAbs);
  assert(mixedLufs < -16, `EBU R128 brought the mixed cut down, measured ${mixedLufs}`);

  const fadeProject = storage.createProject("Conform fade", "");
  const fadeStill = conformStill(fadeProject.id);
  const fadeShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: fadeProject.id,
      prompt: `fade ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: fadeStill,
    })
  );
  storage.updateShot(fadeShots[1].id, { seamMode: "crossfade", seamFadeSec: 0.5 });
  attachClip(fadeProject.id, fadeShots[0].id, fadeStill, "fade-silent.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=red:s=320x180:r=24:d=1",
    "-an",
  ]);
  attachClip(fadeProject.id, fadeShots[1].id, fadeStill, "fade-audio.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=blue:s=320x180:r=24:d=1",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=330:sample_rate=48000:duration=1",
    "-c:a",
    "aac",
    "-shortest",
  ]);
  const fadedMix = await stitch.stitchProject(fadeProject.id);
  const fadedMixAbs = storage.resolveDataPath(fadedMix.outputPath);
  assert(hasAudioStream(fadedMixAbs), "a crossfade between a silent clip and an audio clip keeps audio");
  const fadedMixDur = mediaDuration(fadedMixAbs);
  assert(fadedMixDur > 1.2 && fadedMixDur < 1.9, `crossfade duration ${fadedMixDur} stays near 1.5s`);

  const loudProject = storage.createProject("Conform loudness", "");
  const loudStill = conformStill(loudProject.id);
  const loudShot = storage.createShot({
    projectId: loudProject.id,
    prompt: "loud",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: loudStill,
  });
  attachClip(loudProject.id, loudShot.id, loudStill, "loud.mp4", [
    "-f",
    "lavfi",
    "-i",
    "color=c=gray:s=320x180:r=24:d=2",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000:duration=2",
    "-c:a",
    "aac",
    "-shortest",
  ]);
  storage.updateProject(loudProject.id, { loudnessNormalize: false });
  const rawStitch = await stitch.stitchProject(loudProject.id);
  const rawLufs = integratedLufs(storage.resolveDataPath(rawStitch.outputPath));
  storage.updateProject(loudProject.id, { loudnessNormalize: null });
  const normStitch = await stitch.stitchProject(loudProject.id);
  const normLufs = integratedLufs(storage.resolveDataPath(normStitch.outputPath));
  assert(normLufs < -20 && normLufs > -26, `EBU R128 lands near -23 LUFS, measured ${normLufs}`);
  assert(rawLufs > normLufs + 0.5, `loudness off stays louder (${rawLufs}) than EBU R128 (${normLufs})`);
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "conform checks did not need a provider key");

  const captions = await import("../src/lib/captions");
  const musicBed = await import("../src/lib/music-bed");
  const { FINISH_HONESTY } = await import("../src/lib/types");
  const { runMockGenerate } = await import("../src/lib/providers/mock");
  const badSrt = captions.parseSrt(
    "1\n00:00:02,000 --> 00:00:01,000\nBackwards\n\n2\n1:2:3 --> 4:5:6\nMissing\n"
  );
  assert(badSrt.cues.length === 0, "a bad SRT does not import cues");
  assert(badSrt.errors.some((line) => /not after the start time/.test(line)), `end-before-start error: ${badSrt.errors.join(" | ")}`);
  assert(badSrt.errors.some((line) => /HH:MM:SS/.test(line)), `timestamp error: ${badSrt.errors.join(" | ")}`);
  assert(captions.parseSrt("hello").errors[0].includes("not an SRT"), "a plain text file is rejected as SRT");
  const twoCues = captions.parseSrt(
    "1\n00:00:00,500 --> 00:00:01,500\nHarbor dusk\n\n2\n00:00:02,500 --> 00:00:03,500\nLanterns\n"
  );
  assert(twoCues.errors.length === 0 && twoCues.cues.length === 2, "a 2-cue SRT parses");
  const snapped = captions.cuesOnTimeline([{ index: 1, startSec: 0.03, endSec: 0.2, text: "Frame" }], 25, 1);
  assert(Math.abs(snapped[0].startSec - 0.04) < 0.0001, "0.03s snaps to one frame at 25 fps");
  assert(captions.formatSrt(snapped).includes("00:00:00,040"), "the snapped cue is written at the conformed rate");
  assert(
    musicBed.finishLine({ hasMusic: true, anyClipAudio: true, captionCount: 14, captionMode: "burn" }) ===
      "music bed, ducked; 14 captions burned in",
    "the stitch line names a ducked bed and burned-in captions"
  );
  assert(
    musicBed.finishLine({ hasMusic: true, anyClipAudio: false, captionCount: 2, captionMode: "sidecar" }) ===
      "music bed, at its level; 2 captions as a sidecar",
    "a silent cut does not claim ducking"
  );
  const ducked = musicBed.musicFilter({ durationSec: 4, levelDb: -18, fadeInSec: 0.25, fadeOutSec: 1, duck: true });
  const levelOnly = musicBed.musicFilter({ durationSec: 4, levelDb: -18, fadeInSec: 0, fadeOutSec: 1, duck: false });
  assert(ducked.includes("sidechaincompress") && ducked.includes("volume=-18.0dB"), "clip audio sidechains the bed");
  assert(!levelOnly.includes("sidechaincompress") && levelOnly.includes("[1:a]"), "a silent cut plays the bed at its level");
  assert(
    captions.burnInProblemFrom("drawtext", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf")?.includes("libass"),
    "burn-in names libass when the subtitles filter is missing"
  );
  assert(
    captions.burnInProblemFrom("subtitles", null)?.includes("DejaVu Sans"),
    "burn-in names the font when DejaVu Sans is missing"
  );
  assert(captions.burnInProblemFrom(" ... subtitles V->V", captions.findBurnFont()) == null, "this ffmpeg can burn captions");
  assert(conform.masterLoudnormFilter(true).includes("I=-14"), "a music bed masters to -14 LUFS");
  assert(conform.masterLoudnormFilter(false) === conform.LOUDNORM_FILTER, "clips alone stay on EBU R128");
  assert(conform.masterLoudnessOn(null, false, true) && !conform.masterLoudnessOn(false, true, true), "music loudness defaults on and can be turned off");
  assert(!/transcrib/i.test(FINISH_HONESTY) || /does not transcribe/i.test(FINISH_HONESTY), "copy does not promise transcription");
  assert(/does not transcribe/i.test(FINISH_HONESTY) && /lip-sync/i.test(FINISH_HONESTY) && /does not lock a character/i.test(FINISH_HONESTY), "music and caption copy stays inside the product");

  const bedProject = storage.createProject("Music bed", "");
  const bedStill = storage.saveUpload(bedProject.id, "bed.png", solidPng(dataDir, "bed-still.png", "red"));
  const bedShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: bedProject.id,
      prompt: `bed ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 2,
      startImagePath: bedStill,
    })
  );
  for (const [index, shot] of bedShots.entries()) {
    const job = storage.createJob({
      projectId: bedProject.id,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: "slow-zoom-in",
      provider: "mock",
      status: "queued",
      imagePath: bedStill,
      durationSec: 2,
    });
    await runMockGenerate(job.id);
    assert(storage.getJob(job.id)?.status === "completed", `mock clip ${index} rendered`);
  }
  const voiced = storage.listJobs(bedProject.id).find((job) => job.shotId === bedShots[0].id);
  assert(voiced?.outputPath, "the first mock clip has a file");
  const voicedAbs = storage.resolveDataPath(voiced!.outputPath!);
  const voicedWithTone = `${voicedAbs}.tone.mp4`;
  runFfmpegSync([
    "-y",
    "-i",
    voicedAbs,
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:sample_rate=48000",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-shortest",
    voicedWithTone,
  ]);
  fs.renameSync(voicedWithTone, voicedAbs);
  assert(hasAudioStream(voicedAbs), "one mock clip now has sound so the bed can duck");
  const toneRel = `uploads/${bedProject.id}/bed-tone.wav`;
  const toneAbs = path.join(dataDir, toneRel);
  fs.mkdirSync(path.dirname(toneAbs), { recursive: true });
  runFfmpegSync([
    "-y",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=220:sample_rate=48000:duration=0.4",
    toneAbs,
  ]);
  const tonePath = storage.saveUpload(bedProject.id, "bed-tone.wav", fs.readFileSync(toneAbs));
  assert(tonePath.startsWith("uploads/"), "the music bed is stored with other local media");
  const srtBody =
    "1\n00:00:00,500 --> 00:00:01,500\nHarbor dusk\n\n2\n00:00:02,500 --> 00:00:03,500\nLanterns\n";
  const srtPath = storage.saveUpload(bedProject.id, "captions.srt", Buffer.from(srtBody));
  storage.updateProject(bedProject.id, {
    musicBedPath: tonePath,
    musicLevelDb: -18,
    musicFadeInSec: 0.25,
    musicFadeOutSec: 0.5,
    captionsPath: srtPath,
    captionMode: "burn",
  });
  const bedStitch = await stitch.stitchProject(bedProject.id);
  const bedAbs = storage.resolveDataPath(bedStitch.outputPath);
  const bedDur = mediaDuration(bedAbs);
  assert(bedDur > 3.6 && bedDur < 4.5, `music-bed stitch duration ${bedDur} stays near 4s`);
  assert(hasAudioStream(bedAbs), "the stitched mp4 has an audio stream");

  const ltxAudioProject = storage.createProject("LTX clip audio", "");
  const ltxAudioStill = conformStill(ltxAudioProject.id);
  const ltxAudioShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: ltxAudioProject.id,
      prompt: `ltx audio ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: ltxAudioStill,
      comfyuiWorkflow: index === 0 ? "ltx" : "ltx25",
    })
  );
  const ltxAudioRels = ltxAudioShots.map((shot, index) =>
    attachClip(ltxAudioProject.id, shot.id, ltxAudioStill, `ltx-audio-${index}.mp4`, [
      "-f",
      "lavfi",
      "-i",
      `color=c=${index === 0 ? "navy" : "teal"}:s=320x180:r=24:d=1`,
      ...(index === 0
        ? ["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", "-c:a", "aac", "-shortest"]
        : ["-an"]),
    ])
  );
  const ltxAudioJobs = storage.listJobs(ltxAudioProject.id);
  for (const [index, shot] of ltxAudioShots.entries()) {
    const job = ltxAudioJobs.find((item) => item.shotId === shot.id && item.outputPath === ltxAudioRels[index]);
    assert(job, "the LTX fixture clip has a job");
    storage.updateJob(job.id, {
      provider: "comfyui",
      modelName: info.comfyModelName(index === 0 ? "ltx" : "ltx25", index === 1, true),
      prompt: shot.prompt,
    });
  }
  assert(hasAudioStream(storage.resolveDataPath(ltxAudioRels[0])), "the LTX-2.3 fixture has an audio stream");
  assert(!hasAudioStream(storage.resolveDataPath(ltxAudioRels[1])), "the LTX-2.5 fixture was saved silent");
  const ltxTone = storage.saveUpload(
    ltxAudioProject.id,
    "ltx-bed.wav",
    (() => {
      const toneAbs = path.join(dataDir, `uploads/${ltxAudioProject.id}/ltx-bed-src.wav`);
      fs.mkdirSync(path.dirname(toneAbs), { recursive: true });
      runFfmpegSync(["-y", "-f", "lavfi", "-i", "sine=frequency=220:sample_rate=48000:duration=0.4", toneAbs]);
      return fs.readFileSync(toneAbs);
    })()
  );
  storage.updateProject(ltxAudioProject.id, { musicBedPath: ltxTone, musicLevelDb: -18, loudnessNormalize: false });
  const ltxAudioStitch = await stitch.stitchProject(ltxAudioProject.id);
  const ltxAudioAbs = storage.resolveDataPath(ltxAudioStitch.outputPath);
  assert(hasAudioStream(ltxAudioAbs), "the stitch keeps LTX clip audio");
  assert(ltxAudioStitch.finish?.line?.includes("ducked"), `music ducks under LTX audio: ${ltxAudioStitch.finish?.line}`);
  const ltxManifest = JSON.parse(fs.readFileSync(storage.resolveDataPath(ltxAudioStitch.manifestPath), "utf8")) as {
    shots: { shotId: string; generatedAudio?: boolean; hasAudio?: boolean }[];
  };
  const voicedManifest = ltxManifest.shots.find((item) => item.shotId === ltxAudioShots[0].id);
  const silentManifest = ltxManifest.shots.find((item) => item.shotId === ltxAudioShots[1].id);
  assert(voicedManifest?.generatedAudio === true && voicedManifest.hasAudio === true, "the stitch manifest records generated audio and the stream");
  assert(silentManifest?.generatedAudio === true && silentManifest.hasAudio === false, "the stitch manifest records a silent file separately from the option");
  const ltxEdit = await edit.buildEditExport(ltxAudioProject.id);
  const voicedTake = ltxEdit.manifests.find((item) => item.prompt === "ltx audio 0");
  const silentTake = ltxEdit.manifests.find((item) => item.prompt === "ltx audio 1");
  assert(voicedTake?.generatedAudio === true && voicedTake.hasAudio === true, "the clip manifest records the LTX audio stream");
  assert(silentTake?.generatedAudio === true && silentTake.hasAudio === false, "the clip manifest records a silent LTX file");
  assert(silentTake?.comfyuiWorkflowName?.includes("LTX-2.5"), "the clip manifest still names LTX-2.5");
  assert(
    bedStitch.finish?.line === "music bed, ducked; 2 captions burned in",
    `finish line: ${bedStitch.finish?.line}`
  );
  assert(bedStitch.finish?.fitNote?.includes("loops"), "a short bed loops to the cut");
  const bedLufs = integratedLufs(bedAbs);
  assert(bedLufs < -10 && bedLufs > -18, `music bed masters near -14 LUFS, measured ${bedLufs}`);
  function nearWhiteCount(file: string, atSec: number): number {
    const png = path.join(dataDir, `cap-${probeSeq++}.png`);
    runFfmpegSync([
      "-y",
      "-ss",
      String(atSec),
      "-i",
      file,
      "-vf",
      "crop=in_w:in_h/5:0:in_h*4/5",
      "-frames:v",
      "1",
      png,
    ]);
    const raw = spawnSync("ffmpeg", ["-v", "error", "-i", png, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], {
      maxBuffer: 8 * 1024 * 1024,
    });
    fs.rmSync(png, { force: true });
    const bytes = raw.stdout;
    if (raw.status !== 0 || !Buffer.isBuffer(bytes)) throw new Error(raw.stderr?.toString() || "caption frame failed");
    let count = 0;
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      if (bytes[i] > 220 && bytes[i + 1] > 220 && bytes[i + 2] > 220) count += 1;
    }
    return count;
  }
  const onCue = nearWhiteCount(bedAbs, 1);
  const offCue = nearWhiteCount(bedAbs, 2);
  assert(onCue > 8, `burned caption pixels at 1s: ${onCue}`);
  assert(onCue > offCue * 3, `caption gap at 2s (${offCue}) should be quieter than the cue (${onCue})`);
  storage.updateProject(bedProject.id, { captionMode: "sidecar" });
  const sideStitch = await stitch.stitchProject(bedProject.id);
  assert(sideStitch.finish?.line === "music bed, ducked; 2 captions as a sidecar", `sidecar line: ${sideStitch.finish?.line}`);
  assert(sideStitch.finish?.sidecarPath, "sidecar path is returned");
  const sideSrt = fs.readFileSync(storage.resolveDataPath(sideStitch.finish!.sidecarPath!), "utf8");
  assert(sideSrt.includes("Harbor dusk") && sideSrt.includes("Lanterns"), "the sidecar has both cues");
  assert((sideSrt.match(/-->/g) ?? []).length === 2, "the sidecar has 2 cues");
  const sideWhite = nearWhiteCount(storage.resolveDataPath(sideStitch.outputPath), 1);
  assert(sideWhite * 3 < onCue, `sidecar did not burn the cue (${sideWhite} vs ${onCue})`);
  const bedExport = await edit.buildEditExport(bedProject.id);
  assert(bedExport.srt?.includes("00:00:00,500") && bedExport.srt.includes("00:00:02,500"), "export SRT keeps the conformed 24 fps times");
  const bedZip = await JSZip.loadAsync(bedExport.bytes);
  assert(bedZip.file("captions.srt"), "the edit zip contains captions.srt");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "music bed and captions did not need a provider key");

  const mixedPass = await import("../src/lib/mixed-pass");
  const sheet = await import("../src/lib/contact-sheet");
  assert(mixedPass.providerContactName("mock") === "mock", "mock label");
  assert(mixedPass.providerContactName("fal") === "fal", "fal label");
  assert(mixedPass.providerContactName("replicate") === "Replicate", "Replicate label");
  assert(mixedPass.providerContactName("comfyui") === "ComfyUI", "ComfyUI label");
  const labelled = sheet.contactLabelLines({
    shotId: "shot-label",
    version: 3,
    preview: false,
    provider: "comfyui",
    seed: 99,
    durationSec: 4,
  });
  assert(labelled.join("\n") === "shot-label\ntake v03\nComfyUI\nseed 99\n4.00s", `contact label lines: ${labelled.join(" | ")}`);
  const previewLines = sheet.contactLabelLines({
    shotId: "shot-preview",
    version: 1,
    preview: true,
    provider: "mock",
    seed: null,
    durationSec: 1.5,
  });
  assert(previewLines[1] === "preview v01" && previewLines[3] === "seed unset", "a preview cell says preview and leaves the seed unset");
  const twoGrid = sheet.contactGrid(2);
  assert(twoGrid.cols === 2 && twoGrid.rows === 1 && twoGrid.width === 960 && twoGrid.height === 390, "two shots sit on one row");
  const fourGrid = sheet.contactGrid(4);
  assert(fourGrid.cols === 3 && fourGrid.rows === 2 && fourGrid.width === 1440 && fourGrid.height === 780, "four shots wrap to two rows");
  assert(sheet.contactSheetProblem("drawtext", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf") === null, "drawtext and DejaVu can label a sheet");
  assert(sheet.contactSheetProblem("scale", "/font") === sheet.CONTACT_DRAWTEXT_MISSING, "a missing drawtext filter is named");
  assert(sheet.contactSheetProblem("drawtext", null) === sheet.CONTACT_FONT_MISSING, "a missing font is named");

  const uniform = mixedPass.describeMixedPass([
    { shotId: "only-mock", position: 1, jobId: "m", provider: "mock", kind: "take", stale: false },
    { shotId: "also-mock", position: 2, jobId: "m2", provider: "mock", kind: "take", stale: false },
  ]);
  assert(!uniform.warn && uniform.text === "", "a mock-only cut does not warn");
  const realOnly = mixedPass.describeMixedPass([
    { shotId: "only-fal", position: 1, jobId: "f", provider: "fal", kind: "take", stale: false },
  ]);
  assert(!realOnly.warn, "one real provider does not warn");
  const staleOnly = mixedPass.describeMixedPass([
    { shotId: "stale-shot", position: 3, jobId: "c", provider: "comfyui", kind: "take", stale: true },
  ]);
  assert(staleOnly.warn && !staleOnly.mixed, "an out-of-date shot warns without calling it mixed");
  assert(!staleOnly.text.includes("MIXED PASSES"), "an out-of-date-only cut is not labelled MIXED PASSES");
  assert(staleOnly.text.includes("stale-shot") && staleOnly.text.includes("Out of date"), "the out-of-date shot is named");
  assert(staleOnly.text.includes("does not promise quality"), "the out-of-date note does not promise quality");
  const previewMix = mixedPass.describeMixedPass([
    { shotId: "prev-shot", position: 1, jobId: "p", provider: "mock", kind: "preview", stale: false },
    { shotId: "rep-shot", position: 2, jobId: "r", provider: "replicate", kind: "take", stale: false },
  ]);
  assert(previewMix.warn && previewMix.mixed, "a preview clip beside a real take is mixed");
  assert(previewMix.text.includes("MIXED PASSES"), "the mixed cut is labelled MIXED PASSES");
  assert(previewMix.text.includes("prev-shot") && previewMix.text.includes("preview clip"), "the preview shot is named");
  assert(previewMix.text.includes("rep-shot") && previewMix.text.includes("Replicate"), "the Replicate shot is named");
  assert(previewMix.fallback.some((pass) => pass.shotId === "prev-shot"), "the free clip is the fallback");
  assert(previewMix.text.includes("does not promise quality"), "the mixed note does not promise quality");
  assert(previewMix.text.includes("does not lock a character"), "the mixed note does not claim a character lock");
  assert(!/\bguarantee\b|broadcast quality|will look the same|perfect match/i.test(previewMix.text), "the mixed note makes no quality promise");
  assert(!/FAL_KEY|REPLICATE_API_TOKEN|COMFYUI_AUTH/.test(previewMix.text), "the mixed note does not print a key");
  const chosenPass = mixedPass.reviewStitchPasses({
    shots: [
      { id: "s-mix", position: 1, approvedJobId: "j-mock", selectedJobId: "j-newer" },
      { id: "s-real", position: 2 },
    ],
    jobs: [
      {
        id: "j-mock",
        createdAt: "2026-01-01T00:00:00.000Z",
        imagePath: "uploads/a.png",
        shotId: "s-mix",
        kind: "take",
        status: "completed",
        outputPath: "outputs/a.mp4",
        provider: "mock",
      },
      {
        id: "j-newer",
        createdAt: "2026-01-02T00:00:00.000Z",
        imagePath: "uploads/a.png",
        shotId: "s-mix",
        kind: "take",
        status: "completed",
        outputPath: "outputs/b.mp4",
        provider: "fal",
      },
      {
        id: "j-real",
        createdAt: "2026-01-01T00:00:01.000Z",
        imagePath: "uploads/a.png",
        shotId: "s-real",
        kind: "take",
        status: "completed",
        outputPath: "outputs/c.mp4",
        provider: "comfyui",
      },
    ],
    staleShotIds: new Set(["s-real"]),
  });
  assert(chosenPass.mixed && chosenPass.fallback.some((pass) => pass.jobId === "j-mock"), "the approved mock take is the free clip");
  assert(!chosenPass.fallback.some((pass) => pass.jobId === "j-newer"), "a newer take is not the cut when an approved take is set");
  assert(chosenPass.text.includes("s-mix") && chosenPass.text.includes("s-real"), "both shots in the mixed cut are named");
  assert(chosenPass.stale.some((pass) => pass.shotId === "s-real"), "the out-of-date shot in the cut is named");
  assert(chosenPass.text.includes("ComfyUI"), "the ComfyUI take is named with that provider");
  const noTake = mixedPass.reviewStitchPasses({
    shots: [{ id: "missing-take", position: 1 }],
    jobs: [],
    staleShotIds: new Set(["missing-take"]),
  });
  assert(!noTake.warn, "a shot with no completed take is not in the cut");

  function imageSize(file: string): { width: number; height: number } {
    const probe = spawnSync(
      "ffprobe",
      ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file],
      { encoding: "utf8" }
    );
    if (probe.status !== 0) throw new Error(probe.stderr || "image probe failed");
    const [width, height] = String(probe.stdout).trim().split(",").map(Number);
    return { width, height };
  }
  function isPng(file: string): boolean {
    const buf = fs.readFileSync(file);
    return buf.length > 8 && buf[0] === 0x89 && buf.toString("ascii", 1, 4) === "PNG";
  }
  function labelWhites(file: string): number {
    const raw = spawnSync(
      "ffmpeg",
      [
        "-v",
        "error",
        "-i",
        file,
        "-vf",
        `crop=iw:${sheet.CONTACT_LABEL_H}:0:ih-${sheet.CONTACT_LABEL_H}`,
        "-frames:v",
        "1",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-",
      ],
      { maxBuffer: 32 * 1024 * 1024 }
    );
    const bytes = raw.stdout;
    if (raw.status !== 0 || !Buffer.isBuffer(bytes)) throw new Error(raw.stderr?.toString() || "label crop failed");
    let count = 0;
    for (let i = 0; i + 2 < bytes.length; i += 3) {
      if (bytes[i] > 220 && bytes[i + 1] > 220 && bytes[i + 2] > 220) count += 1;
    }
    return count;
  }

  const quadDir = path.join(dataDir, "quad");
  fs.mkdirSync(quadDir, { recursive: true });
  const quadClips = ["red", "green", "blue", "yellow"].map((color, index) => {
    const file = path.join(quadDir, `${color}.mp4`);
    runFfmpegSync([
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${color}:s=320x180:r=24:d=0.2`,
      "-frames:v",
      "4",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-an",
      file,
    ]);
    return {
      abs: file,
      shotId: `quad-${color}`,
      version: index + 1,
      preview: false,
      provider: (["mock", "fal", "replicate", "comfyui"] as const)[index],
      seed: 10 + index,
      durationSec: 0.2,
    };
  });
  const quadPng = path.join(quadDir, "contact.png");
  await sheet.writeContactSheet(quadClips, quadPng);
  assert(isPng(quadPng), "the four-shot contact sheet is a PNG");
  const quadSize = imageSize(quadPng);
  assert(quadSize.width === fourGrid.width && quadSize.height === fourGrid.height, `four-shot sheet is ${quadSize.width}x${quadSize.height}`);
  assert(labelWhites(quadPng) > 20, "the contact sheet draws light label text");

  const sheetProject = storage.createProject("Contact sheet", "");
  const sheetStill = storage.saveUpload(sheetProject.id, "still.png", solidPng(dataDir, "contact-still.png", "navy"));
  const sheetShots = [0, 1].map((index) =>
    storage.createShot({
      projectId: sheetProject.id,
      prompt: `contact ${index}`,
      presetId: "slow-zoom-in",
      durationSec: 1,
      startImagePath: sheetStill,
    })
  );
  const sheetJobs = sheetShots.map((shot, index) => {
    const made = storage.createJob({
      projectId: sheetProject.id,
      shotId: shot.id,
      prompt: shot.prompt,
      presetId: shot.presetId,
      provider: "mock",
      status: "completed",
      imagePath: sheetStill,
      durationSec: 1,
      seed: 100 + index,
    });
    const { abs, rel } = storage.absoluteOutputPath(sheetProject.id, `contact-${index}.mp4`);
    runFfmpegSync([
      "-y",
      "-f",
      "lavfi",
      "-i",
      `color=c=${index === 0 ? "teal" : "orange"}:s=640x360:r=24:d=1`,
      "-frames:v",
      "24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-an",
      abs,
    ]);
    storage.updateJob(made.id, { status: "completed", outputPath: rel });
    return made.id;
  });
  const mockReview = mixedPass.reviewStitchPasses({
    shots: storage.listShots(sheetProject.id),
    jobs: storage.listJobs(sheetProject.id),
    staleShotIds: new Set(),
  });
  assert(!mockReview.warn, "two mock takes do not warn");
  const mockStitch = await stitch.stitchProject(sheetProject.id);
  const mockMp4 = storage.resolveDataPath(mockStitch.outputPath);
  const mockSheet = storage.resolveDataPath(mockStitch.contactSheetPath);
  assert(fs.existsSync(mockMp4), "the mock stitch still writes an mp4");
  assert(mockStitch.contactSheetPath.endsWith(".png") && isPng(mockSheet), "the mock stitch writes a PNG contact sheet");
  const mockSheetSize = imageSize(mockSheet);
  assert(
    mockSheetSize.width === twoGrid.width && mockSheetSize.height === twoGrid.height,
    `mock contact sheet is ${mockSheetSize.width}x${mockSheetSize.height}`
  );
  assert(labelWhites(mockSheet) > 20, "the mock contact sheet has label text");
  assert(mockStitch.includedShotIds[0] === sheetShots[0].id && mockStitch.includedShotIds[1] === sheetShots[1].id, "sheet order follows the shot list");
  storage.updateJob(sheetJobs[1], { provider: "fal" });
  const falReview = mixedPass.reviewStitchPasses({
    shots: storage.listShots(sheetProject.id),
    jobs: storage.listJobs(sheetProject.id),
    staleShotIds: new Set([sheetShots[0].id]),
  });
  assert(falReview.warn && falReview.mixed, "mock beside fal warns");
  assert(falReview.text.includes("MIXED PASSES"), "the studio warning says MIXED PASSES");
  assert(falReview.text.includes(sheetShots[0].id) && falReview.text.includes(sheetShots[1].id), "the warning names both shot ids");
  assert(falReview.text.includes("mock") && falReview.text.includes("fal"), "the warning names mock and fal");
  assert(falReview.stale.some((pass) => pass.shotId === sheetShots[0].id), "the out-of-date shot is included");
  assert(falReview.text.includes("does not promise quality"), "the stitch warning does not promise quality");
  const mixedStitch = await stitch.stitchProject(sheetProject.id);
  assert(fs.existsSync(storage.resolveDataPath(mixedStitch.outputPath)), "stitch anyway still writes the mp4");
  assert(isPng(storage.resolveDataPath(mixedStitch.contactSheetPath)), "stitch anyway still writes the contact sheet");
  const previewJob = storage.createJob({
    projectId: sheetProject.id,
    shotId: sheetShots[0].id,
    prompt: "preview",
    presetId: "slow-zoom-in",
    provider: "mock",
    kind: "preview",
    status: "completed",
    imagePath: sheetStill,
    durationSec: 1,
    seed: 7,
  });
  storage.updateJob(previewJob.id, {
    status: "completed",
    outputPath: storage.getJob(sheetJobs[0])?.outputPath,
  });
  const previewCut = await stitch.stitchPreview(sheetProject.id, [previewJob.id]);
  assert(previewCut.kind === "preview" && previewCut.includedJobIds.length === 1, "preview stitch stays one clip");
  assert(isPng(storage.resolveDataPath(previewCut.contactSheetPath)), "a preview stitch writes a contact sheet");
  const previewSize = imageSize(storage.resolveDataPath(previewCut.contactSheetPath));
  assert(previewSize.width === sheet.contactGrid(1).width && previewSize.height === sheet.contactGrid(1).height, "one preview cell is one column");
  const packedSheet = await edit.buildEditExport(sheetProject.id);
  const packedZip = await JSZip.loadAsync(packedSheet.bytes);
  const packedPng = await packedZip.file("contact-sheet.png")?.async("nodebuffer");
  assert(packedPng && packedPng[0] === 0x89 && packedPng.toString("ascii", 1, 4) === "PNG", "the edit zip contains a PNG contact sheet");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "the contact sheet did not need a provider key");

  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const seedProject = storage.createProject("Pinned seeds");
  const pinShot = storage.createShot({
    projectId: seedProject.id,
    prompt: "A pinned lantern.",
    presetId: "slow-zoom-in",
    durationSec: 2,
    startImagePath: shot.startImagePath,
  });
  const lockShot = storage.createShot({
    projectId: seedProject.id,
    prompt: "A locked pier.",
    presetId: "pan-right",
    durationSec: 2,
    startImagePath: shot.startImagePath,
  });
  const pinRender = render.renderShot(pinShot.id);
  assert(pinRender.ok && pinRender.jobs.length === 1, "a shot renders on Mock before its seed is pinned");
  if (pinRender.ok) await mock.runMockGenerate(pinRender.jobs[0].id);
  const lockRender = render.renderShot(lockShot.id);
  assert(lockRender.ok && lockRender.jobs.length === 1, "the shot that will be locked renders on Mock");
  if (lockRender.ok) await mock.runMockGenerate(lockRender.jobs[0].id);
  const pinnedShot = storage.updateShot(pinShot.id, { seed: 4242, seedPinned: true });
  assert(pinnedShot?.seed === 4242 && pinnedShot.seedPinned === true, "the shot stores the pinned seed");
  const pinRetake = render.retakeShot(pinShot.id);
  assert(pinRetake.ok && pinRetake.jobs[0]?.seed === 4242, "retake keeps the pinned seed");
  assert(storage.getShot(pinShot.id)?.seed === 4242, "the pinned number stays on the shot");
  if (pinRetake.ok) await mock.runMockGenerate(pinRetake.jobs[0].id);
  const lockJobId = lockRender.ok ? lockRender.jobs[0].id : "";
  const lockedShot = storage.updateShot(lockShot.id, { lockedJobId: lockJobId });
  assert(lockedShot?.lockedJobId === lockJobId, "the completed take is locked");
  const lockedRetake = render.retakeShot(lockShot.id);
  assert(!lockedRetake.ok && /locked take/i.test(lockedRetake.error), "retake skips a locked take");
  const lockedHunt = render.huntShot(lockShot.id, 2);
  assert(!lockedHunt.ok && /locked take/i.test(lockedHunt.error), "try seeds skips a locked take");
  const beforeRetakeAll = storage.listJobs(seedProject.id).filter((job) => job.shotId === lockShot.id).length;
  const rolled = render.retakeAll(seedProject.id);
  assert(rolled.ok, "retake all runs on Mock with no key");
  assert(
    storage.listJobs(seedProject.id).filter((job) => job.shotId === lockShot.id).length === beforeRetakeAll,
    "retake all does not queue the locked shot"
  );
  assert(storage.getShot(pinShot.id)?.seed === 4242, "retake all keeps a pinned seed");
  assert(!process.env.FAL_KEY && !process.env.REPLICATE_API_TOKEN, "pin and lock did not need a provider key");

  storage.saveSettings({
    provider: "fal",
    falModel: "fal-ai/test-model",
    rates: { fal: { "fal-ai/test-model": 0.5 }, replicate: {} },
    budgetCap: null,
  });
  const seedCost = cost.estimateRenderAll(seedProject.id);
  const lockLine = seedCost.shots?.find((line) => line.shotId === lockShot.id);
  assert(lockLine?.locked === true && lockLine.amount == null && lockLine.retakeAdd == null, "a locked take is left out of the estimate");
  assert(seedCost.seconds === 2, "the locked shot is not in the billed seconds");
  assert(seedCost.total === 1, "the budget figure excludes the locked shot");
  assert(seedCost.projectTotal === 1, "the shot-list total excludes the locked shot");
  const heldBillingEnv: [string, string][] = [];
  for (const key of Object.keys(process.env)) {
    if (!key.startsWith("STRIPE_") && !key.startsWith("PAYPAL_")) continue;
    const value = process.env[key];
    if (value === undefined) continue;
    heldBillingEnv.push([key, value]);
    delete process.env[key];
  }
  const blockedSeed = render.renderAll(seedProject.id, { acknowledgeModel: "fal-ai/test-model" });
  for (const [key, value] of heldBillingEnv) process.env[key] = value;
  assert(!blockedSeed.ok && blockedSeed.error.includes("FAL_KEY"), "the estimate still needs a key before a paid render");
  assert(
    storage.listJobs(seedProject.id).every((job) => job.provider !== "fal"),
    "the locked estimate did not call fal"
  );

  storage.updateProject(seedProject.id, {
    loras: [{ name: "project-style.safetensors", strength: 0.8 }],
    steps: 12,
    cfg: 1,
  });
  storage.updateShot(pinShot.id, { loras: [{ name: "shot-motion.safetensors", strength: 0.5 }], steps: 4 });
  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const seedStitch = await stitch.stitchProject(seedProject.id);
  assert(fs.existsSync(storage.resolveDataPath(seedStitch.contactSheetPath)), "the stitch still writes a contact sheet");
  const seedManifest = JSON.parse(fs.readFileSync(storage.resolveDataPath(seedStitch.manifestPath), "utf8")) as {
    shots: {
      shotId: string;
      seed: number | null;
      steps?: number;
      cfg?: number;
      loras?: { name: string; strength: number }[];
    }[];
  };
  const pinEntry = seedManifest.shots.find((item) => item.shotId === pinShot.id);
  assert(pinEntry?.seed === 4242, "the stitch manifest records the pinned seed");
  assert(pinEntry?.steps === 4 && pinEntry.cfg === 1, "the stitch manifest records the shot steps and the project CFG");
  assert(
    pinEntry?.loras?.[0]?.name === "shot-motion.safetensors" && pinEntry.loras[0].strength === 0.5,
    "the stitch manifest records the shot LoRA next to the seed"
  );
  const lockEntry = seedManifest.shots.find((item) => item.shotId === lockShot.id);
  assert(
    lockEntry?.loras?.[0]?.name === "project-style.safetensors",
    "a shot with no list uses the project LoRAs in the stitch manifest"
  );
  const sheetLib = await import("../src/lib/contact-sheet");
  assert(
    sheetLib.contactLabelLines({
      shotId: pinShot.id,
      version: 2,
      preview: false,
      provider: "mock",
      seed: pinEntry?.seed ?? null,
      durationSec: 2,
    }).includes("seed 4242"),
    "the contact sheet line shows that seed"
  );
  assert(
    sheetLib
      .contactLabelLines({
        shotId: pinShot.id,
        version: 2,
        preview: false,
        provider: "mock",
        seed: 4242,
        steps: 4,
        cfg: 1,
        durationSec: 2,
      })
      .some((line) => line.includes("seed 4242") && line.includes("4 steps") && line.includes("cfg 1")),
    "the contact sheet line shows steps and CFG beside the seed"
  );
  const seedExport = await edit.buildEditExport(seedProject.id);
  const pinManifest = seedExport.manifests.find((item) => item.shot === "SH010");
  assert(
    pinManifest?.seed === 4242 && pinManifest.seedPinned === true,
    "the edit manifest records the pinned seed"
  );
  assert(pinManifest?.steps === 4 && pinManifest.cfg === 1, "the edit manifest records steps and CFG when set");
  assert(
    pinManifest?.loras?.[0]?.name === "shot-motion.safetensors",
    "the edit manifest records the shot LoRA next to the seed"
  );
  const { seedBackendNote } = await import("../src/lib/types");
  assert(/may ignore this seed/i.test(seedBackendNote("fal")), "fal says it may ignore the seed");
  assert(/may ignore this seed/i.test(seedBackendNote("replicate")), "Replicate says it may ignore the seed");
  assert(/does not redraw the picture/i.test(seedBackendNote("mock")), "Mock says the seed does not redraw the picture");
  assert(!/character lock|lip-sync|long film/i.test(`${seedBackendNote("fal")} ${seedBackendNote("mock")}`), "seed copy makes no film promise");

  const shotlist = await import("../src/lib/shotlist");
  const { MINOR_SEXUAL_REFUSAL } = await import("../src/lib/safety");
  storage.saveSettings({
    provider: "comfyui",
    comfyuiWorkflow: "svd",
    comfyLowMemory: false,
    budgetCap: 12345.67,
    rates: { fal: { "fal-ai/minimax/video-01/image-to-video": 987.654321 }, replicate: {} },
  });
  const trip = storage.createProject("Round trip", "A list to share");
  storage.updateProject(trip.id, {
    styleBase: "cool dusk grade",
    seamMode: "crossfade",
    seamFadeUnit: "frames",
    seamFadeFrames: 8,
    seamFadeSec: 0.5,
    chainTrimStartFrames: 2,
    evenColour: true,
    smoothFps: true,
    outputFps: 24,
    outputWidth: 1280,
    outputHeight: 720,
    comfyuiWorkflow: "wan",
    comfyLowMemory: true,
    characterSheetPath: "uploads/secret-sheet.png",
  });
  const tripA = storage.saveUpload(trip.id, "trip-a.png", solidPng(dataDir, "trip-a.png", "navy"));
  const tripB = storage.saveUpload(trip.id, "trip-b.png", solidPng(dataDir, "trip-b.png", "teal"));
  const tripEnd = storage.saveUpload(trip.id, "trip-end.png", solidPng(dataDir, "trip-end.png", "olive"));
  const trip1 = storage.createShot({
    projectId: trip.id,
    prompt: "Lanterns over the water",
    presetId: "slow-zoom-in",
    durationSec: 4,
    startImagePath: tripA,
  });
  storage.updateShot(trip1.id, { seed: 4242, seedPinned: true });
  const trip2 = storage.createShot({
    projectId: trip.id,
    prompt: "The camera drifts along the pier",
    presetId: "pan-right",
    durationSec: 3,
    startImagePath: tripA,
    endImagePath: tripEnd,
    chainFromPrevious: true,
    chainFrameBack: 3,
    comfyuiWorkflow: "ltx",
    comfyLowMemory: false,
  });
  storage.updateShot(trip2.id, {
    seed: 99,
    seedPinned: false,
    chainTrimStartFrames: 0,
    seamMode: "crossfade",
    seamFadeUnit: "seconds",
    seamFadeSec: 0.75,
    evenColour: false,
  });
  const trip3 = storage.createShot({
    projectId: trip.id,
    prompt: "Hold on the dock lights",
    presetId: "dramatic-push",
    durationSec: 2,
    startImagePath: tripB,
  });
  storage.updateShot(trip3.id, { enabled: false, seed: 7, seedPinned: true });
  const tripShotIds = storage.listShots(trip.id).map((shot) => shot.id);
  const beforeSettings = shotlist.renderSettingsOf(trip.id);
  assert(beforeSettings.provider === "comfyui", "export names the provider in Settings when the project has none");
  assert(beforeSettings.comfyuiWorkflow === "Wan 2.2 TI2V-5B", "the project workflow is exported by name");
  assert(beforeSettings.shots[1].comfyuiWorkflow === "LTX-2.3 distilled FP8", "the shot workflow is exported by name");
  assert(beforeSettings.shots[0].seed === 4242 && beforeSettings.shots[0].seedPinned, "the pinned seed is in the shot list");
  assert(beforeSettings.shots[2].enabled === false, "a disabled shot stays in the file");
  assert(beforeSettings.evenColour === true, "the shot list exports even colour");
  assert(beforeSettings.smoothFps === true, "the shot list exports smooth frame rate");
  assert(beforeSettings.shots[0].evenColour === null, "an unset boundary inherits colour");
  assert(beforeSettings.shots[1].evenColour === false, "a boundary can leave colour as rendered");

  const shotFalSecret = "fal-secret-SHOULD-NOT-LEAK-9f3a";
  const shotHeaderSecret = "Bearer header-SHOULD-NOT-LEAK-77";
  const shotUrlSecret = "https://gpu.example.test/should-not-leak";
  const shotReplicateSecret = "r8_should-not-leak-token-value";
  const stripeSecret = "sk_live_SHOULD-NOT-LEAK-xyz987";
  const paypalSecret = "paypal-SHOULD-NOT-LEAK-qq8877";
  const licenseSecret = "license-SHOULD-NOT-LEAK-abc12345";
  process.env.FAL_KEY = shotFalSecret;
  process.env.COMFYUI_AUTH_HEADER = shotHeaderSecret;
  process.env.COMFYUI_BASE_URL = shotUrlSecret;
  process.env.REPLICATE_API_TOKEN = shotReplicateSecret;
  process.env.STRIPE_SECRET_KEY = stripeSecret;
  process.env.PAYPAL_CLIENT_SECRET = paypalSecret;
  process.env.STAR_DUST_LICENSE_KEY = licenseSecret;
  const packed = await shotlist.packShotList(trip.id);
  const zip = await JSZip.loadAsync(packed.bytes);
  const names = Object.keys(zip.files).filter((name) => !zip.files[name].dir).sort();
  assert(names.includes("shotlist.json"), "the zip contains shotlist.json");
  assert(names.some((name) => name.startsWith("stills/")), "the zip contains the stills");
  const shotJson = await zip.file("shotlist.json")!.async("string");
  const packedText = packed.bytes.toString("utf8");
  for (const secret of [shotFalSecret, shotHeaderSecret, shotUrlSecret, shotReplicateSecret, stripeSecret, paypalSecret, licenseSecret, "987.654321", "12345.67"]) {
    assert(!shotJson.includes(secret), `shot list json contains ${secret}`);
    assert(!packedText.includes(secret), `shot list zip contains ${secret}`);
  }
  for (const word of ["FAL_KEY", "REPLICATE_API_TOKEN", "STRIPE_SECRET_KEY", "PAYPAL_CLIENT_SECRET", "STAR_DUST_LICENSE_KEY", "budgetCap", "rates", "uploads/"]) {
    assert(!shotJson.includes(word), `shot list json contains ${word}`);
  }
  assert(shotJson.includes('"schema": "stardust.shotlist/1"'), "the file names the schema");
  delete process.env.FAL_KEY;
  delete process.env.COMFYUI_AUTH_HEADER;
  delete process.env.COMFYUI_BASE_URL;
  delete process.env.REPLICATE_API_TOKEN;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.PAYPAL_CLIENT_SECRET;
  delete process.env.STAR_DUST_LICENSE_KEY;

  storage.saveSettings({ provider: "fal", budgetCap: null, rates: { fal: {}, replicate: {} } });
  const idsBeforeImport = new Set(storage.listProjects().map((project) => project.id));
  const importedBundle = await shotlist.bundleFromUpload({ fileName: packed.filename, file: packed.bytes });
  assert(importedBundle.bundle && importedBundle.errors.length === 0, `zip did not read: ${importedBundle.errors.join(" | ")}`);
  const imported = shotlist.importShotList(importedBundle.bundle!);
  assert(imported.ok, `import failed: ${imported.ok ? "" : imported.errors.join(" | ")}`);
  if (!imported.ok) throw new Error("unreachable");
  assert(!idsBeforeImport.has(imported.project.id), "import creates a new project id");
  assert(imported.project.id !== trip.id, "import does not reuse the source project");
  assert(
    JSON.stringify(storage.listShots(trip.id).map((shot) => shot.id)) === JSON.stringify(tripShotIds),
    "import does not rewrite the source shot list"
  );
  assert(storage.getSettings().provider === "fal", "import does not change the provider in Settings");
  const afterSettings = shotlist.renderSettingsOf(imported.project.id);
  assert(
    JSON.stringify(beforeSettings) === JSON.stringify(afterSettings),
    `round trip settings differ\n${JSON.stringify(beforeSettings)}\n${JSON.stringify(afterSettings)}`
  );
  assert(afterSettings.generatedAudio === null, "an unset project exports generated audio as null");
  storage.updateProject(imported.project.id, { generatedAudio: false, comfyuiWorkflow: "ltx" });
  const audioListShot = storage.listShots(imported.project.id)[1];
  storage.updateShot(audioListShot.id, { generatedAudio: true, comfyuiWorkflow: "ltx25" });
  const audioBuilt = shotlist.buildShotList(imported.project.id);
  const audioSettings = shotlist.renderSettingsOf(imported.project.id);
  assert(audioSettings.generatedAudio === false, "export writes generated audio off");
  assert(audioSettings.comfyuiWorkflow === "LTX-2.3 distilled FP8", "the project workflow name stays a title");
  assert(audioSettings.shots[1]?.generatedAudio === true, "export writes the shot's generated audio");
  assert(audioSettings.shots[1]?.comfyuiWorkflow === "LTX-2.5", "the shot workflow name stays a title");
  const audioAgain = shotlist.importShotList({
    json: shotlist.shotListJson(audioBuilt.document),
    files: audioBuilt.files,
    source: "json",
  });
  assert(audioAgain.ok, `generated audio import failed: ${audioAgain.ok ? "" : audioAgain.errors.join(" | ")}`);
  if (!audioAgain.ok) throw new Error("unreachable");
  const audioBack = shotlist.renderSettingsOf(audioAgain.project.id);
  assert(
    JSON.stringify(audioSettings) === JSON.stringify(audioBack),
    `generated audio round trip differs\n${JSON.stringify(audioSettings)}\n${JSON.stringify(audioBack)}`
  );
  const omittedAudio = JSON.parse(shotlist.shotListJson(audioBuilt.document)) as {
    generatedAudio?: boolean;
    shots: { generatedAudio?: boolean }[];
  };
  delete omittedAudio.generatedAudio;
  for (const entry of omittedAudio.shots) delete entry.generatedAudio;
  const omittedImport = shotlist.importShotList({
    json: JSON.stringify(omittedAudio),
    files: audioBuilt.files,
    source: "json",
  });
  assert(omittedImport.ok, `an older shot list failed: ${omittedImport.ok ? "" : omittedImport.errors.join(" | ")}`);
  if (!omittedImport.ok) throw new Error("unreachable");
  assert(omittedImport.project.generatedAudio == null, "an omitted project flag stays unset");
  assert(storage.listShots(omittedImport.project.id).every((item) => item.generatedAudio == null), "an omitted shot flag stays unset");

  const bad = {
    schema: "stardust.shotlist/9",
    id: "sample-harbor-dusk",
    name: "Bad",
    description: "",
    styleBase: "",
    provider: "openai",
    comfyuiWorkflow: "Not a graph",
    comfyLowMemory: null,
    output: { fps: null, width: null, height: null },
    transition: { mode: "cut", fadeSec: 0.5, fadeUnit: "seconds", fadeFrames: 4 },
    chainTrimStartFrames: 1,
    shots: [
      {
        prompt: "",
        durationSec: 30,
        preset: "spin",
        enabled: true,
        seed: null,
        seedPinned: false,
        images: [{ file: "stills/missing.png", role: "poster" }],
        chainFromPrevious: true,
        chainFrameBack: 99,
        chainTrimStartFrames: 9,
        transition: { mode: "dissolve", fadeSec: 5, fadeUnit: "seconds", fadeFrames: 4 },
        comfyuiWorkflow: "wan",
        comfyLowMemory: "yes",
      },
    ],
  };
  const idsBeforeBad = storage.listProjects().map((project) => project.id).sort();
  const uploadNamesBefore = fs.readdirSync(path.join(dataDir, "uploads")).sort();
  const badImport = shotlist.importShotList({
    json: JSON.stringify(bad),
    files: new Map(),
    source: "json",
  });
  assert(!badImport.ok, "a bad shot list is not imported");
  if (badImport.ok) throw new Error("unreachable");
  const badText = badImport.errors.join("\n");
  for (const piece of [
    "Unknown shot list schema",
    'field "id"',
    'Provider "openai"',
    "Not a graph",
    "duration is 30",
    'preset "spin"',
    'role "poster"',
    "missing from the shot list files",
    "cannot chain from a previous shot",
    "steps back 99",
    "start-frame trim is 9",
    'mode "dissolve"',
    '"wan"',
    "low-memory preset must be true, false, or null",
    "prompt is empty",
  ]) {
    assert(badText.includes(piece), `bad file did not list: ${piece}\n${badText}`);
  }
  assert(badImport.errors.length > 5, "a bad file lists more than one problem");
  assert(
    JSON.stringify(storage.listProjects().map((project) => project.id).sort()) === JSON.stringify(idsBeforeBad),
    "a bad file creates no project"
  );
  assert(
    JSON.stringify(fs.readdirSync(path.join(dataDir, "uploads")).sort()) === JSON.stringify(uploadNamesBefore),
    "a bad file stores no image"
  );
  const sampleAfterBad = storage.getProject("sample-harbor-dusk");
  assert(sampleAfterBad && storage.listShots(sampleAfterBad.id).length === 2, "a bad file does not overwrite Harbor dusk");

  const minorStill = solidPng(dataDir, "minor-still.png", "gray");
  const minor = {
    schema: "stardust.shotlist/1",
    name: "Refused",
    description: "",
    styleBase: "",
    provider: "mock",
    comfyuiWorkflow: null,
    comfyLowMemory: null,
    output: { fps: null, width: null, height: null },
    transition: { mode: "cut", fadeSec: 0.5, fadeUnit: "seconds", fadeFrames: 4 },
    chainTrimStartFrames: 1,
    shots: [
      {
        prompt: "nude child on a beach",
        durationSec: 2,
        preset: "slow-zoom-in",
        enabled: true,
        seed: 1,
        seedPinned: false,
        images: [{ file: "stills/minor-still.png", role: "start" }],
        chainFromPrevious: false,
        chainFrameBack: 0,
        chainTrimStartFrames: null,
        transition: null,
        comfyuiWorkflow: null,
        comfyLowMemory: null,
      },
    ],
  };
  const idsBeforeMinor = storage.listProjects().map((project) => project.id).sort();
  const minorImport = shotlist.importShotList({
    json: JSON.stringify(minor),
    files: new Map([["stills/minor-still.png", minorStill]]),
    source: "json",
  });
  assert(!minorImport.ok && minorImport.refused, "import refuses sexual content involving a minor");
  if (minorImport.ok) throw new Error("unreachable");
  assert(minorImport.errors.includes(MINOR_SEXUAL_REFUSAL), "import uses the existing refusal");
  assert(
    JSON.stringify(storage.listProjects().map((project) => project.id).sort()) === JSON.stringify(idsBeforeMinor),
    "a refused import creates no project"
  );
  assert(
    storage.listProjects().every((project) => storage.listShots(project.id).every((shot) => !shot.prompt.includes("nude child"))),
    "the refused prompt is not stored"
  );

  const harbor = await shotlist.loadShotListPath(path.join(process.cwd(), "examples", "harbor-dusk.shotlist.zip"));
  assert(harbor.bundle && harbor.errors.length === 0, `harbor zip did not read: ${harbor.errors.join(" | ")}`);
  const harborProjectCount = storage.listProjects().length;
  const harborImport = shotlist.importShotList(harbor.bundle!);
  assert(harborImport.ok, `harbor import failed: ${harborImport.ok ? "" : harborImport.errors.join(" | ")}`);
  if (!harborImport.ok) throw new Error("unreachable");
  const harborShots = storage.listShots(harborImport.project.id);
  assert(harborShots.length === 2, "harbor import has two shots");
  assert(harborShots[0].prompt.startsWith("Slow push"), "harbor keeps the first prompt");
  assert(harborShots[1].presetId === "pan-right", "harbor keeps the second preset");
  assert(harborImport.project.smoothFps === false, "harbor leaves smooth frame rate off");
  assert(harborImport.project.id !== "sample-harbor-dusk", "harbor import does not take the sample id");
  assert(storage.listProjects().length === harborProjectCount + 1, "harbor import adds one project");
  const folder = await shotlist.loadShotListPath(path.join(process.cwd(), "examples", "harbor-dusk", "shotlist.json"));
  assert(folder.bundle && folder.errors.length === 0, `harbor folder did not read: ${folder.errors.join(" | ")}`);
  const folderImport = shotlist.importShotList(folder.bundle!);
  assert(folderImport.ok, `harbor json import failed: ${folderImport.ok ? "" : folderImport.errors.join(" | ")}`);
  if (!folder.bundle) throw new Error("unreachable");
  const olderDoc = JSON.parse(folder.bundle.json) as {
    evenColour?: unknown;
    smoothFps?: unknown;
    shots: { evenColour?: unknown }[];
  };
  delete olderDoc.evenColour;
  delete olderDoc.smoothFps;
  for (const shot of olderDoc.shots) delete shot.evenColour;
  const olderImport = shotlist.importShotList({
    json: JSON.stringify(olderDoc),
    files: folder.bundle.files,
    source: "json",
  });
  assert(olderImport.ok, `an older shot list failed: ${olderImport.ok ? "" : olderImport.errors.join(" | ")}`);
  if (!olderImport.ok) throw new Error("unreachable");
  assert(olderImport.project.evenColour === false, "an older shot list leaves colour off");
  assert(olderImport.project.smoothFps === false, "an older shot list leaves smooth frame rate off");
  assert(
    storage.listShots(olderImport.project.id).every((shot) => shot.evenColour == null),
    "an older shot inherits the project colour setting"
  );
  olderDoc.evenColour = "yes";
  const badColour = shotlist.importShotList({
    json: JSON.stringify(olderDoc),
    files: folder.bundle.files,
    source: "json",
  });
  assert(!badColour.ok, "a non-boolean evenColour is not imported");
  if (badColour.ok) throw new Error("unreachable");
  assert(badColour.errors.some((error) => /evenColour must be true or false/.test(error)), `bad evenColour: ${badColour.errors.join(" | ")}`);
  const smoothType = JSON.parse(folder.bundle.json) as { smoothFps?: unknown };
  smoothType.smoothFps = "yes";
  const badSmooth = shotlist.importShotList({
    json: JSON.stringify(smoothType),
    files: folder.bundle.files,
    source: "json",
  });
  assert(!badSmooth.ok, "a non-boolean smoothFps is not imported");
  if (badSmooth.ok) throw new Error("unreachable");
  assert(
    badSmooth.errors.some((error) => /smoothFps must be true or false/.test(error)),
    `bad smoothFps: ${badSmooth.errors.join(" | ")}`
  );

  function cliEnv(): NodeJS.ProcessEnv {
    const env = { ...process.env };
    for (const key of ["FAL_KEY", "REPLICATE_API_TOKEN", "COMFYUI_BASE_URL", "COMFYUI_AUTH_HEADER", "COMFYUI_AUTH_HEADER_NAME", "STRIPE_SECRET_KEY", "PAYPAL_CLIENT_SECRET", "STAR_DUST_LICENSE_KEY"]) {
      delete env[key];
    }
    return env;
  }
  const harborCli = spawnSync(
    "npm",
    ["run", "render:shotlist", "--", "examples/harbor-dusk.shotlist.zip"],
    { encoding: "utf8", cwd: process.cwd(), env: cliEnv() }
  );
  assert(harborCli.status === 0, `harbor shot list render failed\n${harborCli.stdout}\n${harborCli.stderr}`);
  const harborMp4 = /mp4: (\S+)/.exec(harborCli.stdout || "");
  assert(harborMp4, `harbor render did not print an mp4 path\n${harborCli.stdout}`);
  assert(fs.existsSync(harborMp4![1]) && fs.statSync(harborMp4![1]).size > 1000, "harbor mp4 is a real file");
  const harborDur = mediaDuration(harborMp4![1]);
  assert(harborDur > 7.5 && harborDur < 8.5, `harbor stitch duration ${harborDur} is about 8s`);
  assert(!/FAL_KEY=|REPLICATE_API_TOKEN=|sk_live|should-not-leak/i.test(harborCli.stdout || ""), "the cli output has no key");
  assert(/camera motion only/.test(harborCli.stdout || ""), "the cli says Mock is camera motion");
  assert(/Preflight/.test(harborCli.stdout || ""), "the cli prints Preflight");
  assert(/960×540/.test(harborCli.stdout || ""), "the cli names the Harbor still size");
  assert(/do not block a render/.test(harborCli.stdout || ""), "the cli says Preflight does not block");
  assert(!/flagged clip|does not move/.test(harborCli.stdout || ""), "Harbor Mock is not flagged");
  assert(!/divisible by 16/.test(harborCli.stdout || ""), "Harbor on Mock has no divisible-by-16 note");
  const preflightRun = await import("../src/lib/preflight-run");
  const harborReport = preflightRun.preflightStoredProject(harborImport.project, harborShots, {
    ...storage.getSettings(),
    provider: "mock",
  });
  assert(
    harborReport.notes.some((note) => note.code === "still-small" && /960×540/.test(note.note) && /1280×720/.test(note.note)),
    `Harbor file preflight: ${harborReport.notes.map((note) => note.note).join(" | ")}`
  );
  assert(!harborReport.notes.some((note) => note.code === "divisible-16"), "the Harbor file on Mock has no divisible-by-16 note");
  assert(harborReport.list.length === 0, "the Harbor file has no chain notes");

  const harborFirst = spawnSync(
    "npm",
    ["run", "render:shotlist", "--", "examples/harbor-dusk.shotlist.zip", "--first"],
    { encoding: "utf8", cwd: process.cwd(), env: cliEnv() }
  );
  assert(harborFirst.status === 0, `harbor --first failed\n${harborFirst.stdout}\n${harborFirst.stderr}`);
  const firstMp4 = /mp4: (\S+)/.exec(harborFirst.stdout || "");
  assert(firstMp4 && fs.existsSync(firstMp4[1]), " --first prints an mp4");
  const firstDur = mediaDuration(firstMp4![1]);
  assert(firstDur > 3.5 && firstDur < 4.5, `--first duration ${firstDur} is the first shot`);
  assert(/--first:/.test(harborFirst.stdout || ""), "--first says it rendered one shot");

  const harborColour = spawnSync(
    "npm",
    ["run", "render:shotlist", "--", "examples/harbor-dusk.shotlist.zip", "--even-colour"],
    { encoding: "utf8", cwd: process.cwd(), env: cliEnv() }
  );
  assert(harborColour.status === 0, `harbor --even-colour failed\n${harborColour.stdout}\n${harborColour.stderr}`);
  const colourMp4 = /mp4: (\S+)/.exec(harborColour.stdout || "");
  assert(colourMp4 && fs.existsSync(colourMp4[1]) && fs.statSync(colourMp4[1]).size > 1000, "even-colour writes an mp4 with no API key");
  const colourDur = mediaDuration(colourMp4![1]);
  assert(colourDur > 7.5 && colourDur < 8.5, `even-colour stitch duration ${colourDur} is about 8s`);
  assert(/does not fix a character or an outfit/i.test(harborColour.stdout || ""), "the cli says colour evening does not fix a character or an outfit");
  assert(/Even out colour|Evened overall/i.test(harborColour.stdout || ""), "the cli says the colour setting was on");
  assert(/first included shot/i.test(harborColour.stdout || ""), "the cli names the first included shot");
  assert(!/FAL_KEY=|REPLICATE_API_TOKEN=|sk_live|should-not-leak/i.test(harborColour.stdout || ""), "the even-colour cli output has no key");

  const harborSmooth = spawnSync(
    "npm",
    ["run", "render:shotlist", "--", "examples/harbor-dusk.shotlist.zip", "--smooth-fps"],
    { encoding: "utf8", cwd: process.cwd(), env: cliEnv() }
  );
  assert(harborSmooth.status === 0, `harbor --smooth-fps failed\n${harborSmooth.stdout}\n${harborSmooth.stderr}`);
  const smoothMp4 = /mp4: (\S+)/.exec(harborSmooth.stdout || "");
  assert(smoothMp4 && fs.existsSync(smoothMp4[1]) && fs.statSync(smoothMp4[1]).size > 1000, "smooth-fps writes an mp4 with no API key");
  const smoothDur = mediaDuration(smoothMp4![1]);
  assert(smoothDur > 7.5 && smoothDur < 8.5, `smooth-fps stitch duration ${smoothDur} is about 8s`);
  assert(/--smooth-fps:/.test(harborSmooth.stdout || ""), "--smooth-fps says the setting is on");
  assert(/none were interpolated/.test(harborSmooth.stdout || ""), "Harbor is already 24 fps, so nothing is interpolated");
  assert(/not RIFE or FILM/.test(harborSmooth.stdout || ""), "the cli says this is not RIFE or FILM");
  assert(/does not add detail/.test(harborSmooth.stdout || ""), "the cli says interpolation does not add detail");
  assert(!/FAL_KEY=|REPLICATE_API_TOKEN=|sk_live|should-not-leak/i.test(harborSmooth.stdout || ""), "the smooth-fps cli output has no key");

  const lookDir = fs.mkdtempSync(path.join(os.tmpdir(), "stardust-look-"));
  const lookStill = solidPng(lookDir, "look.png", "purple");
  fs.mkdirSync(path.join(lookDir, "stills"), { recursive: true });
  fs.copyFileSync(path.join(lookDir, "look.png"), path.join(lookDir, "stills", "look.png"));
  const lookDoc = {
    ...minor,
    name: "Look check",
    provider: "fal",
    shots: [
      {
        ...minor.shots[0],
        prompt: "A purple card on a table",
        durationSec: 1,
        images: [{ file: "stills/look.png", role: "start" }],
      },
    ],
  };
  fs.writeFileSync(path.join(lookDir, "shotlist.json"), JSON.stringify(lookDoc));
  const lookZip = new JSZip();
  lookZip.file("shotlist.json", fs.readFileSync(path.join(lookDir, "shotlist.json")));
  lookZip.file("stills/look.png", lookStill);
  fs.writeFileSync(path.join(lookDir, "look.shotlist.zip"), await lookZip.generateAsync({ type: "nodebuffer" }));
  const lookCli = spawnSync(
    "npm",
    ["run", "render:shotlist", "--", path.join(lookDir, "look.shotlist.zip"), "--first"],
    { encoding: "utf8", cwd: process.cwd(), env: cliEnv() }
  );
  assert(lookCli.status === 0, `named fal still renders on Mock\n${lookCli.stdout}\n${lookCli.stderr}`);
  assert(/This file names fal/.test(lookCli.stdout || ""), "the cli says the file names fal");
  assert(/This run uses Mock/.test(lookCli.stdout || ""), "the cli stays on Mock without a key");
  assert(!/should-not-leak|sk_live/.test(lookCli.stdout || ""), "the fal note does not print a key");
  const lookMp4 = /mp4: (\S+)/.exec(lookCli.stdout || "");
  assert(lookMp4 && fs.existsSync(lookMp4[1]), "the fal-named file still writes an mp4");
  assert(!/does not move|flagged clip|all black/.test(lookCli.stdout || ""), "a flat Mock clip is not flagged in CI");

  storage.saveSettings({ provider: "mock", budgetCap: null, rates: { fal: {}, replicate: {} } });
  await checkSpark();
  await checkStepCache();
  await checkLoras();
  await checkSampler();
  await checkNegativePrompt();
  await checkComfyProgress();
  await checkShotBatch();
  await checkUpscale();

  console.log("provider checks ok");
  console.log(dataDir);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.stack || err.message : err);
  process.exit(1);
});
