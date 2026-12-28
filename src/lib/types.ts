export type ProviderId = "mock" | "fal" | "replicate" | "comfyui";

export type SeamMode = "cut" | "crossfade";

/** Seconds keep the 0.25–1s choices. Frames are 0–24 and never longer than 1s. */
export type SeamFadeUnit = "seconds" | "frames";

/** Burn draws the SRT into the picture. Sidecar writes a .srt next to the mp4. */
export type CaptionMode = "burn" | "sidecar";

export type JobKind = "take" | "preview";

export const COMFY_WORKFLOW_IDS = ["svd", "wan", "wan-flf", "ltx", "ltx25", "minimax-h3"] as const;

export type ComfyWorkflowId = (typeof COMFY_WORKFLOW_IDS)[number];

/** Prefix for a graph the builder added under data/workflows. Shipped ids do not use it. */
export const CUSTOM_GRAPH_PREFIX = "custom:";

/**
 * Lowercase slug for a custom graph file pair.
 * One letter, then letters, digits, hyphens, or a single dot between those.
 * No slash, no "..", and no trailing hyphen or dot. At most 48 characters.
 */
export const CUSTOM_GRAPH_SLUG_PATTERN = "[a-z](?:[a-z0-9]|[.-][a-z0-9])*";
const CUSTOM_GRAPH_SLUG = new RegExp(`^${CUSTOM_GRAPH_SLUG_PATTERN}$`);
const CUSTOM_GRAPH_SLUG_MAX = 48;

/** A shipped graph, or custom:<slug>. Stored on settings, a project, and a shot. */
export type ComfyGraphId = ComfyWorkflowId | `custom:${string}`;

export function isComfyWorkflowId(value: unknown): value is ComfyWorkflowId {
  return (
    value === "svd" ||
    value === "wan" ||
    value === "wan-flf" ||
    value === "ltx" ||
    value === "ltx25" ||
    value === "minimax-h3"
  );
}

/** Slug after custom:, or null when the id is not a usable custom graph id. */
export function customGraphSlug(value: string): string | null {
  if (!value.startsWith(CUSTOM_GRAPH_PREFIX)) return null;
  const slug = value.slice(CUSTOM_GRAPH_PREFIX.length);
  if (slug.length > CUSTOM_GRAPH_SLUG_MAX || !CUSTOM_GRAPH_SLUG.test(slug)) return null;
  return slug;
}

export function isCustomGraphId(value: unknown): value is `custom:${string}` {
  return typeof value === "string" && customGraphSlug(value) !== null;
}

export function isComfyGraphId(value: unknown): value is ComfyGraphId {
  return isComfyWorkflowId(value) || isCustomGraphId(value);
}

export function isProviderId(value: unknown): value is ProviderId {
  return value === "mock" || value === "fal" || value === "replicate" || value === "comfyui";
}

/**
 * One ComfyUI LoRA, named the way LoraLoaderModelOnly lists the file.
 * Strength defaults to 1. The stored range is -2 to 2. At most four per list.
 */
export interface LoraRef {
  name: string;
  strength: number;
}

/**
 * ComfyUI Model Sparse Attention.
 * off leaves the graph as it is. spark inserts BlockSparseAttention method spark-attn.
 * Null on a project means off. Null on a shot means inherit the project.
 */
export type SparseAttentionMode = "off" | "spark";

/**
 * ComfyUI Forecast Cache.
 * off leaves the graph as it is. forecast inserts the core ForecastCache node.
 * Null on a project means off. Null on a shot means inherit the project.
 */
export type StepCacheMode = "off" | "forecast";

export type JobStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled";

