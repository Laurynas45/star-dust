import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import { v4 as uuidv4 } from "uuid";
import {
  AppSettings,
  ClipUpscale,
  ComfyGraphId,
  isComfyGraphId,
  isProviderId,
  DEFAULT_SEAM_FADE_FRAMES,
  DEFAULT_SEAM_FADE_SEC,
  DEFAULT_SETTINGS,
  EMPTY_RATES,
  Job,
  JobKind,
  LoraRef,
  JobStatus,
  Project,
  ProviderId,
  RateTable,
  StoredRate,
  isBillingUnit,
  SAMPLE_PROJECT_ID,
  SeamFadeUnit,
  SeamMode,
  Shot,
  SparseAttentionMode,
  StepCacheMode,
  chainTrimFromDropDuplicate,
  clampChainFrameBack,
  clampChainTrimStartFrames,
  clampSeamFade,
  clampSeamFadeFrames,
  isSeamFadeUnit,
  DEFAULT_CHAIN_TRIM_START_FRAMES,
  CaptionMode,
  clampMusicFadeSec,
  clampMusicLevelDb,
  DEFAULT_MUSIC_FADE_IN_SEC,
  DEFAULT_MUSIC_FADE_OUT_SEC,
  DEFAULT_MUSIC_LEVEL_DB,
  presetById,
  projectChainTrimFromStored,
  shotChainTrimFromStored,
} from "./types";
import { canonicalFps, evenDim, OUTPUT_DIM_MIN } from "./conform";
import { decodeProjectLoras, decodeShotLoras, encodeProjectLoras, encodeShotLoras } from "./loras";
import { CFG_MAX, CFG_MIN, STEPS_MAX, STEPS_MIN } from "./sampler";
import { isSparseAttentionMode } from "./sparse-attention";
import { isStepCacheMode } from "./step-cache";

type DB = Database.Database;

const globalForDb = globalThis as unknown as { starDustDb?: DB };

function dataRoot(): string {
  return process.env.STAR_DUST_DATA
    ? path.resolve(process.env.STAR_DUST_DATA)
    : path.join(process.cwd(), "data");
}

function uploadsDir(): string {
  return path.join(dataRoot(), "uploads");
}

function outputsDir(): string {
  return path.join(dataRoot(), "outputs");
}

function posix(...parts: string[]): string {
  return path.join(...parts).split(path.sep).join("/");
}