export interface Project {
  id: string;
  name: string;
  description: string;
  characterSheetPath?: string;
  createdAt: string;
  updatedAt: string;
  shotCount?: number;
  completedCount?: number;
  isSample?: boolean;
  coverPath?: string;
  /** Null inherits the app default in Providers. A custom graph is custom:<slug>. */
  comfyuiWorkflow?: ComfyGraphId | null;
  /** Null inherits the project, then the app default. */
  comfyLowMemory?: boolean | null;
  /**
   * LTX-2.3 and LTX-2.5 only. Null means on.
   * Off keeps the silent mp4. Other graphs ignore this.
   */
  generatedAudio?: boolean | null;
  /** How clips join in the stitch. Cut is the historical hard cut. */
  seamMode: SeamMode;
  /** Crossfade length when the unit is seconds. Ignored for a hard cut and for a frame fade. */
  seamFadeSec: number;
  /** Seconds, or frames. A shot can override this. Default seconds, so older projects stay put. */
  seamFadeUnit: SeamFadeUnit;
  /** Frame count when the unit is frames. 0–24, default 4. Ignored for a hard cut and for seconds. */
  seamFadeFrames: number;
  /**
   * Start frames trimmed from the next clip on a chained hard cut that used the
   * exact last frame. 0 keeps every frame. 1 matches the old one-frame drop.
   * 2–4 also trims early frames a model often re-enacts. Default 1.
   * A shot can override it. Crossfades, unchained shots, and stepped-back
   * chains ignore it.
   */
  chainTrimStartFrames: number;
  /**
   * Legacy mirror of chainTrimStartFrames > 0. Older rows and clients still
   * send this boolean: true means trim 1, false means trim 0.
   */
  dropDuplicateFrame: boolean;
  /**
   * Shared style / character text. Empty by default.
   * Prefixed onto each shot prompt when a take or preview job is created.
   * Text only — not a character lock.
   */
  styleBase: string;
  /**
   * Stitch frame rate. Null uses the majority rate of the clips in the cut.
   * An equal count uses the higher rate. This does not speed clips up.
   */
  outputFps: number | null;
  /** Stitch width. Null, with outputHeight, uses the majority size. */
  outputWidth: number | null;
  /** Stitch height. Set with outputWidth. */
  outputHeight: number | null;
  /**
   * ComfyUI LoRAs for shots that do not set their own list.
   * Empty means none. Not applied on Mock, fal, or Replicate.
   * SVD does not apply them. A custom graph applies them only when its mapping names a model output.
   */
  loras: LoraRef[];
  /**
   * Sampler steps for shots that do not set their own.
   * Null keeps the graph default. A whole number from 1 to 100.
   */
  steps: number | null;
  /**
   * Sampler CFG for shots that do not set their own.
   * Null keeps the graph default. A number from 0 to 30.
   */
  cfg: number | null;
  /**
   * Sparse attention for shots that do not set their own.
   * Null and off leave the graph as it is. spark inserts Model Sparse Attention.
   * SVD is skipped. A graph that already has BlockSparseAttention is skipped.
   */
  sparseAttention: SparseAttentionMode | null;
  /**
   * Step cache for shots that do not set their own.
   * Null and off leave the graph as it is. forecast inserts ForecastCache.
   * SVD is included. A graph that already has ForecastCache, EasyCache, or LazyCache is skipped.
   */
  stepCache: StepCacheMode | null;
  /**
   * Negative prompt for shots that do not set their own.
   * Null keeps the graph's built-in negative prompt.
   * Non-empty text replaces that built-in text on graphs that have a negative input.
   */
  negativePrompt: string | null;
  /**
   * EBU R128 on the final file. Null means on only when a clip has audio.
   * Off when every clip is silent, even if this is true.
   * A music bed masters to −14 LUFS instead when this is on or left at the default.
   */
  loudnessNormalize: boolean | null;
  /** Local audio file. Never sent to a provider. Unset means no music bed. */
  musicBedPath?: string;
  /** Bed level in dB before ducking and before the final master. Default −18. */
  musicLevelDb: number;
  /** Fade in at the start of the cut. 0 is no fade. */
  musicFadeInSec: number;
  /** Fade out at the end of the cut. 0 is no fade. */
  musicFadeOutSec: number;
  /** Local SRT. Never sent to a provider. Unset means no captions. */
  captionsPath?: string;
  /** Null until an SRT is imported. Burn-in or a sidecar file. */
  captionMode: CaptionMode | null;
  /**
   * When true, the stitch evens overall colour and brightness of each later
   * included shot to the first included shot. One whole-clip measurement, so
   * the grade does not flicker. Default false. A shot can override the
   * boundary that leads into it. This does not fix a character or an outfit.
   */
  evenColour: boolean;
  /**
   * When true, the stitch raises a clip below the target frame rate with ffmpeg
   * motion interpolation (minterpolate) instead of repeating frames. The clip
   * stays the same length. Default false. This can warp fast motion or thin
   * edges. It is not RIFE or FILM. It does not add detail, fix a character,
   * or regenerate motion. Export for edit keeps the original takes.
   */
  smoothFps: boolean;
  /**
   * Provider named on an imported shot list. Null on a project made in the studio.
   * Render all still uses the provider in Settings. Export writes this when it is set.
   */
  provider: ProviderId | null;
}

export interface Shot {
  id: string;
  projectId: string;
  position: number;
  prompt: string;
  presetId: string;
  durationSec: number;
  startImagePath?: string;
  endImagePath?: string;
  /** Take the stitch uses. When unset, the stitch uses the newest completed take. */
  selectedJobId?: string;
  /**
   * Approved take. The stitch keeps this clip. Render all, Retake, and
   * out-of-date updates do not replace it. Unset means the shot is not approved.
   */
  approvedJobId?: string;
  /** Hash of the start image at the moment the take was approved. */
  approvedStartStamp?: string;
  /** Hash of the end image at the moment the take was approved. Empty when there was none. */
  approvedEndStamp?: string;
  /**
   * Sequence seed. Unset rows use a stable seed derived from the shot id.
   * Retake stores a new seed here unless the seed is pinned.
   * Try seeds keeps its candidates on the takes.
   */
  seed?: number;
  /** When true, Retake and Retake all keep this number. */
  seedPinned?: boolean;
  /**
   * Completed take that re-rolls and Retake all skip.
   * Left out of the cost estimate. Unset means the shot is not locked.
   */
  lockedJobId?: string;
  /** Null inherits the project, then the app default. A custom graph is custom:<slug>. */
  comfyuiWorkflow?: ComfyGraphId | null;
  /** Null inherits the project, then the app default. */
  comfyLowMemory?: boolean | null;
  /**
   * Null inherits the project. On LTX-2.3 and LTX-2.5, null on the project means on.
   * Off keeps today's silent mp4. SVD, Wan, and a custom graph ignore this.
   */
  generatedAudio?: boolean | null;
  /**
   * Null uses the project LoRA list. An array replaces that list.
   * An empty array means this shot loads no LoRA.
   */
  loras: LoraRef[] | null;
  /**
   * Null uses the project step count. A number replaces it.
   * When both are null, the graph default is used. 1–100.
   */
  steps: number | null;
  /**
   * Null uses the project CFG. A number replaces it.
   * When both are null, the graph default is used. 0–30.
   */
  cfg: number | null;
  /**
   * Null uses the project setting. off leaves this shot's graph as it is.
   * spark inserts Model Sparse Attention even when the project is off.
   */
  sparseAttention: SparseAttentionMode | null;
  /**
   * Null uses the project setting. off leaves this shot's graph as it is.
   * forecast inserts ForecastCache even when the project is off.
   */
  stepCache: StepCacheMode | null;
  /**
   * Null uses the project negative prompt. Non-empty text replaces it.
   * When both are null, the graph's built-in negative prompt is kept.
   */
  negativePrompt: string | null;
  /** When true, the next take starts from a frame near the end of the previous shot. */
  chainFromPrevious: boolean;
  /**
   * How many frames before the end of the previous take to use as the start still.
   * 0 is the last frame. Bounded, because the very last frame is often soft.
   */
  chainFrameBack: number;
  /** Extracted still, stored like any other image. The user's start image stays put. */
  chainedStartImagePath?: string;
  /** Take id the chained still was extracted from. */
  chainedFromJobId?: string;
  /**
   * Frames back that the stored still actually is. 0 means it is the exact last frame.
   * Null until a still has been extracted. Older rows are null and were the last frame.
   */
  chainedFrameBack?: number;
  /** The chainFrameBack setting used when that still was extracted. */
  chainedFrameRequest?: number;
  /**
   * Null inherits the project. 0–4 trims that many start frames on a chained
   * hard cut that used the exact last frame.
   */
  chainTrimStartFrames?: number | null;
  /**
   * Legacy. Null inherits. Older rows: true means trim 1, false means trim 0.
   * Prefer chainTrimStartFrames.
   */
  dropDuplicateFrame?: boolean | null;
  /** Join into this shot. Null inherits the project seam. */
  seamMode?: SeamMode | null;
  /** Null inherits the project crossfade length in seconds. */
  seamFadeSec?: number | null;
  /** Null inherits the project unit. Frames are 0–24 and never longer than 1 second. */
  seamFadeUnit?: SeamFadeUnit | null;
  /** Null inherits the project frame count. Used when this join's unit is frames. */
  seamFadeFrames?: number | null;
  /**
   * Null inherits the project. The boundary that leads into this shot.
   * True evens this shot's overall colour and brightness to the first included
   * shot. False leaves this shot as rendered. The first shot is the reference.
   */
  evenColour?: boolean | null;
  /**
   * When false, Export stitch leaves this shot out and names it.
   * Unset means the shot is included. It can still render.
   */
  enabled?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface MotionPreset {
  id: string;
  label: string;
  promptHint: string;
  zoom: number;
  durationSec: number;
}

/**
 * One flat-black run that met the opening bar.
 * Absent on a clip that is already all black or nearly all black. That flag stands alone.
 */
export interface BlackRun {
  /** Zero-based index of the first flat-black frame in this run. */
  startFrame: number;
  frames: number;
  /** Length in seconds. Null when the frame rate could not be read. */
  sec: number | null;
}

/**
 * Measured after a clip file is written.
 * flagged is what the stitch and the UI use. A dark or slow shot can stay unflagged.
 * Mock clips are not flagged when CI is set. See clip-check.ts for the numbers.
 */
export interface ClipCheck {
  flagged: boolean;
  /** At least 95% of frames are flat black. */
  black: boolean;
  /** Frame-to-frame luma change is at encoder-noise level. */
  frozen: boolean;
  /** Plain language. Empty when the clip is not flagged. */
  status: string;
  /**
   * Ordered ComfyUI notes for a flagged clip.
   * Reported causes of an all-black Wan clip. Not a promise that one of them is this file.
   * A black opening does not use this list.
   */
  hints: string[];
  /** The user asked the stitch to include this clip anyway. */
  includeAnyway: boolean;
  frames: number;
  /** Share of frames that were flat black. Present even when Mock in CI is not flagged. */
  blackFraction: number;
  /** Mean frame-to-frame luma difference after the first frame. Null when motion was not judged. */
  meanMotion: number | null;
  /**
   * Flat-black runs at least as long as the smaller of 0.5 seconds and 12 frames.
   * Empty when the clip is not flagged for a run, including when it is all black.
   * Older rows omit this. Readers treat that as none.
   */
  blackRuns: BlackRun[];
}

export const CLIP_CHECK_HONESTY =
  "This looks at the finished file for a clip that is all black, or nearly all black, for a flat-black run of at least half a second or 12 frames, and for a clip that does not move. A dark shot with a highlight, a short fade from black, or a slow shot can still pass. It does not promise picture quality, a character lock, or lip-sync, and it does not turn the shot list into a long film.";

/** Size relative to the source clip. Null keeps the upscale model's own size. */
export type UpscaleFactor = 1.5 | 2;

/** How the clip frames are enlarged. Omitted on older rows means model. */
export type UpscaleMethod = "model" | "ravu";

/** ImageUpscaleRAVU radius. Larger values sample more neighbours. */
export type RavuRadius = 2 | 3 | 4;

/**
 * A ComfyUI post-pass on a finished take.
 * The source take stays on disk. This job is the new take.
 */
export interface ClipUpscale {
  sourceJobId: string;
  /**
   * File name ComfyUI lists under models/upscale_models.
   * For RAVU this is the label "RAVU 2x", not a weight file.
   */
  model: string;
  factor: UpscaleFactor | null;
  /** VideoDeflicker. On unless the caller turned it off. */
  deflicker: boolean;
  /** Omitted on older rows. Readers treat that as model. */
  method?: UpscaleMethod;
  /** Set when method is ravu. Default 3. */
  radius?: RavuRadius;
}

export interface Job {
  id: string;
  projectId: string;
  shotId?: string;
  prompt: string;
  presetId: string;
  provider: ProviderId;
  /** Preview clips are Mock-only and never count as the shot's take. */
  kind: JobKind;
  status: JobStatus;
  imagePath: string;
  endImagePath?: string;
  characterSheetPath?: string;
  characterNote?: string;
  providerNote?: string;
  outputPath?: string;
  /** Set when the file has been inspected. Absent on older rows. */
  clipCheck?: ClipCheck;
  error?: string;
  createdAt: string;
  updatedAt: string;
  progress?: number;
  /**
   * Live line while the job is queued or running. Not stored.
   * Not part of the content key. ComfyUI may name a phase.
   * Mock, fal, and Replicate are elapsed time only.
   */
  activity?: { label: string; percent?: number };
  modelName?: string;
  durationSec?: number;
  remoteId?: string;
  /** The worker must extract the previous shot's last frame before the provider runs. */
  awaitPreviousFrame?: boolean;
  /** Seed sent to the provider. Mock records it and does not resample pixels from it. */
  seed?: number;
  /** Content key of the inputs that produced this clip. Previews leave it unset. */
  inputKey?: string;
  /**
   * Set when this take is a ComfyUI upscale of an earlier take.
   * Absent on a normal render. Not part of the content key.
   */
  upscale?: ClipUpscale;
}

/** How the user's own rate is applied. There is no built-in vendor price. */
export const BILLING_UNITS = ["second", "clip", "megapixel", "million-tokens"] as const;

export type BillingUnit = (typeof BILLING_UNITS)[number];

/** Fixed frame rate for a video-token or megapixel estimate. Not the stitch rate. */
export const ESTIMATE_FPS = 24;

export interface ModelRate {
  amount: number;
  unit: BillingUnit;
}

/**
 * A bare number is an older rate with no unit. Those stay per second.
 * A unit other than per second is stored with the amount.
 */
export type StoredRate = number | ModelRate;

export interface RateTable {
  fal: Record<string, StoredRate>;
  replicate: Record<string, StoredRate>;
}

export function isBillingUnit(value: unknown): value is BillingUnit {
  return value === "second" || value === "clip" || value === "megapixel" || value === "million-tokens";
}

export function billingUnitOf(rate: StoredRate | null | undefined): BillingUnit {
  if (rate == null || typeof rate === "number") return "second";
  return isBillingUnit(rate.unit) ? rate.unit : "second";
}

export function billingAmountOf(rate: StoredRate | null | undefined): number | null {
  if (typeof rate === "number" && Number.isFinite(rate) && rate >= 0) return rate;
  if (rate && typeof rate === "object" && Number.isFinite(rate.amount) && rate.amount >= 0) return rate.amount;
  return null;
}

export function billingUnitLabel(unit: BillingUnit): string {
  if (unit === "second") return "per second";
  if (unit === "clip") return "per clip";
  if (unit === "megapixel") return "per megapixel of video";
  return "per 1M video tokens";
}

/** Hosted credit meter. Present only when Stripe or PayPal packs are configured. */
export interface CreditEstimate {
  hosted: true;
  required: number;
  balance: number;
  insufficient: boolean;
  perSecond: number;
  label: string;
}

/** One shot on the cost line. Amounts are the user's rate applied to this shot. */
export interface ShotCostLine {
  shotId: string;
  position: number;
  durationSec: number;
  width: number | null;
  height: number | null;
  /** This shot priced on its own. Null when the rate or the still size is missing. */
  amount: number | null;
  /** Render all would send this shot. */
  remaining: boolean;
  /** A finished take is already on disk. */
  hasClip: boolean;
  /** What rendering that existing clip again would add. Null when there is no clip. */
  retakeAdd: number | null;
  /** Locked takes are left out of the totals. */
  locked?: boolean;
}

/** User-entered arithmetic. Never a vendor quote. */
export interface CostEstimate {
  paid: boolean;
  seconds: number;
  /** Set when the rate is per second, including an older rate with no unit. */
  ratePerSecond: number | null;
  /** Amount the budget cap compares. For the shot list, that is what remaining takes add. */
  total: number | null;
  unknown: boolean;
  budgetCap: number | null;
  overBudget: boolean;
  label: string;
  /** Omitted when Stripe and PayPal are unset, so the free studio stays on the Phase 1 shape. */
  credits?: CreditEstimate;
  billingUnit?: BillingUnit | null;
  /** The rate the user typed, in billingUnit. */
  rate?: number | null;
  /** Billed quantity behind total: seconds, clips, megapixels, or millions of video tokens. */
  quantity?: number | null;
  /** Every shot on the list, priced with the same rate. */
  projectTotal?: number | null;
  /** What Render all would newly send. Same number the budget cap uses. */
  remainingTotal?: number | null;
  /** Sum of a retake of each existing clip, each clip on its own. */
  retakeTotal?: number | null;
  shots?: ShotCostLine[];
  /** Enabled shots added together, before a crossfade overlap. */
  clipSumSec?: number;
  /** Joined cut after crossfade overlap. Shorter than clipSumSec when a join fades. */
  joinedRuntimeSec?: number;
  /** Seconds the crossfades remove from the sum of the clips. */
  joinOverlapSec?: number;
  /** Says the estimate bills each clip, and the joined file is shorter when a crossfade overlaps. */
  joinNote?: string;
}

export interface PublicCreditPack {
  id: string;
  label: string;
  credits: number;
}

/** Price shown on the PayPal button. Client id and secret stay off this object. */
export interface PublicPayPalPack {
  id: string;
  label: string;
  credits: number;
  amount: string;
  currency: string;
}

export interface PackWorkflowInfo {
  id: string;
  title: string;
  detail: string;
}

export interface StudioEnv {
  hasFalKey: boolean;
  hasReplicateToken: boolean;
  /** True when COMFYUI_BASE_URL is set. The URL itself is not included. */
  comfyuiUrlFromEnv: boolean;
  /** True when COMFYUI_AUTH_HEADER is set. The header value is not included. */
  comfyuiAuthConfigured: boolean;
  hostedCredits: boolean;
  stripeCredits: boolean;
  paypalCredits: boolean;
  creditBalance: number | null;
  creditPacks: PublicCreditPack[];
  paypalPacks: PublicPayPalPack[];
  packUnlocked: boolean;
  packWorkflows: PackWorkflowInfo[];
}

export interface AppSettings {
  provider: ProviderId;
  comfyuiBaseUrl: string;
  falModel: string;
  replicateModel: string;
  comfyuiWorkflow: ComfyGraphId;
  /** App default for shots and projects that do not override it. */
  comfyLowMemory: boolean;
  rates: RateTable;
  budgetCap: number | null;
}

export const MOTION_PRESETS: MotionPreset[] = [
  {
    id: "slow-zoom-in",
    label: "Slow Zoom In",
    promptHint: "gentle cinematic push-in",
    zoom: 1.25,
    durationSec: 4,
  },
  {
    id: "slow-zoom-out",
    label: "Slow Zoom Out",
    promptHint: "gentle cinematic pull-back",
    zoom: 0.8,
    durationSec: 4,
  },
  {
    id: "pan-right",
    label: "Drift Right",
    promptHint: "slow horizontal drift to the right",
    zoom: 1.15,
    durationSec: 5,
  },
  {
    id: "dramatic-push",
    label: "Dramatic Push",
    promptHint: "dramatic accelerating zoom toward subject",
    zoom: 1.5,
    durationSec: 3,
  },
];

export const EMPTY_RATES: RateTable = { fal: {}, replicate: {} };

export const DEFAULT_SETTINGS: AppSettings = {
  provider: "mock",
  comfyuiBaseUrl: "http://127.0.0.1:8188",
  falModel: "fal-ai/minimax/video-01/image-to-video",
  replicateModel: "stability-ai/stable-video-diffusion",
  comfyuiWorkflow: "svd",
  comfyLowMemory: false,
  rates: { fal: {}, replicate: {} },
  budgetCap: null,
};

export const SAMPLE_PROJECT_ID = "sample-harbor-dusk";

export const MIN_SHOT_SECONDS = 1;
export const MAX_SHOT_SECONDS = 10;

export const MIN_SEAM_FADE_SEC = 0.25;
export const MAX_SEAM_FADE_SEC = 1;
export const DEFAULT_SEAM_FADE_SEC = 0.5;
export const SEAM_FADE_CHOICES = [0.25, 0.5, 0.75, 1] as const;

/** A frame crossfade. 0 is a hard cut. 24 frames is 1s at 24 fps, and the cap at any rate. */
export const MIN_SEAM_FADE_FRAMES = 0;
export const MAX_SEAM_FADE_FRAMES = 24;
export const DEFAULT_SEAM_FADE_FRAMES = 4;
export const SEAM_FADE_FRAME_CHOICES = [
  0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24,
] as const;

/** 0 is the last frame. Twelve is about half a second at 24 fps. */
export const MAX_CHAIN_FRAME_BACK = 12;
export const CHAIN_FRAME_BACK_CHOICES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] as const;