function ensureDataDirs() {
  for (const dir of [dataRoot(), uploadsDir(), outputsDir()]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function openDatabase(): DB {
  ensureDataDirs();
  const db = new Database(path.join(dataRoot(), "star-dust.sqlite"));
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      character_sheet_path TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      comfyui_workflow TEXT,
      comfy_low_memory INTEGER,
      generated_audio INTEGER,
      seam_mode TEXT NOT NULL DEFAULT 'cut',
      seam_fade_sec REAL NOT NULL DEFAULT 0.5,
      seam_fade_unit TEXT NOT NULL DEFAULT 'seconds',
      seam_fade_frames INTEGER NOT NULL DEFAULT 4,
      style_base TEXT NOT NULL DEFAULT '',
      drop_duplicate_frame INTEGER NOT NULL DEFAULT 1,
      chain_trim_start_frames INTEGER NOT NULL DEFAULT 1,
      output_fps REAL,
      output_width INTEGER,
      output_height INTEGER,
      loudness_normalize INTEGER,
      music_bed_path TEXT,
      music_level_db REAL NOT NULL DEFAULT -18,
      music_fade_in_sec REAL NOT NULL DEFAULT 0.25,
      music_fade_out_sec REAL NOT NULL DEFAULT 1,
      captions_path TEXT,
      caption_mode TEXT,
      even_colour INTEGER NOT NULL DEFAULT 0,
      smooth_fps INTEGER NOT NULL DEFAULT 0,
      loras_json TEXT,
      steps INTEGER,
      cfg REAL,
      sparse_attention TEXT,
      step_cache TEXT,
      negative_prompt TEXT
    );
    CREATE TABLE IF NOT EXISTS shots (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      prompt TEXT NOT NULL,
      preset_id TEXT NOT NULL,
      duration_sec REAL NOT NULL,
      start_image_path TEXT,
      end_image_path TEXT,
      selected_job_id TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      comfyui_workflow TEXT,
      comfy_low_memory INTEGER,
      generated_audio INTEGER,
      chain_from_previous INTEGER NOT NULL DEFAULT 0,
      chained_start_image_path TEXT,
      chained_from_job_id TEXT,
      seam_mode TEXT,
      seam_fade_sec REAL,
      seam_fade_unit TEXT,
      seam_fade_frames INTEGER,
      enabled INTEGER NOT NULL DEFAULT 1,
      chain_frame_back INTEGER NOT NULL DEFAULT 0,
      chained_frame_back INTEGER,
      chained_frame_request INTEGER,
      drop_duplicate_frame INTEGER,
      chain_trim_start_frames INTEGER,
      seed INTEGER,
      even_colour INTEGER,
      approved_job_id TEXT,
      approved_start_stamp TEXT,
      approved_end_stamp TEXT,
      loras_json TEXT,
      steps INTEGER,
      cfg REAL,
      sparse_attention TEXT,
      step_cache TEXT,
      negative_prompt TEXT
    );
    CREATE TABLE IF NOT EXISTS jobs (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      shot_id TEXT,
      prompt TEXT NOT NULL,
      preset_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'take',
      status TEXT NOT NULL,
      image_path TEXT NOT NULL,
      end_image_path TEXT,
      character_sheet_path TEXT,
      character_note TEXT,
      provider_note TEXT,
      output_path TEXT,
      error TEXT,
      progress INTEGER NOT NULL DEFAULT 0,
      model_name TEXT,
      duration_sec REAL,
      remote_id TEXT,
      await_previous_frame INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      provider TEXT NOT NULL,
      comfyui_base_url TEXT NOT NULL,
      fal_model TEXT NOT NULL,
      replicate_model TEXT NOT NULL,
      rates_json TEXT NOT NULL DEFAULT '{}',
      budget_cap REAL,
      comfyui_workflow TEXT NOT NULL DEFAULT 'svd',
      comfy_low_memory INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS idx_shots_project ON shots(project_id, position);
    CREATE INDEX IF NOT EXISTS idx_jobs_project ON jobs(project_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_jobs_shot ON jobs(shot_id);
    CREATE TABLE IF NOT EXISTS credit_ledger (
      id TEXT PRIMARY KEY,
      delta INTEGER NOT NULL,
      reason TEXT NOT NULL,
      stripe_session_id TEXT,
      paypal_order_id TEXT,
      detail TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_session
      ON credit_ledger(stripe_session_id)
      WHERE stripe_session_id IS NOT NULL;
  `);
  migrate(db);
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_credit_ledger_paypal
      ON credit_ledger(paypal_order_id)
      WHERE paypal_order_id IS NOT NULL;
  `);
  const settings = db.prepare("SELECT id FROM settings WHERE id = 1").get();
  if (!settings) {
    db.prepare(
      `INSERT INTO settings (
        id, provider, comfyui_base_url, fal_model, replicate_model,
        rates_json, budget_cap, comfyui_workflow
      ) VALUES (1, ?, ?, ?, ?, ?, NULL, ?)`
    ).run(
      DEFAULT_SETTINGS.provider,
      DEFAULT_SETTINGS.comfyuiBaseUrl,
      DEFAULT_SETTINGS.falModel,
      DEFAULT_SETTINGS.replicateModel,
      "{}",
      DEFAULT_SETTINGS.comfyuiWorkflow
    );
  }
  seedSample(db);
  return db;
}

function hasColumn(db: DB, table: string, column: string): boolean {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  return rows.some((row) => row.name === column);
}

function migrate(db: DB) {
  if (!hasColumn(db, "shots", "selected_job_id")) {
    db.exec("ALTER TABLE shots ADD COLUMN selected_job_id TEXT");
  }
  if (!hasColumn(db, "jobs", "kind")) {
    db.exec("ALTER TABLE jobs ADD COLUMN kind TEXT NOT NULL DEFAULT 'take'");
  }
  if (!hasColumn(db, "settings", "rates_json")) {
    db.exec("ALTER TABLE settings ADD COLUMN rates_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!hasColumn(db, "settings", "budget_cap")) {
    db.exec("ALTER TABLE settings ADD COLUMN budget_cap REAL");
  }
  if (!hasColumn(db, "settings", "comfyui_workflow")) {
    db.exec("ALTER TABLE settings ADD COLUMN comfyui_workflow TEXT NOT NULL DEFAULT 'svd'");
  }
  if (!hasColumn(db, "credit_ledger", "paypal_order_id")) {
    db.exec("ALTER TABLE credit_ledger ADD COLUMN paypal_order_id TEXT");
  }
  if (!hasColumn(db, "settings", "comfy_low_memory")) {
    db.exec("ALTER TABLE settings ADD COLUMN comfy_low_memory INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "projects", "comfyui_workflow")) {
    db.exec("ALTER TABLE projects ADD COLUMN comfyui_workflow TEXT");
  }
  if (!hasColumn(db, "projects", "comfy_low_memory")) {
    db.exec("ALTER TABLE projects ADD COLUMN comfy_low_memory INTEGER");
  }
  if (!hasColumn(db, "shots", "comfyui_workflow")) {
    db.exec("ALTER TABLE shots ADD COLUMN comfyui_workflow TEXT");
  }
  if (!hasColumn(db, "shots", "comfy_low_memory")) {
    db.exec("ALTER TABLE shots ADD COLUMN comfy_low_memory INTEGER");
  }
  if (!hasColumn(db, "projects", "generated_audio")) {
    db.exec("ALTER TABLE projects ADD COLUMN generated_audio INTEGER");
  }
  if (!hasColumn(db, "shots", "generated_audio")) {
    db.exec("ALTER TABLE shots ADD COLUMN generated_audio INTEGER");
  }
  if (!hasColumn(db, "projects", "seam_mode")) {
    db.exec("ALTER TABLE projects ADD COLUMN seam_mode TEXT NOT NULL DEFAULT 'cut'");
  }
  if (!hasColumn(db, "projects", "seam_fade_sec")) {
    db.exec("ALTER TABLE projects ADD COLUMN seam_fade_sec REAL NOT NULL DEFAULT 0.5");
  }
  if (!hasColumn(db, "shots", "chain_from_previous")) {
    db.exec("ALTER TABLE shots ADD COLUMN chain_from_previous INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "shots", "chained_start_image_path")) {
    db.exec("ALTER TABLE shots ADD COLUMN chained_start_image_path TEXT");
  }
  if (!hasColumn(db, "shots", "chained_from_job_id")) {
    db.exec("ALTER TABLE shots ADD COLUMN chained_from_job_id TEXT");
  }
  if (!hasColumn(db, "shots", "seam_mode")) {
    db.exec("ALTER TABLE shots ADD COLUMN seam_mode TEXT");
  }
  if (!hasColumn(db, "shots", "seam_fade_sec")) {
    db.exec("ALTER TABLE shots ADD COLUMN seam_fade_sec REAL");
  }
  if (!hasColumn(db, "jobs", "await_previous_frame")) {
    db.exec("ALTER TABLE jobs ADD COLUMN await_previous_frame INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "projects", "style_base")) {
    db.exec("ALTER TABLE projects ADD COLUMN style_base TEXT NOT NULL DEFAULT ''");
  }
  if (!hasColumn(db, "projects", "drop_duplicate_frame")) {
    db.exec("ALTER TABLE projects ADD COLUMN drop_duplicate_frame INTEGER NOT NULL DEFAULT 1");
  }
  if (!hasColumn(db, "shots", "chain_frame_back")) {
    db.exec("ALTER TABLE shots ADD COLUMN chain_frame_back INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "shots", "chained_frame_back")) {
    db.exec("ALTER TABLE shots ADD COLUMN chained_frame_back INTEGER");
  }
  if (!hasColumn(db, "shots", "chained_frame_request")) {
    db.exec("ALTER TABLE shots ADD COLUMN chained_frame_request INTEGER");
  }
  if (!hasColumn(db, "shots", "drop_duplicate_frame")) {
    db.exec("ALTER TABLE shots ADD COLUMN drop_duplicate_frame INTEGER");
  }
  if (!hasColumn(db, "projects", "chain_trim_start_frames")) {
    db.exec("ALTER TABLE projects ADD COLUMN chain_trim_start_frames INTEGER NOT NULL DEFAULT 1");
    db.exec(
      "UPDATE projects SET chain_trim_start_frames = CASE WHEN drop_duplicate_frame = 0 THEN 0 ELSE 1 END"
    );
  }
  if (!hasColumn(db, "shots", "chain_trim_start_frames")) {
    db.exec("ALTER TABLE shots ADD COLUMN chain_trim_start_frames INTEGER");
    db.exec(
      `UPDATE shots SET chain_trim_start_frames = CASE
         WHEN drop_duplicate_frame IS NULL THEN NULL
         WHEN drop_duplicate_frame = 0 THEN 0
         ELSE 1
       END`
    );
  }
  if (!hasColumn(db, "shots", "seed")) {
    db.exec("ALTER TABLE shots ADD COLUMN seed INTEGER");
  }
  if (!hasColumn(db, "jobs", "seed")) {
    db.exec("ALTER TABLE jobs ADD COLUMN seed INTEGER");
  }
  if (!hasColumn(db, "shots", "seed_pinned")) {
    db.exec("ALTER TABLE shots ADD COLUMN seed_pinned INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "shots", "locked_job_id")) {
    db.exec("ALTER TABLE shots ADD COLUMN locked_job_id TEXT");
  }
  if (!hasColumn(db, "jobs", "input_key")) {
    db.exec("ALTER TABLE jobs ADD COLUMN input_key TEXT");
  }
  if (!hasColumn(db, "shots", "approved_job_id")) {
    db.exec("ALTER TABLE shots ADD COLUMN approved_job_id TEXT");
  }
  if (!hasColumn(db, "shots", "approved_start_stamp")) {
    db.exec("ALTER TABLE shots ADD COLUMN approved_start_stamp TEXT");
  }
  if (!hasColumn(db, "shots", "approved_end_stamp")) {
    db.exec("ALTER TABLE shots ADD COLUMN approved_end_stamp TEXT");
  }
  if (!hasColumn(db, "projects", "output_fps")) {
    db.exec("ALTER TABLE projects ADD COLUMN output_fps REAL");
  }
  if (!hasColumn(db, "projects", "output_width")) {
    db.exec("ALTER TABLE projects ADD COLUMN output_width INTEGER");
  }
  if (!hasColumn(db, "projects", "output_height")) {
    db.exec("ALTER TABLE projects ADD COLUMN output_height INTEGER");
  }
  if (!hasColumn(db, "projects", "loudness_normalize")) {
    db.exec("ALTER TABLE projects ADD COLUMN loudness_normalize INTEGER");
  }
  if (!hasColumn(db, "projects", "music_bed_path")) {
    db.exec("ALTER TABLE projects ADD COLUMN music_bed_path TEXT");
  }
  if (!hasColumn(db, "projects", "music_level_db")) {
    db.exec("ALTER TABLE projects ADD COLUMN music_level_db REAL NOT NULL DEFAULT -18");
  }
  if (!hasColumn(db, "projects", "music_fade_in_sec")) {
    db.exec("ALTER TABLE projects ADD COLUMN music_fade_in_sec REAL NOT NULL DEFAULT 0.25");
  }
  if (!hasColumn(db, "projects", "music_fade_out_sec")) {
    db.exec("ALTER TABLE projects ADD COLUMN music_fade_out_sec REAL NOT NULL DEFAULT 1");
  }
  if (!hasColumn(db, "projects", "captions_path")) {
    db.exec("ALTER TABLE projects ADD COLUMN captions_path TEXT");
  }
  if (!hasColumn(db, "projects", "caption_mode")) {
    db.exec("ALTER TABLE projects ADD COLUMN caption_mode TEXT");
  }
  if (!hasColumn(db, "projects", "seam_fade_unit")) {
    db.exec("ALTER TABLE projects ADD COLUMN seam_fade_unit TEXT NOT NULL DEFAULT 'seconds'");
  }
  if (!hasColumn(db, "projects", "seam_fade_frames")) {
    db.exec("ALTER TABLE projects ADD COLUMN seam_fade_frames INTEGER NOT NULL DEFAULT 4");
  }
  if (!hasColumn(db, "shots", "seam_fade_unit")) {
    db.exec("ALTER TABLE shots ADD COLUMN seam_fade_unit TEXT");
  }
  if (!hasColumn(db, "shots", "seam_fade_frames")) {
    db.exec("ALTER TABLE shots ADD COLUMN seam_fade_frames INTEGER");
  }
  if (!hasColumn(db, "shots", "enabled")) {
    db.exec("ALTER TABLE shots ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1");
  }
  if (!hasColumn(db, "projects", "shotlist_provider")) {
    db.exec("ALTER TABLE projects ADD COLUMN shotlist_provider TEXT");
  }
  if (!hasColumn(db, "jobs", "clip_check")) {
    db.exec("ALTER TABLE jobs ADD COLUMN clip_check TEXT");
  }
  if (!hasColumn(db, "projects", "even_colour")) {
    db.exec("ALTER TABLE projects ADD COLUMN even_colour INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "shots", "even_colour")) {
    db.exec("ALTER TABLE shots ADD COLUMN even_colour INTEGER");
  }
  if (!hasColumn(db, "projects", "smooth_fps")) {
    db.exec("ALTER TABLE projects ADD COLUMN smooth_fps INTEGER NOT NULL DEFAULT 0");
  }
  if (!hasColumn(db, "projects", "loras_json")) {
    db.exec("ALTER TABLE projects ADD COLUMN loras_json TEXT");
  }
  if (!hasColumn(db, "shots", "loras_json")) {
    db.exec("ALTER TABLE shots ADD COLUMN loras_json TEXT");
  }
  if (!hasColumn(db, "projects", "steps")) {
    db.exec("ALTER TABLE projects ADD COLUMN steps INTEGER");
  }
  if (!hasColumn(db, "projects", "cfg")) {
    db.exec("ALTER TABLE projects ADD COLUMN cfg REAL");
  }
  if (!hasColumn(db, "shots", "steps")) {
    db.exec("ALTER TABLE shots ADD COLUMN steps INTEGER");
  }
  if (!hasColumn(db, "shots", "cfg")) {
    db.exec("ALTER TABLE shots ADD COLUMN cfg REAL");
  }
  if (!hasColumn(db, "projects", "sparse_attention")) {
    db.exec("ALTER TABLE projects ADD COLUMN sparse_attention TEXT");
  }
  if (!hasColumn(db, "shots", "sparse_attention")) {
    db.exec("ALTER TABLE shots ADD COLUMN sparse_attention TEXT");
  }
  if (!hasColumn(db, "projects", "step_cache")) {
    db.exec("ALTER TABLE projects ADD COLUMN step_cache TEXT");
  }
  if (!hasColumn(db, "shots", "step_cache")) {
    db.exec("ALTER TABLE shots ADD COLUMN step_cache TEXT");
  }
  if (!hasColumn(db, "projects", "negative_prompt")) {
    db.exec("ALTER TABLE projects ADD COLUMN negative_prompt TEXT");
  }
  if (!hasColumn(db, "shots", "negative_prompt")) {
    db.exec("ALTER TABLE shots ADD COLUMN negative_prompt TEXT");
  }
  if (!hasColumn(db, "jobs", "upscale_json")) {
    db.exec("ALTER TABLE jobs ADD COLUMN upscale_json TEXT");
  }
}

function seedSample(db: DB) {
  const count = db.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number };
  if (count.n > 0) return;
  const fixturePath = path.join(process.cwd(), "samples", "project.json");
  const imageName = "harbor-dusk.png";
  const imageSrc = path.join(process.cwd(), "samples", imageName);
  if (!fs.existsSync(fixturePath) || !fs.existsSync(imageSrc)) return;

  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8")) as {
    id: string;
    name: string;
    description: string;
    shots: {
      id: string;
      prompt: string;
      presetId: string;
      durationSec: number;
    }[];
  };
  const destDir = path.join(uploadsDir(), fixture.id);
  fs.mkdirSync(destDir, { recursive: true });
  fs.mkdirSync(path.join(outputsDir(), fixture.id), { recursive: true });
  const destImage = path.join(destDir, imageName);
  fs.copyFileSync(imageSrc, destImage);
  const relImage = posix("uploads", fixture.id, imageName);
  const now = new Date().toISOString();

  const insertProject = db.prepare(
    `INSERT INTO projects (id, name, description, character_sheet_path, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?)`
  );
  const insertShot = db.prepare(
    `INSERT INTO shots (
      id, project_id, position, prompt, preset_id, duration_sec,
      start_image_path, end_image_path, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
  );
  const tx = db.transaction(() => {
    insertProject.run(fixture.id, fixture.name, fixture.description, now, now);
    fixture.shots.forEach((shot, index) => {
      insertShot.run(
        shot.id,
        fixture.id,
        index + 1,
        shot.prompt,
        shot.presetId,
        shot.durationSec,
        relImage,
        now,
        now
      );
    });
  });
  tx();
}

export function getDb(): DB {
  if (!globalForDb.starDustDb) globalForDb.starDustDb = openDatabase();
  return globalForDb.starDustDb;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function mapProject(row: Record<string, unknown>): Project {
  return {
    id: String(row.id),
    name: String(row.name),
    description: String(row.description ?? ""),
    characterSheetPath: str(row.character_sheet_path),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    shotCount: row.shot_count == null ? undefined : Number(row.shot_count),
    completedCount:
      row.completed_count == null ? undefined : Number(row.completed_count),
    isSample: String(row.id) === SAMPLE_PROJECT_ID,
    coverPath: str(row.cover_path),
    comfyuiWorkflow: parseOptionalWorkflow(row.comfyui_workflow),
    comfyLowMemory: parseOptionalFlag(row.comfy_low_memory),
    generatedAudio: parseOptionalFlag(row.generated_audio),
    seamMode: parseSeamMode(row.seam_mode) ?? "cut",
    seamFadeSec:
      row.seam_fade_sec == null ? DEFAULT_SEAM_FADE_SEC : clampSeamFade(Number(row.seam_fade_sec)),
    seamFadeUnit: parseSeamFadeUnit(row.seam_fade_unit) ?? "seconds",
    seamFadeFrames:
      row.seam_fade_frames == null
        ? DEFAULT_SEAM_FADE_FRAMES
        : clampSeamFadeFrames(Number(row.seam_fade_frames)),
    styleBase: String(row.style_base ?? ""),
    outputFps: row.output_fps == null ? null : canonicalFps(Number(row.output_fps)),
    outputWidth: row.output_width == null ? null : evenDim(Number(row.output_width), OUTPUT_DIM_MIN),
    outputHeight: row.output_height == null ? null : evenDim(Number(row.output_height), OUTPUT_DIM_MIN),
    loudnessNormalize:
      row.loudness_normalize == null ? null : Number(row.loudness_normalize) === 1,
    musicBedPath: str(row.music_bed_path),
    musicLevelDb:
      row.music_level_db == null ? DEFAULT_MUSIC_LEVEL_DB : clampMusicLevelDb(Number(row.music_level_db)),
    musicFadeInSec:
      row.music_fade_in_sec == null
        ? DEFAULT_MUSIC_FADE_IN_SEC
        : clampMusicFadeSec(Number(row.music_fade_in_sec), DEFAULT_MUSIC_FADE_IN_SEC),
    musicFadeOutSec:
      row.music_fade_out_sec == null
        ? DEFAULT_MUSIC_FADE_OUT_SEC
        : clampMusicFadeSec(Number(row.music_fade_out_sec), DEFAULT_MUSIC_FADE_OUT_SEC),
    captionsPath: str(row.captions_path),
    captionMode: parseCaptionMode(row.caption_mode),
    provider: isProviderId(row.shotlist_provider) ? row.shotlist_provider : null,
    evenColour: Number(row.even_colour) === 1,
    smoothFps: Number(row.smooth_fps) === 1,
    loras: decodeProjectLoras(row.loras_json),
    steps: decodeSteps(row.steps),
    cfg: decodeCfg(row.cfg),
    sparseAttention: decodeSparse(row.sparse_attention),
    stepCache: decodeStepCache(row.step_cache),
    negativePrompt: decodeNegativePrompt(row.negative_prompt),
    ...trimFields(
      projectChainTrimFromStored(row.chain_trim_start_frames, row.drop_duplicate_frame)
    ),
  };
}

function parseSeamFadeUnit(value: unknown): SeamFadeUnit | null {
  return isSeamFadeUnit(value) ? value : null;
}

function parseCaptionMode(value: unknown): CaptionMode | null {
  if (value === "burn" || value === "sidecar") return value;
  return null;
}

function trimFields(trim: number): { chainTrimStartFrames: number; dropDuplicateFrame: boolean };
function trimFields(trim: number | null): {
  chainTrimStartFrames: number | null;
  dropDuplicateFrame: boolean | null;
};
function trimFields(trim: number | null): {
  chainTrimStartFrames: number | null;
  dropDuplicateFrame: boolean | null;
} {
  return {
    chainTrimStartFrames: trim,
    dropDuplicateFrame: trim == null ? null : trim > 0,
  };
}

function nextOutput(
  current: Project,
  patch: {
    outputFps?: number | null;
    outputWidth?: number | null;
    outputHeight?: number | null;
    loudnessNormalize?: boolean | null;
  }
): {
  outputFps: number | null;
  outputWidth: number | null;
  outputHeight: number | null;
  loudnessNormalize: boolean | null;
} {
  const outputFps =
    patch.outputFps === undefined ? current.outputFps : patch.outputFps == null ? null : canonicalFps(patch.outputFps);
  const width =
    patch.outputWidth === undefined ? current.outputWidth : patch.outputWidth == null ? null : evenDim(patch.outputWidth, OUTPUT_DIM_MIN);
  const height =
    patch.outputHeight === undefined
      ? current.outputHeight
      : patch.outputHeight == null
        ? null
        : evenDim(patch.outputHeight, OUTPUT_DIM_MIN);
  const sized = width == null || height == null ? { outputWidth: null, outputHeight: null } : { outputWidth: width, outputHeight: height };
  const loudnessNormalize =
    patch.loudnessNormalize === undefined ? current.loudnessNormalize : patch.loudnessNormalize;
  return { outputFps, ...sized, loudnessNormalize };
}

function nextProjectTrim(
  current: Project,
  patch: { chainTrimStartFrames?: number; dropDuplicateFrame?: boolean }
): number {
  if (patch.chainTrimStartFrames !== undefined) {
    return clampChainTrimStartFrames(patch.chainTrimStartFrames);
  }
  if (patch.dropDuplicateFrame !== undefined) return chainTrimFromDropDuplicate(patch.dropDuplicateFrame);
  return current.chainTrimStartFrames;
}

function nextShotTrim(
  current: Shot,
  patch: { chainTrimStartFrames?: number | null; dropDuplicateFrame?: boolean | null }
): number | null {
  if (patch.chainTrimStartFrames !== undefined) {
    return patch.chainTrimStartFrames == null
      ? null
      : clampChainTrimStartFrames(patch.chainTrimStartFrames);
  }
  if (patch.dropDuplicateFrame !== undefined) {
    return patch.dropDuplicateFrame == null ? null : chainTrimFromDropDuplicate(patch.dropDuplicateFrame);
  }
  return current.chainTrimStartFrames ?? null;
}

function mapShot(row: Record<string, unknown>): Shot {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    position: Number(row.position),
    prompt: String(row.prompt),
    presetId: String(row.preset_id),
    durationSec: Number(row.duration_sec),
    startImagePath: str(row.start_image_path),
    endImagePath: str(row.end_image_path),
    selectedJobId: str(row.selected_job_id),
    approvedJobId: str(row.approved_job_id),
    approvedStartStamp:
      row.approved_job_id == null || row.approved_job_id === ""
        ? undefined
        : typeof row.approved_start_stamp === "string"
          ? row.approved_start_stamp
          : "",
    approvedEndStamp:
      row.approved_job_id == null || row.approved_job_id === ""
        ? undefined
        : typeof row.approved_end_stamp === "string"
          ? row.approved_end_stamp
          : "",
    seed: row.seed == null || !Number.isFinite(Number(row.seed)) ? undefined : Math.floor(Number(row.seed)),
    seedPinned: Number(row.seed_pinned) === 1,
    lockedJobId: str(row.locked_job_id),
    comfyuiWorkflow: parseOptionalWorkflow(row.comfyui_workflow),
    comfyLowMemory: parseOptionalFlag(row.comfy_low_memory),
    generatedAudio: parseOptionalFlag(row.generated_audio),
    chainFromPrevious: Number(row.chain_from_previous) === 1,
    chainFrameBack: clampChainFrameBack(row.chain_frame_back == null ? 0 : Number(row.chain_frame_back)),
    chainedStartImagePath: str(row.chained_start_image_path),
    chainedFromJobId: str(row.chained_from_job_id),
    chainedFrameBack:
      row.chained_frame_back == null ? undefined : clampChainFrameBack(Number(row.chained_frame_back)),
    chainedFrameRequest:
      row.chained_frame_request == null
        ? undefined
        : clampChainFrameBack(Number(row.chained_frame_request)),
    ...trimFields(shotChainTrimFromStored(row.chain_trim_start_frames, row.drop_duplicate_frame)),
    seamMode: parseSeamMode(row.seam_mode),
    seamFadeSec: row.seam_fade_sec == null ? null : clampSeamFade(Number(row.seam_fade_sec)),
    seamFadeUnit: parseSeamFadeUnit(row.seam_fade_unit),
    seamFadeFrames: row.seam_fade_frames == null ? null : clampSeamFadeFrames(Number(row.seam_fade_frames)),
    evenColour:
      row.even_colour == null || row.even_colour === "" ? null : Number(row.even_colour) === 1,
    loras: decodeShotLoras(row.loras_json),
    steps: decodeSteps(row.steps),
    cfg: decodeCfg(row.cfg),
    sparseAttention: decodeSparse(row.sparse_attention),
    stepCache: decodeStepCache(row.step_cache),
    negativePrompt: decodeNegativePrompt(row.negative_prompt),
    enabled: row.enabled == null ? true : Number(row.enabled) !== 0,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapJob(row: Record<string, unknown>): Job {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    shotId: str(row.shot_id),
    prompt: String(row.prompt),
    presetId: String(row.preset_id),
    provider: String(row.provider) as ProviderId,
    kind: row.kind === "preview" ? "preview" : "take",
    status: String(row.status) as JobStatus,
    imagePath: String(row.image_path),
    endImagePath: str(row.end_image_path),
    characterSheetPath: str(row.character_sheet_path),
    characterNote: str(row.character_note),
    providerNote: str(row.provider_note),
    outputPath: str(row.output_path),
    error: str(row.error),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    progress: Number(row.progress ?? 0),
    modelName: str(row.model_name),
    durationSec: row.duration_sec == null ? undefined : Number(row.duration_sec),
    remoteId: str(row.remote_id),
    awaitPreviousFrame: Number(row.await_previous_frame) === 1,
    seed: row.seed == null || !Number.isFinite(Number(row.seed)) ? undefined : Math.floor(Number(row.seed)),
    inputKey: str(row.input_key),
    clipCheck: parseClipCheck(row.clip_check),
    upscale: parseUpscale(row.upscale_json),
  };
}

function parseUpscale(raw: unknown): ClipUpscale | undefined {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<ClipUpscale>;
    if (!value || typeof value !== "object") return undefined;
    if (typeof value.sourceJobId !== "string" || !value.sourceJobId.trim()) return undefined;
    if (typeof value.model !== "string" || !value.model.trim()) return undefined;
    if (value.factor != null && value.factor !== 1.5 && value.factor !== 2) return undefined;
    if (value.method != null && value.method !== "model" && value.method !== "ravu") return undefined;
    if (value.radius != null && value.radius !== 2 && value.radius !== 3 && value.radius !== 4) return undefined;
    return {
      sourceJobId: value.sourceJobId,
      model: value.model,
      factor: value.factor == null ? null : value.factor,
      deflicker: value.deflicker !== false,
      ...(value.method === "ravu" || value.method === "model" ? { method: value.method } : {}),
      ...(value.radius === 2 || value.radius === 3 || value.radius === 4 ? { radius: value.radius } : {}),
    };
  } catch {
    return undefined;
  }
}

function parseBlackRuns(raw: unknown): NonNullable<Job["clipCheck"]>["blackRuns"] {
  if (!Array.isArray(raw)) return [];
  const runs: NonNullable<Job["clipCheck"]>["blackRuns"] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as { startFrame?: unknown; frames?: unknown; sec?: unknown };
    const startFrame = Number(row.startFrame);
    const frames = Number(row.frames);
    if (!Number.isInteger(startFrame) || startFrame < 0) continue;
    if (!Number.isInteger(frames) || frames < 1) continue;
    const sec = Number(row.sec);
    runs.push({
      startFrame,
      frames,
      sec: row.sec == null || !Number.isFinite(sec) || sec < 0 ? null : sec,
    });
  }
  return runs;
}

function parseClipCheck(raw: unknown): Job["clipCheck"] {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  try {
    const value = JSON.parse(raw) as Partial<NonNullable<Job["clipCheck"]>>;
    if (!value || typeof value !== "object") return undefined;
    const hints = Array.isArray(value.hints)
      ? value.hints.filter((item): item is string => typeof item === "string")
      : [];
    const mean = Number(value.meanMotion);
    return {
      flagged: value.flagged === true,
      black: value.black === true,
      frozen: value.frozen === true,
      status: typeof value.status === "string" ? value.status : "",
      hints,
      includeAnyway: value.includeAnyway === true,
      frames: Number.isFinite(Number(value.frames)) ? Number(value.frames) : 0,
      blackFraction: Number.isFinite(Number(value.blackFraction)) ? Number(value.blackFraction) : 0,
      meanMotion: value.meanMotion == null || !Number.isFinite(mean) ? null : mean,
      blackRuns: parseBlackRuns(value.blackRuns),
    };
  } catch {
    return undefined;
  }
}

export function getDataPaths() {
  ensureDataDirs();
  return {
    DATA_ROOT: dataRoot(),
    UPLOADS_DIR: uploadsDir(),
    OUTPUTS_DIR: outputsDir(),
  };
}

export function listProjects(): Project[] {
  const rows = getDb()
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM shots s WHERE s.project_id = p.id) AS shot_count,
        (SELECT COUNT(*) FROM jobs j WHERE j.project_id = p.id AND j.status = 'completed' AND COALESCE(j.kind, 'take') != 'preview') AS completed_count,
        (SELECT start_image_path FROM shots s WHERE s.project_id = p.id ORDER BY position ASC LIMIT 1) AS cover_path
       FROM projects p
       ORDER BY updated_at DESC`
    )
    .all() as Record<string, unknown>[];
  return rows.map(mapProject);
}

export function getProject(id: string): Project | undefined {
  const row = getDb()
    .prepare(
      `SELECT p.*,
        (SELECT COUNT(*) FROM shots s WHERE s.project_id = p.id) AS shot_count,
        (SELECT COUNT(*) FROM jobs j WHERE j.project_id = p.id AND j.status = 'completed' AND COALESCE(j.kind, 'take') != 'preview') AS completed_count,
        (SELECT start_image_path FROM shots s WHERE s.project_id = p.id ORDER BY position ASC LIMIT 1) AS cover_path
       FROM projects p WHERE p.id = ?`
    )
    .get(id) as Record<string, unknown> | undefined;
  return row ? mapProject(row) : undefined;
}

function decodeSteps(value: unknown): number | null {
  if (value == null || value === "") return null;
  const steps = Number(value);
  if (!Number.isInteger(steps) || steps < STEPS_MIN || steps > STEPS_MAX) return null;
  return steps;
}

function decodeCfg(value: unknown): number | null {
  if (value == null || value === "") return null;
  const cfg = Number(value);
  if (!Number.isFinite(cfg) || cfg < CFG_MIN || cfg > CFG_MAX) return null;
  return cfg;
}

function decodeSparse(value: unknown): SparseAttentionMode | null {
  return isSparseAttentionMode(value) ? value : null;
}

function decodeStepCache(value: unknown): StepCacheMode | null {
  return isStepCacheMode(value) ? value : null;
}

function decodeNegativePrompt(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function createProject(
  name: string,
  description = "",
  loras: LoraRef[] = [],
  sampler: { steps?: number | null; cfg?: number | null } = {},
  sparseAttention: SparseAttentionMode | null = null,
  stepCache: StepCacheMode | null = null,
  negativePrompt: string | null = null
): Project {
  const now = new Date().toISOString();
  const project: Project = {
    id: uuidv4(),
    name: name.trim() || "Untitled project",
    description: description.trim(),
    createdAt: now,
    updatedAt: now,
    shotCount: 0,
    completedCount: 0,
    seamMode: "cut",
    seamFadeSec: DEFAULT_SEAM_FADE_SEC,
    seamFadeUnit: "seconds",
    seamFadeFrames: DEFAULT_SEAM_FADE_FRAMES,
    styleBase: "",
    chainTrimStartFrames: DEFAULT_CHAIN_TRIM_START_FRAMES,
    dropDuplicateFrame: true,
    outputFps: null,
    outputWidth: null,
    outputHeight: null,
    loudnessNormalize: null,
    musicLevelDb: DEFAULT_MUSIC_LEVEL_DB,
    musicFadeInSec: DEFAULT_MUSIC_FADE_IN_SEC,
    musicFadeOutSec: DEFAULT_MUSIC_FADE_OUT_SEC,
    captionMode: null,
    provider: null,
    evenColour: false,
    smoothFps: false,
    loras,
    steps: sampler.steps ?? null,
    cfg: sampler.cfg ?? null,
    sparseAttention,
    stepCache,
    negativePrompt,
    generatedAudio: null,
  };
  getDb()
    .prepare(
      `INSERT INTO projects (
        id, name, description, character_sheet_path, created_at, updated_at, loras_json, steps, cfg, sparse_attention, step_cache, negative_prompt
      ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      project.id,
      project.name,
      project.description,
      now,
      now,
      encodeProjectLoras(loras),
      project.steps,
      project.cfg,
      project.sparseAttention,
      project.stepCache,
      project.negativePrompt
    );
  fs.mkdirSync(path.join(uploadsDir(), project.id), { recursive: true });
  fs.mkdirSync(path.join(outputsDir(), project.id), { recursive: true });
  return project;
}

export function updateProject(
  id: string,
  patch: Partial<
    Pick<
      Project,
      | "name"
      | "description"
      | "comfyuiWorkflow"
      | "comfyLowMemory"
      | "generatedAudio"
      | "seamMode"
      | "seamFadeSec"
      | "seamFadeUnit"
      | "seamFadeFrames"
      | "styleBase"
      | "chainTrimStartFrames"
      | "dropDuplicateFrame"
      | "outputFps"
      | "outputWidth"
      | "outputHeight"
      | "loudnessNormalize"
      | "musicLevelDb"
      | "musicFadeInSec"
      | "musicFadeOutSec"
      | "captionMode"
      | "provider"
      | "evenColour"
      | "smoothFps"
      | "loras"
      | "steps"
      | "cfg"
      | "sparseAttention"
      | "stepCache"
      | "negativePrompt"
    >
  > & {
    characterSheetPath?: string | null;
    musicBedPath?: string | null;
    captionsPath?: string | null;
  }
): Project | undefined {
  const current = getProject(id);
  if (!current) return undefined;
  const next = {
    name: patch.name !== undefined ? patch.name.trim() || current.name : current.name,
    description:
      patch.description !== undefined ? patch.description.trim() : current.description,
    characterSheetPath:
      patch.characterSheetPath === undefined
        ? current.characterSheetPath ?? null
        : patch.characterSheetPath || null,
    comfyuiWorkflow:
      patch.comfyuiWorkflow === undefined ? current.comfyuiWorkflow ?? null : patch.comfyuiWorkflow,
    comfyLowMemory:
      patch.comfyLowMemory === undefined ? current.comfyLowMemory ?? null : patch.comfyLowMemory,
    generatedAudio:
      patch.generatedAudio === undefined ? current.generatedAudio ?? null : patch.generatedAudio,
    seamMode: patch.seamMode === undefined ? current.seamMode : patch.seamMode,
    seamFadeSec:
      patch.seamFadeSec === undefined ? current.seamFadeSec : clampSeamFade(patch.seamFadeSec),
    seamFadeUnit: patch.seamFadeUnit === undefined ? current.seamFadeUnit : patch.seamFadeUnit,
    seamFadeFrames:
      patch.seamFadeFrames === undefined
        ? current.seamFadeFrames
        : clampSeamFadeFrames(patch.seamFadeFrames),
    styleBase: patch.styleBase === undefined ? current.styleBase : patch.styleBase.trim(),
    chainTrimStartFrames: nextProjectTrim(current, patch),
    ...nextOutput(current, patch),
    musicBedPath:
      patch.musicBedPath === undefined ? current.musicBedPath ?? null : patch.musicBedPath || null,
    musicLevelDb:
      patch.musicLevelDb === undefined ? current.musicLevelDb : clampMusicLevelDb(patch.musicLevelDb),
    musicFadeInSec:
      patch.musicFadeInSec === undefined
        ? current.musicFadeInSec
        : clampMusicFadeSec(patch.musicFadeInSec, DEFAULT_MUSIC_FADE_IN_SEC),
    musicFadeOutSec:
      patch.musicFadeOutSec === undefined
        ? current.musicFadeOutSec
        : clampMusicFadeSec(patch.musicFadeOutSec, DEFAULT_MUSIC_FADE_OUT_SEC),
    captionsPath:
      patch.captionsPath === undefined ? current.captionsPath ?? null : patch.captionsPath || null,
    captionMode: patch.captionMode === undefined ? current.captionMode : patch.captionMode,
    provider:
      patch.provider === undefined
        ? current.provider
        : patch.provider && isProviderId(patch.provider)
          ? patch.provider
          : null,
    evenColour: patch.evenColour === undefined ? current.evenColour : patch.evenColour,
    smoothFps: patch.smoothFps === undefined ? current.smoothFps : patch.smoothFps,
    loras: patch.loras === undefined ? current.loras : patch.loras,
    steps: patch.steps === undefined ? current.steps : patch.steps,
    cfg: patch.cfg === undefined ? current.cfg : patch.cfg,
    sparseAttention: patch.sparseAttention === undefined ? current.sparseAttention : patch.sparseAttention,
    stepCache: patch.stepCache === undefined ? current.stepCache : patch.stepCache,
    negativePrompt: patch.negativePrompt === undefined ? current.negativePrompt : patch.negativePrompt,
    updatedAt: new Date().toISOString(),
  };
  getDb()
    .prepare(
      `UPDATE projects
       SET name = ?, description = ?, character_sheet_path = ?, updated_at = ?,
           comfyui_workflow = ?, comfy_low_memory = ?, seam_mode = ?, seam_fade_sec = ?,
           seam_fade_unit = ?, seam_fade_frames = ?,
           style_base = ?, drop_duplicate_frame = ?, chain_trim_start_frames = ?,
           output_fps = ?, output_width = ?, output_height = ?, loudness_normalize = ?,
           music_bed_path = ?, music_level_db = ?, music_fade_in_sec = ?, music_fade_out_sec = ?,
           captions_path = ?, caption_mode = ?, shotlist_provider = ?, even_colour = ?,
           smooth_fps = ?, loras_json = ?, generated_audio = ?, steps = ?, cfg = ?,
           sparse_attention = ?, step_cache = ?, negative_prompt = ?
       WHERE id = ?`
    )
    .run(
      next.name,
      next.description,
      next.characterSheetPath,
      next.updatedAt,
      next.comfyuiWorkflow,
      next.comfyLowMemory == null ? null : next.comfyLowMemory ? 1 : 0,
      next.seamMode,
      next.seamFadeSec,
      next.seamFadeUnit,
      next.seamFadeFrames,
      next.styleBase,
      next.chainTrimStartFrames > 0 ? 1 : 0,
      next.chainTrimStartFrames,
      next.outputFps,
      next.outputWidth,
      next.outputHeight,
      next.loudnessNormalize == null ? null : next.loudnessNormalize ? 1 : 0,
      next.musicBedPath,
      next.musicLevelDb,
      next.musicFadeInSec,
      next.musicFadeOutSec,
      next.captionsPath,
      next.captionMode,
      next.provider,
      next.evenColour ? 1 : 0,
      next.smoothFps ? 1 : 0,
      encodeProjectLoras(next.loras),
      next.generatedAudio == null ? null : next.generatedAudio ? 1 : 0,
      next.steps,
      next.cfg,
      next.sparseAttention,
      next.stepCache,
      next.negativePrompt,
      id
    );
  return getProject(id);
}

export function deleteProject(id: string): boolean {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM jobs WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM shots WHERE project_id = ?").run(id);
    db.prepare("DELETE FROM projects WHERE id = ?").run(id);
  });
  tx();
  for (const dir of [
    path.join(uploadsDir(), id),
    path.join(outputsDir(), id),
  ]) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  return true;
}

export function touchProject(id: string) {
  getDb()
    .prepare("UPDATE projects SET updated_at = ? WHERE id = ?")
    .run(new Date().toISOString(), id);
}

export function listShots(projectId: string): Shot[] {
  const rows = getDb()
    .prepare(
      "SELECT * FROM shots WHERE project_id = ? ORDER BY position ASC, created_at ASC"
    )
    .all(projectId) as Record<string, unknown>[];
  return rows.map(mapShot);
}

export function getShot(id: string): Shot | undefined {
  const row = getDb().prepare("SELECT * FROM shots WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapShot(row) : undefined;
}

export function createShot(input: {
  projectId: string;
  prompt: string;
  presetId: string;
  durationSec: number;
  startImagePath?: string;
  endImagePath?: string;
  comfyuiWorkflow?: ComfyGraphId | null;
  comfyLowMemory?: boolean | null;
  generatedAudio?: boolean | null;
  chainFromPrevious?: boolean;
  chainFrameBack?: number;
  loras?: LoraRef[] | null;
  steps?: number | null;
  cfg?: number | null;
  sparseAttention?: SparseAttentionMode | null;
  stepCache?: StepCacheMode | null;
  negativePrompt?: string | null;
  id?: string;
}): Shot {
  const now = new Date().toISOString();
  const max = getDb()
    .prepare("SELECT COALESCE(MAX(position), 0) AS max FROM shots WHERE project_id = ?")
    .get(input.projectId) as { max: number };
  const shot: Shot = {
    id: input.id ?? uuidv4(),
    projectId: input.projectId,
    position: Number(max.max) + 1,
    prompt: input.prompt.trim(),
    presetId: presetById(input.presetId).id,
    durationSec: input.durationSec,
    startImagePath: input.startImagePath,
    endImagePath: input.endImagePath,
    comfyuiWorkflow: input.comfyuiWorkflow ?? null,
    comfyLowMemory: input.comfyLowMemory ?? null,
    generatedAudio: input.generatedAudio ?? null,
    chainFromPrevious: Boolean(input.chainFromPrevious),
    chainFrameBack: clampChainFrameBack(input.chainFrameBack ?? 0),
    evenColour: null,
    loras: input.loras === undefined ? null : input.loras,
    steps: input.steps ?? null,
    cfg: input.cfg ?? null,
    sparseAttention: input.sparseAttention ?? null,
    stepCache: input.stepCache ?? null,
    negativePrompt: input.negativePrompt ?? null,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO shots (
        id, project_id, position, prompt, preset_id, duration_sec,
        start_image_path, end_image_path, created_at, updated_at,
        comfyui_workflow, comfy_low_memory, chain_from_previous, chain_frame_back,
        loras_json, generated_audio, steps, cfg, sparse_attention, step_cache, negative_prompt
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      shot.id,
      shot.projectId,
      shot.position,
      shot.prompt,
      shot.presetId,
      shot.durationSec,
      shot.startImagePath ?? null,
      shot.endImagePath ?? null,
      shot.createdAt,
      shot.updatedAt,
      shot.comfyuiWorkflow,
      shot.comfyLowMemory == null ? null : shot.comfyLowMemory ? 1 : 0,
      shot.chainFromPrevious ? 1 : 0,
      shot.chainFrameBack,
      encodeShotLoras(shot.loras),
      shot.generatedAudio == null ? null : shot.generatedAudio ? 1 : 0,
      shot.steps,
      shot.cfg,
      shot.sparseAttention,
      shot.stepCache,
      shot.negativePrompt
    );
  touchProject(shot.projectId);
  return shot;
}

export function updateShot(
  id: string,
  patch: Partial<
    Omit<
      Pick<
        Shot,
        | "prompt"
        | "presetId"
        | "durationSec"
        | "startImagePath"
        | "endImagePath"
        | "comfyuiWorkflow"
        | "comfyLowMemory"
        | "generatedAudio"
        | "chainFromPrevious"
        | "chainFrameBack"
        | "chainedStartImagePath"
        | "chainedFromJobId"
        | "chainedFrameBack"
        | "chainedFrameRequest"
        | "chainTrimStartFrames"
        | "dropDuplicateFrame"
        | "seamMode"
        | "seamFadeSec"
        | "seamFadeUnit"
        | "seamFadeFrames"
        | "evenColour"
        | "enabled"
        | "seed"
        | "seedPinned"
        | "lockedJobId"
        | "loras"
        | "steps"
        | "cfg"
        | "sparseAttention"
        | "stepCache"
        | "negativePrompt"
      >,
      "seed" | "lockedJobId"
    >
  > & {
    seed?: number | null;
    lockedJobId?: string | null;
    loras?: LoraRef[] | null;
    steps?: number | null;
    cfg?: number | null;
    sparseAttention?: SparseAttentionMode | null;
    stepCache?: StepCacheMode | null;
    negativePrompt?: string | null;
  }
): Shot | undefined {
  const current = getShot(id);
  if (!current) return undefined;
  const next = {
    prompt: patch.prompt !== undefined ? patch.prompt.trim() : current.prompt,
    presetId: patch.presetId ? presetById(patch.presetId).id : current.presetId,
    durationSec: patch.durationSec ?? current.durationSec,
    startImagePath:
      patch.startImagePath !== undefined
        ? patch.startImagePath
        : current.startImagePath ?? null,
    endImagePath:
      patch.endImagePath !== undefined ? patch.endImagePath : current.endImagePath ?? null,
    comfyuiWorkflow:
      patch.comfyuiWorkflow === undefined ? current.comfyuiWorkflow ?? null : patch.comfyuiWorkflow,
    comfyLowMemory:
      patch.comfyLowMemory === undefined ? current.comfyLowMemory ?? null : patch.comfyLowMemory,
    generatedAudio:
      patch.generatedAudio === undefined ? current.generatedAudio ?? null : patch.generatedAudio,
    chainFromPrevious:
      patch.chainFromPrevious === undefined ? current.chainFromPrevious : patch.chainFromPrevious,
    chainFrameBack:
      patch.chainFrameBack === undefined
        ? current.chainFrameBack
        : clampChainFrameBack(patch.chainFrameBack),
    chainedStartImagePath:
      patch.chainedStartImagePath !== undefined
        ? patch.chainedStartImagePath || null
        : current.chainedStartImagePath ?? null,
    chainedFromJobId:
      patch.chainedFromJobId !== undefined
        ? patch.chainedFromJobId || null
        : current.chainedFromJobId ?? null,
    chainedFrameBack:
      patch.chainedFrameBack === undefined
        ? current.chainedFrameBack ?? null
        : patch.chainedFrameBack == null
          ? null
          : clampChainFrameBack(patch.chainedFrameBack),
    chainedFrameRequest:
      patch.chainedFrameRequest === undefined
        ? current.chainedFrameRequest ?? null
        : patch.chainedFrameRequest == null
          ? null
          : clampChainFrameBack(patch.chainedFrameRequest),
    chainTrimStartFrames: nextShotTrim(current, patch),
    seed:
      patch.seed === undefined
        ? current.seed ?? null
        : patch.seed == null || !Number.isFinite(patch.seed)
          ? null
          : Math.floor(Math.abs(patch.seed)) % 1_000_000_000,
    seedPinned: patch.seedPinned === undefined ? Boolean(current.seedPinned) : patch.seedPinned,
    lockedJobId:
      patch.lockedJobId === undefined ? current.lockedJobId ?? null : patch.lockedJobId || null,
    seamMode: patch.seamMode === undefined ? current.seamMode ?? null : patch.seamMode,
    seamFadeSec:
      patch.seamFadeSec === undefined
        ? current.seamFadeSec ?? null
        : patch.seamFadeSec == null
          ? null
          : clampSeamFade(patch.seamFadeSec),
    seamFadeUnit:
      patch.seamFadeUnit === undefined ? current.seamFadeUnit ?? null : patch.seamFadeUnit,
    seamFadeFrames:
      patch.seamFadeFrames === undefined
        ? current.seamFadeFrames ?? null
        : patch.seamFadeFrames == null
          ? null
          : clampSeamFadeFrames(patch.seamFadeFrames),
    evenColour: patch.evenColour === undefined ? current.evenColour ?? null : patch.evenColour,
    loras: patch.loras === undefined ? current.loras : patch.loras,
    steps: patch.steps === undefined ? current.steps : patch.steps,
    cfg: patch.cfg === undefined ? current.cfg : patch.cfg,
    sparseAttention: patch.sparseAttention === undefined ? current.sparseAttention : patch.sparseAttention,
    stepCache: patch.stepCache === undefined ? current.stepCache : patch.stepCache,
    negativePrompt: patch.negativePrompt === undefined ? current.negativePrompt : patch.negativePrompt,
    enabled: patch.enabled === undefined ? current.enabled !== false : patch.enabled,
    updatedAt: new Date().toISOString(),
  };
  getDb()
    .prepare(
      `UPDATE shots
       SET prompt = ?, preset_id = ?, duration_sec = ?, start_image_path = ?,
           end_image_path = ?, comfyui_workflow = ?, comfy_low_memory = ?,
           chain_from_previous = ?, chained_start_image_path = ?, chained_from_job_id = ?,
           seam_mode = ?, seam_fade_sec = ?, seam_fade_unit = ?, seam_fade_frames = ?,
           even_colour = ?, enabled = ?, loras_json = ?, steps = ?, cfg = ?, sparse_attention = ?,
           step_cache = ?, negative_prompt = ?,
           chain_frame_back = ?,
           chained_frame_back = ?, chained_frame_request = ?, drop_duplicate_frame = ?,
           chain_trim_start_frames = ?, seed = ?, seed_pinned = ?, locked_job_id = ?, updated_at = ?,
           generated_audio = ?
       WHERE id = ?`
    )
    .run(
      next.prompt,
      next.presetId,
      next.durationSec,
      next.startImagePath,
      next.endImagePath,
      next.comfyuiWorkflow,
      next.comfyLowMemory == null ? null : next.comfyLowMemory ? 1 : 0,
      next.chainFromPrevious ? 1 : 0,
      next.chainedStartImagePath,
      next.chainedFromJobId,
      next.seamMode,
      next.seamFadeSec,
      next.seamFadeUnit,
      next.seamFadeFrames,
      next.evenColour == null ? null : next.evenColour ? 1 : 0,
      next.enabled ? 1 : 0,
      encodeShotLoras(next.loras),
      next.steps,
      next.cfg,
      next.sparseAttention,
      next.stepCache,
      next.negativePrompt,
      next.chainFrameBack,
      next.chainedFrameBack,
      next.chainedFrameRequest,
      next.chainTrimStartFrames == null ? null : next.chainTrimStartFrames > 0 ? 1 : 0,
      next.chainTrimStartFrames,
      next.seed,
      next.seedPinned ? 1 : 0,
      next.lockedJobId,
      next.updatedAt,
      next.generatedAudio == null ? null : next.generatedAudio ? 1 : 0,
      id
    );
  touchProject(current.projectId);
  return getShot(id);
}

export function deleteShot(id: string): boolean {
  const shot = getShot(id);
  if (!shot) return false;
  getDb().prepare("DELETE FROM shots WHERE id = ?").run(id);
  touchProject(shot.projectId);
  return true;
}

export function moveShot(id: string, direction: "up" | "down"): Shot | undefined {
  const shot = getShot(id);
  if (!shot) return undefined;
  const shots = listShots(shot.projectId);
  const index = shots.findIndex((item) => item.id === id);
  const swapIndex = direction === "up" ? index - 1 : index + 1;
  if (swapIndex < 0 || swapIndex >= shots.length) return shot;
  const other = shots[swapIndex];
  const now = new Date().toISOString();
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("UPDATE shots SET position = ?, updated_at = ? WHERE id = ?").run(
      other.position,
      now,
      shot.id
    );
    db.prepare("UPDATE shots SET position = ?, updated_at = ? WHERE id = ?").run(
      shot.position,
      now,
      other.id
    );
  });
  tx();
  touchProject(shot.projectId);
  return getShot(id);
}

export function listJobs(projectId?: string): Job[] {
  const rows = (
    projectId
      ? getDb()
          .prepare(
            "SELECT * FROM jobs WHERE project_id = ? ORDER BY created_at DESC"
          )
          .all(projectId)
      : getDb().prepare("SELECT * FROM jobs ORDER BY created_at DESC").all()
  ) as Record<string, unknown>[];
  return rows.map(mapJob);
}

export function getJob(id: string): Job | undefined {
  const row = getDb().prepare("SELECT * FROM jobs WHERE id = ?").get(id) as
    | Record<string, unknown>
    | undefined;
  return row ? mapJob(row) : undefined;
}

export function createJob(input: {
  projectId: string;
  shotId?: string;
  prompt: string;
  presetId: string;
  provider: ProviderId;
  kind?: JobKind;
  status?: JobStatus;
  imagePath: string;
  endImagePath?: string;
  characterSheetPath?: string;
  characterNote?: string;
  providerNote?: string;
  error?: string;
  modelName?: string;
  durationSec?: number;
  progress?: number;
  awaitPreviousFrame?: boolean;
  seed?: number;
  inputKey?: string;
  upscale?: ClipUpscale;
  createdAt?: string;
}): Job {
  const now = input.createdAt ?? new Date().toISOString();
  const job: Job = {
    id: uuidv4(),
    projectId: input.projectId,
    shotId: input.shotId,
    prompt: input.prompt,
    presetId: input.presetId,
    provider: input.provider,
    kind: input.kind ?? "take",
    status: input.status ?? "queued",
    imagePath: input.imagePath,
    endImagePath: input.endImagePath,
    characterSheetPath: input.characterSheetPath,
    characterNote: input.characterNote,
    providerNote: input.providerNote,
    error: input.error,
    modelName: input.modelName,
    durationSec: input.durationSec,
    progress: input.progress ?? 0,
    awaitPreviousFrame: Boolean(input.awaitPreviousFrame),
    seed:
      input.seed == null || !Number.isFinite(input.seed)
        ? undefined
        : Math.floor(Math.abs(input.seed)) % 1_000_000_000,
    inputKey: input.inputKey,
    upscale: input.upscale,
    createdAt: now,
    updatedAt: now,
  };
  getDb()
    .prepare(
      `INSERT INTO jobs (
        id, project_id, shot_id, prompt, preset_id, provider, kind, status, image_path,
        end_image_path, character_sheet_path, character_note, provider_note,
        output_path, error, progress, model_name, duration_sec, remote_id,
        await_previous_frame, seed, input_key, upscale_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      job.id,
      job.projectId,
      job.shotId ?? null,
      job.prompt,
      job.presetId,
      job.provider,
      job.kind,
      job.status,
      job.imagePath,
      job.endImagePath ?? null,
      job.characterSheetPath ?? null,
      job.characterNote ?? null,
      job.providerNote ?? null,
      job.error ?? null,
      job.progress ?? 0,
      job.modelName ?? null,
      job.durationSec ?? null,
      job.awaitPreviousFrame ? 1 : 0,
      job.seed ?? null,
      job.inputKey ?? null,
      job.upscale ? JSON.stringify(job.upscale) : null,
      job.createdAt,
      job.updatedAt
    );
  touchProject(job.projectId);
  return job;
}

export function updateJob(id: string, patch: Partial<Job>): Job | undefined {
  const current = getJob(id);
  if (!current) return undefined;
  const next: Job = {
    ...current,
    ...patch,
    id: current.id,
    updatedAt: new Date().toISOString(),
  };
  getDb()
    .prepare(
      `UPDATE jobs SET
        status = ?, prompt = ?, preset_id = ?, provider = ?, image_path = ?,
        end_image_path = ?, character_sheet_path = ?, character_note = ?,
        provider_note = ?, output_path = ?, error = ?, progress = ?,
        model_name = ?, duration_sec = ?, remote_id = ?, shot_id = ?,
        await_previous_frame = ?, clip_check = ?, upscale_json = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      next.status,
      next.prompt,
      next.presetId,
      next.provider,
      next.imagePath,
      next.endImagePath ?? null,
      next.characterSheetPath ?? null,
      next.characterNote ?? null,
      next.providerNote ?? null,
      next.outputPath ?? null,
      next.error ?? null,
      next.progress ?? 0,
      next.modelName ?? null,
      next.durationSec ?? null,
      next.remoteId ?? null,
      next.shotId ?? null,
      next.awaitPreviousFrame ? 1 : 0,
      next.clipCheck ? JSON.stringify(next.clipCheck) : null,
      next.upscale ? JSON.stringify(next.upscale) : null,
      next.updatedAt,
      id
    );
  return getJob(id);
}

function cleanRateMap(value: unknown): Record<string, StoredRate> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, StoredRate> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const model = key.trim();
    if (!model) continue;
    if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) {
      out[model] = raw;
      continue;
    }
    if (typeof raw === "string" && raw.trim() !== "") {
      const rate = Number(raw);
      if (Number.isFinite(rate) && rate >= 0) out[model] = rate;
      continue;
    }
    if (raw && typeof raw === "object") {
      const amount = Number((raw as { amount?: unknown }).amount);
      const unit = (raw as { unit?: unknown }).unit;
      if (!Number.isFinite(amount) || amount < 0) continue;
      if (unit == null || unit === "second") out[model] = amount;
      else if (isBillingUnit(unit)) out[model] = { amount, unit };
    }
  }
  return out;
}

function parseRates(raw: unknown): RateTable {
  if (typeof raw !== "string" || !raw.trim()) return { fal: {}, replicate: {} };
  try {
    const parsed = JSON.parse(raw) as { fal?: unknown; replicate?: unknown };
    return { fal: cleanRateMap(parsed.fal), replicate: cleanRateMap(parsed.replicate) };
  } catch {
    return { fal: {}, replicate: {} };
  }
}

function parseWorkflow(value: unknown): ComfyGraphId {
  if (isComfyGraphId(value)) return value;
  return "svd";
}

function parseOptionalWorkflow(value: unknown): ComfyGraphId | null {
  if (isComfyGraphId(value)) return value;
  return null;
}

function parseSeamMode(value: unknown): SeamMode | null {
  if (value === "cut" || value === "crossfade") return value;
  return null;
}

function parseOptionalFlag(value: unknown): boolean | null {
  if (value == null) return null;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  return null;
}

export function getSettings(): AppSettings {
  const row = getDb().prepare("SELECT * FROM settings WHERE id = 1").get() as
    | {
        provider: ProviderId;
        comfyui_base_url: string;
        fal_model: string;
        replicate_model: string;
        rates_json?: string;
        budget_cap?: number | null;
        comfyui_workflow?: string;
        comfy_low_memory?: number | null;
      }
    | undefined;
  if (!row) return { ...DEFAULT_SETTINGS, rates: { ...EMPTY_RATES, fal: {}, replicate: {} } };
  const cap = row.budget_cap;
  return {
    provider: row.provider,
    comfyuiBaseUrl: row.comfyui_base_url,
    falModel: row.fal_model,
    replicateModel: row.replicate_model,
    comfyuiWorkflow: parseWorkflow(row.comfyui_workflow),
    comfyLowMemory: Number(row.comfy_low_memory) === 1,
    rates: parseRates(row.rates_json),
    budgetCap: cap == null || !Number.isFinite(Number(cap)) ? null : Number(cap),
  };
}

export function saveSettings(patch: Partial<AppSettings>): AppSettings {
  const current = getSettings();
  const next: AppSettings = {
    provider: patch.provider ?? current.provider,
    comfyuiBaseUrl: patch.comfyuiBaseUrl ?? current.comfyuiBaseUrl,
    falModel: patch.falModel ?? current.falModel,
    replicateModel: patch.replicateModel ?? current.replicateModel,
    comfyuiWorkflow: patch.comfyuiWorkflow ?? current.comfyuiWorkflow,
    comfyLowMemory: patch.comfyLowMemory ?? current.comfyLowMemory,
    rates: patch.rates ?? current.rates,
    budgetCap: patch.budgetCap === undefined ? current.budgetCap : patch.budgetCap,
  };
  getDb()
    .prepare(
      `UPDATE settings
       SET provider = ?, comfyui_base_url = ?, fal_model = ?, replicate_model = ?,
           rates_json = ?, budget_cap = ?, comfyui_workflow = ?, comfy_low_memory = ?
       WHERE id = 1`
    )
    .run(
      next.provider,
      next.comfyuiBaseUrl,
      next.falModel,
      next.replicateModel,
      JSON.stringify(next.rates),
      next.budgetCap,
      next.comfyuiWorkflow,
      next.comfyLowMemory ? 1 : 0
    );
  return next;
}

/** Hash of an image file. Empty when the shot has no image. Missing files stay distinct from a real file. */
export function imageStamp(relativePath: string | undefined): string {
  if (!relativePath) return "";
  try {
    const abs = resolveDataPath(relativePath);
    if (!fs.existsSync(abs)) return `missing:${relativePath}`;
    return createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
  } catch {
    return `missing:${relativePath}`;
  }
}

/** Drops the pinned take so the newest completed take is the one in the cut. An approved take stays pinned. */
export function clearTakeSelection(shotId: string): void {
  const shot = getShot(shotId);
  if (!shot?.selectedJobId || shot.approvedJobId) return;
  const now = new Date().toISOString();
  getDb()
    .prepare("UPDATE shots SET selected_job_id = NULL, updated_at = ? WHERE id = ?")
    .run(now, shotId);
  touchProject(shot.projectId);
}

export function selectTake(shotId: string, jobId: string): Shot | undefined {
  const shot = getShot(shotId);
  const job = getJob(jobId);
  if (!shot || !job) return undefined;
  if (job.shotId !== shot.id || job.projectId !== shot.projectId) return undefined;
  if (job.kind === "preview") return undefined;
  if (job.status !== "completed" || !job.outputPath) return undefined;
  const now = new Date().toISOString();
  const seed = shot.seedPinned
    ? shot.seed ?? null
    : job.seed == null || !Number.isFinite(job.seed)
      ? shot.seed ?? null
      : Math.floor(job.seed);
  getDb()
    .prepare("UPDATE shots SET selected_job_id = ?, seed = ?, updated_at = ? WHERE id = ?")
    .run(jobId, seed, now, shotId);
  touchProject(shot.projectId);
  return getShot(shotId);
}

/** Locks the chosen completed take. The stitch keeps it until approval is cleared. */
export function approveTake(shotId: string, jobId: string): Shot | undefined {
  const selected = selectTake(shotId, jobId);
  if (!selected) return undefined;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `UPDATE shots
       SET approved_job_id = ?, approved_start_stamp = ?, approved_end_stamp = ?, updated_at = ?
       WHERE id = ?`
    )
    .run(
      jobId,
      imageStamp(selected.startImagePath),
      imageStamp(selected.endImagePath),
      now,
      shotId
    );
  touchProject(selected.projectId);
  return getShot(shotId);
}

/** Drops the lock. The selected take stays until the user picks another. */
export function clearApproval(shotId: string): Shot | undefined {
  const shot = getShot(shotId);
  if (!shot) return undefined;
  const now = new Date().toISOString();
  getDb()
    .prepare(
      `UPDATE shots
       SET approved_job_id = NULL, approved_start_stamp = NULL, approved_end_stamp = NULL, updated_at = ?
       WHERE id = ?`
    )
    .run(now, shotId);
  touchProject(shot.projectId);
  return getShot(shotId);
}

export function saveUpload(projectId: string, filename: string, buffer: Buffer): string {
  ensureDataDirs();
  const safe = filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "image.png";
  const name = `${Date.now()}_${safe}`;
  const dir = path.join(uploadsDir(), projectId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), buffer);
  return posix("uploads", projectId, name);
}

export function resolveDataPath(relativePath: string): string {
  const clean = relativePath.replace(/^[/\\]+/, "").replace(/\\/g, "/");
  if (clean.includes("..")) throw new Error("Invalid path");
  if (!clean.startsWith("uploads/") && !clean.startsWith("outputs/")) {
    throw new Error("Invalid path");
  }
  const full = path.resolve(dataRoot(), clean);
  const root = path.resolve(dataRoot());
  if (!full.startsWith(root + path.sep) && full !== root) {
    throw new Error("Invalid path");
  }
  return full;
}

export function absoluteOutputPath(projectId: string, filename: string): {
  abs: string;
  rel: string;
} {
  ensureDataDirs();
  const dir = path.join(outputsDir(), projectId);
  fs.mkdirSync(dir, { recursive: true });
  const safe = filename.replace(/[^a-zA-Z0-9._-]/g, "_");
  return {
    abs: path.join(dir, safe),
    rel: posix("outputs", projectId, safe),
  };
}

export function completedJobsForGallery(projectId: string): Job[] {
  return listJobs(projectId).filter(
    (job) => job.kind !== "preview" && job.status === "completed" && job.outputPath
  );
}