/** Incoming start frames removed on a qualifying chained hard cut. */
export const MIN_CHAIN_TRIM_START_FRAMES = 0;
export const MAX_CHAIN_TRIM_START_FRAMES = 4;
export const DEFAULT_CHAIN_TRIM_START_FRAMES = 1;
export const CHAIN_TRIM_START_CHOICES = [0, 1, 2, 3, 4] as const;

export const CHAIN_HONESTY =
  "Starting from the previous shot's last frame helps continuity of pose and framing. Identity and details still drift over many chained shots. Star Dust does not lock characters.";

export const CHAIN_STALE_NOTE =
  "Out of date. The previous shot's take changed since this one was rendered.";

export const REUSE_SKIP_REASON = "Reused an existing clip. No new spend.";

export const REUSE_LABEL = "Reused · no new spend";

export const REUSE_HONESTY =
  "Reuse loads a finished clip when the still, the effective prompt (including shared style text), the seed, the backend and model or workflow, the render settings, the start-frame trim when it applies, and the upstream clip are unchanged. That avoids paying again for an unchanged shot. It does not promise the same pixels from another backend, and it does not lock a character.";

export const RETAKE_NOTE =
  "Retake gives this shot a new seed and renders it again, plus every chained shot after it until an approved or locked take. A pinned seed stays the number you set. A locked take is skipped. An approved take stays. Earlier takes stay. It does not lock a character, lip-sync, or build a long film.";

export const RETAKE_ALL_NOTE =
  "Retake all rolls a new seed on every shot that is not pinned, then renders those shots. A locked take is skipped and left out of the cost estimate. An approved take stays. This does not lock a character, lip-sync, or build a long film.";

export const LOCKED_HOLD_REASON = "Locked take kept. Not rendered again.";

export const SEED_PIN_NOTE =
  "Pin keeps this number. Retake and Retake all do not roll a new seed while it is pinned. This does not lock a character.";

/** What to tell the user about whether this backend will honor a seed. */
export function seedBackendNote(provider: ProviderId): string {
  if (provider === "fal") {
    return "fal may ignore this seed. Star Dust stores it and sends it on the request. The service can still discard it.";
  }
  if (provider === "replicate") {
    return "Replicate may ignore this seed. Star Dust stores it and sends it on the request. The service can still discard it.";
  }
  if (provider === "mock") {
    return "Mock records this seed. The clip is camera motion on the still. The seed does not redraw the picture.";
  }
  return "The shipped ComfyUI graphs write this seed into the sampler. A graph edited outside Star Dust may ignore it.";
}

export const APPROVED_LABEL = "Approved";

export const APPROVED_MISMATCH_NOTE = "Approved take no longer matches this shot.";

export const APPROVED_HOLD_REASON = "Approved take kept. Not rendered again.";

export const APPROVE_HONESTY =
  "Approve keeps this take in the stitch. Render all, Retake, and out-of-date updates do not replace it. Only unapproved shots between approved takes are marked out of date. This does not lock a character, lip-sync, or build a long film.";

export const DEFAULT_MUSIC_LEVEL_DB = -18;
export const MIN_MUSIC_LEVEL_DB = -40;
export const MAX_MUSIC_LEVEL_DB = 0;
export const DEFAULT_MUSIC_FADE_IN_SEC = 0.25;
export const DEFAULT_MUSIC_FADE_OUT_SEC = 1;
export const MAX_MUSIC_FADE_SEC = 5;
export const MUSIC_LEVEL_CHOICES = [-12, -18, -24, -30] as const;
export const MUSIC_FADE_CHOICES = [0, 0.25, 0.5, 1, 2] as const;

export const FINISH_HONESTY =
  "The music file stays on this machine. It is not sent to a provider. Captions come from the SRT you import. Star Dust does not transcribe speech, does not lip-sync, and does not lock a character or build a long film.";

export interface FinishView {
  /** "music bed, ducked; 14 captions burned in" when that is what the cut will add. */
  line: string;
  music: "ducked" | "level" | null;
  captions: { count: number; mode: CaptionMode } | null;
  captionErrors: string[];
  loudnessNote: string | null;
  fitNote: string | null;
  /** Set when a sidecar .srt was written next to the mp4. */
  sidecarPath?: string;
}

export const CONFORM_HONESTY =
  "Frame rate changes by duplicating or dropping frames, not by speeding a clip up. Smooth frame rate is off unless you turn it on. On, a lower frame rate is raised with ffmpeg motion interpolation (minterpolate) instead of repeated frames. The clip stays the same length. Fast motion and thin edges can warp. This is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. Letterbox and pillarbox keep the picture from being stretched. This does not lock a character, lip-sync, or build a long film.";

export const SMOOTH_FPS_HONESTY =
  "Raises a clip that is below the stitch frame rate with ffmpeg motion interpolation (minterpolate) instead of repeating frames. The clip stays the same length. It runs on CPU, with no GPU and no API key, including on Mock. Fast motion and thin edges can warp. This is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. Off by default.";

export const SHOTLIST_HONESTY =
  "Export shot list zips shotlist.json and the stills it names. The schema is stardust.shotlist/1. API keys, auth headers, environment values, billing rates, and payment or license data are not written. Import creates a new project after the whole file is checked. It does not overwrite a project. This does not lock a character, lip-sync, or build a long film.";

export const EDIT_EXPORT_HONESTY =
  "Export for edit zips the chosen take of each shot: the approved take when one is set, otherwise the current take. Names look like SH010_v03.mp4, so a newer version does not overwrite an earlier file. The CMX3600 EDL follows the shot list, with the same hard cuts and crossfade lengths as the stitch, at the conformed frame rate. It carries cuts, dissolves, and in/out only. It is not a Premiere or Resolve project. The mp4 is a review codec, not a mastering codec. When the project has an SRT, the zip includes captions.srt with times snapped to that conformed frame rate. The zip also includes contact-sheet.png, one thumbnail per shot labelled with the shot id, take version, provider, seed, and duration. Smooth frame rate is not baked into these files. The manifest and the EDL say whether the stitch would raise a lower frame rate with ffmpeg motion interpolation (minterpolate). That can warp fast motion or thin edges. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. This does not lock a character, lip-sync, or build a long film.";

export const HUNT_NOTE =
  "Try 2, 3, or 4 seeds of this one shot and pick a winner. Each candidate stays as a take. The estimate is shown first. A paid run above your typed rate is blocked. It does not lock a character.";

export const HUNT_SEED_CHOICES = [2, 3, 4] as const;

export type HuntSeedCount = (typeof HUNT_SEED_CHOICES)[number];

export function huntSeedCount(value: unknown): HuntSeedCount | null {
  const count = typeof value === "number" ? value : Number(value);
  if (count === 2 || count === 3 || count === 4) return count;
  return null;
}

/** Tail of the previous take, and head of the next, in a seam preview. */
export const SEAM_PREVIEW_SEC = 1.5;

export const SEAM_PREVIEW_HONESTY =
  "Preview seam plays about the last 1.5 seconds of the previous take and the first 1.5 seconds of this one, using the same join as the stitch, including Even out colour between shots when that is on. When Smooth frame rate is on, this preview uses that same ffmpeg motion interpolation. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. It helps you spot the seam. It does not fix drift, a character, or an outfit, lock a character, or guarantee continuity. It does not replace any take.";

export const SEAM_HONESTY =
  "Hard cut is the default. A short crossfade blends the pixels at the join. Length is 0.25–1 second, or 0–24 frames (default 4, never longer than 1 second). A crossfade overlaps, so the joined cut is shorter than the clips added together. Even out colour between shots is off unless you turn it on. That option evens overall colour and brightness only and does not fix a character or an outfit. Smooth frame rate is off unless you turn it on. It raises a lower frame rate with ffmpeg motion interpolation (minterpolate). Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. Star Dust does not lock a character, and does not lip-sync or build a long film.";

export const COLOUR_MATCH_HONESTY =
  "Evens out overall colour and brightness of each later shot to the first included shot. One measurement covers the whole clip, so the grade does not flicker. It does not fix a character, a face, or an outfit. Off by default.";

export const SEAM_FRAME_HONESTY =
  "On a chained hard cut from the previous shot's exact last frame, trim 0–4 frames from the start of the next clip. The default is 1, which drops that repeated frame. 2–4 also trims early frames a model often re-enacts, which softens that freeze at the seam. It does not fix identity or detail drift, and it does not keep identity continuous. A crossfade is left as-is, a shot that is not chained is left as-is, and stepping back from the last frame is left as-is. Star Dust does not lock a character, lip-sync, or build a long film.";

export const FRAME_BACK_HONESTY =
  "0 is the last frame. A few frames earlier skips a soft or blurred ending frame. The start-frame trim runs only for that exact last frame, because only then is the next clip starting on the same moment. Stepping back leaves the previous take whole, so the join can step backward by those frames. It does not fix identity or detail drift.";

export const DROPPED_FRAME_NOTE =
  "Dropped the repeated frame at this hard cut. That does not fix identity or detail drift.";

export const FRAME_BACK_SEAM_NOTE =
  "Started before the last frame, so the frames at the cut differ and nothing was dropped.";

/** Seam note for a trim of more than one start frame. One frame keeps DROPPED_FRAME_NOTE. */
export function startFrameTrimNote(count: number): string {
  if (count <= 1) return DROPPED_FRAME_NOTE;
  return `Trimmed ${count} start frames at this hard cut. That softens a re-enacted freeze at the seam. It does not fix identity or detail drift.`;
}

export const STYLE_BASE_HONESTY =
  "Text only — not a character lock. These words are added in front of every shot when a take or preview is queued. Identity can still drift across shots. Star Dust does not lock a face, lip-sync, or build a long film.";

/** Shared base with surrounding commas removed. Empty when the field is blank or only commas. */
export function styleBaseText(styleBase: string | null | undefined): string {
  return (styleBase ?? "").trim().replace(/^[,\s]+|[,\s]+$/g, "");
}

/**
 * Prompt a provider sees. An empty style base leaves the shot prompt unchanged.
 * A set base is joined as `styleBase, shot prompt`, without a double or dangling comma.
 */
export function effectivePrompt(styleBase: string | null | undefined, shotPrompt: string): string {
  const base = styleBaseText(styleBase);
  if (!base) return shotPrompt;
  const action = shotPrompt.trim().replace(/^[,\s]+/, "");
  if (!action) return base;
  return `${base}, ${action}`;
}

export function clampMusicLevelDb(value: number, fallback = DEFAULT_MUSIC_LEVEL_DB): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value * 10) / 10;
  return Math.min(MAX_MUSIC_LEVEL_DB, Math.max(MIN_MUSIC_LEVEL_DB, rounded));
}

export function clampMusicFadeSec(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value * 1000) / 1000;
  return Math.min(MAX_MUSIC_FADE_SEC, Math.max(0, rounded));
}

export function clampSeamFade(value: number, fallback = DEFAULT_SEAM_FADE_SEC): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value * 1000) / 1000;
  return Math.min(MAX_SEAM_FADE_SEC, Math.max(MIN_SEAM_FADE_SEC, rounded));
}

export function clampSeamFadeFrames(value: number, fallback = DEFAULT_SEAM_FADE_FRAMES): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return fallback;
  return Math.min(MAX_SEAM_FADE_FRAMES, Math.max(MIN_SEAM_FADE_FRAMES, rounded));
}

export function isSeamFadeUnit(value: unknown): value is SeamFadeUnit {
  return value === "seconds" || value === "frames";
}

export function clampChainFrameBack(value: number, fallback = 0): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return fallback;
  return Math.min(MAX_CHAIN_FRAME_BACK, Math.max(0, rounded));
}

export function clampChainTrimStartFrames(
  value: number,
  fallback = DEFAULT_CHAIN_TRIM_START_FRAMES
): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return fallback;
  return Math.min(MAX_CHAIN_TRIM_START_FRAMES, Math.max(MIN_CHAIN_TRIM_START_FRAMES, rounded));
}

/** Older boolean: on dropped one frame, off kept every frame. */
export function chainTrimFromDropDuplicate(dropDuplicateFrame: boolean): number {
  return dropDuplicateFrame ? 1 : 0;
}

/**
 * Project trim from a stored row. A numeric value wins. When it is missing,
 * the old boolean still applies: true → 1, false → 0. Missing both is the default 1.
 */
export function projectChainTrimFromStored(
  chainTrimStartFrames: unknown,
  dropDuplicateFrame: unknown
): number {
  if (chainTrimStartFrames != null && chainTrimStartFrames !== "") {
    const numeric = Number(chainTrimStartFrames);
    if (Number.isFinite(numeric)) return clampChainTrimStartFrames(numeric);
  }
  if (dropDuplicateFrame == null || dropDuplicateFrame === "") return DEFAULT_CHAIN_TRIM_START_FRAMES;
  if (dropDuplicateFrame === false || Number(dropDuplicateFrame) === 0) return 0;
  return 1;
}

/**
 * Shot trim from a stored row. Null means inherit. A numeric value wins.
 * When it is missing, the old boolean still applies: true → 1, false → 0.
 */
export function shotChainTrimFromStored(
  chainTrimStartFrames: unknown,
  dropDuplicateFrame: unknown
): number | null {
  if (chainTrimStartFrames != null && chainTrimStartFrames !== "") {
    const numeric = Number(chainTrimStartFrames);
    if (Number.isFinite(numeric)) return clampChainTrimStartFrames(numeric);
  }
  if (dropDuplicateFrame == null || dropDuplicateFrame === "") return null;
  if (dropDuplicateFrame === false || Number(dropDuplicateFrame) === 0) return 0;
  return 1;
}

export function chainTrimChoiceLabel(frames: number): string {
  const n = clampChainTrimStartFrames(frames);
  if (n === 0) return "0 — keep every frame";
  if (n === 1) return "1 — drop the repeated frame";
  return `${n} — trim ${n} start frames`;
}

/** Plain words for the frame a chained shot starts from. 0 is the last frame. */
export function chainFramePhrase(framesBack: number): string {
  const n = clampChainFrameBack(framesBack);
  if (n === 0) return "last frame";
  if (n === 1) return "frame 1 before the end";
  return `frame ${n} before the end`;
}

/**
 * Index of the still to extract. `appliedBack` is 0 only when that still is the
 * exact last frame, including when a short clip cannot step back as far as asked.
 */
export function frameIndexFromEnd(
  frameCount: number,
  framesBack: number
): { index: number; appliedBack: number } {
  const requested = clampChainFrameBack(framesBack);
  const count = Number.isFinite(frameCount) ? Math.floor(frameCount) : 0;
  if (count < 1) return { index: 0, appliedBack: 0 };
  const index = Math.max(0, count - 1 - requested);
  return { index, appliedBack: count - 1 - index };
}

export function clampDuration(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(MAX_SHOT_SECONDS, Math.max(MIN_SHOT_SECONDS, value));
}

export function presetById(id: string): MotionPreset {
  return MOTION_PRESETS.find((preset) => preset.id === id) ?? MOTION_PRESETS[0];
}
