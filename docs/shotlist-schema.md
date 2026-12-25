# Shot list file

Schema: `stardust.shotlist/1`

A shot list is `shotlist.json` plus the stills it names. Export shot list puts both in a zip. Import reads that zip, or the JSON file when the stills sit next to it (paths are relative, inside the zip or the folder). The whole file is checked before a project is created. Every problem is listed. Nothing is stored while the file is invalid.

Import always creates a new project. It does not overwrite one you already have. Sexual content involving a minor is refused before a project, a still, or a job is stored.

API keys, auth headers, environment values, billing rates, and payment or license data are not part of the file and are not written on export.

Mock is camera motion on the still, not AI motion. The file does not lock a character, lip-sync, or build a long film. One clip is still the unit.

`examples/harbor-dusk.shotlist.zip` is the Harbor dusk sample. The same list is also `examples/harbor-dusk/shotlist.json` and `examples/harbor-dusk/stills/harbor-dusk.png`.

```bash
npm run render:shotlist -- examples/harbor-dusk.shotlist.zip
```

That imports into a temporary project, prints a Preflight list, renders with Mock, stitches, and prints the mp4 path. No API key and no server. Preflight does not block the render. `--first` renders and stitches only the first enabled shot. `--even-colour` turns on Even out colour between shots for that run. The reference is the first included shot. The grade is overall colour and brightness only. `--smooth-fps` turns on Smooth frame rate for that run. A clip below the stitch rate is raised with ffmpeg minterpolate. The clip stays the same length. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. If the file names fal, Replicate, or ComfyUI, the command still uses Mock unless `--provider` is set and the matching environment value is present (`FAL_KEY`, `REPLICATE_API_TOKEN`, or `COMFYUI_BASE_URL`). It says so when it stays on Mock.

After each clip is written, the command prints a note when the file is all black, nearly all black, has a long flat-black run, or does not move, and that clip is left out of the mp4. The command then exits non-zero. `--include-flagged` puts those clips in the stitch. Mock clips are not flagged when `CI` is `true` or `1`. The thresholds are in the README. This does not promise picture quality.

## Top level

| Field | What it is |
| --- | --- |
| `schema` | Must be `stardust.shotlist/1`. |
| `name` | Project name. Required. |
| `description` | Note. A string. Empty is fine. |
| `styleBase` | Shared style / character text. Empty sends each shot prompt alone. Text only, not a character lock. |
| `provider` | `mock`, `fal`, `replicate`, or `comfyui`. The name of the backend. Render all in the studio still uses Settings. |
| `comfyuiWorkflow` | A workflow name, `custom:<slug>`, or `null` to inherit the app default. Names: Stable Video Diffusion, Wan 2.2 TI2V-5B, Wan 2.2 14B FLF2V, LTX-2.3 distilled FP8, LTX-2.5, MiniMax H3. The internal shipped ids (`svd`, `wan`, `wan-flf`, `ltx`, `ltx25`, `minimax-h3`) are not accepted. A custom graph is the id, such as `custom:wan22-ti2v-5b`, for a pair of files in `data/workflows`. The display name is not accepted. A missing or invalid custom graph is an error, and the file is not imported as another graph. |
| `comfyLowMemory` | `true`, `false`, or `null` to inherit. |
| `generatedAudio` | `true`, `false`, or `null`. LTX-2.3 and LTX-2.5 only. `null` means on. `false` saves a silent mp4. Other graphs ignore it. Omitted means `null`, so an older file keeps the default. |
| `output` | `{ "fps", "width", "height" }`. Each is a number or `null`. `null` leaves that stitch choice to the clips. fps is a whole number from 1 to 60. Width and height are both set, or both `null`, and each is an even number from 16 to 4096. |
| `transition` | The project join. See below. |
| `chainTrimStartFrames` | Whole number from 0 to 4. Default in a new project is 1. |
| `evenColour` | `true` or `false`. Off evens nothing. On, at stitch time, matches each later included shot's overall colour and brightness to the first included shot. One measurement for the whole clip, so the grade does not flicker. It does not fix a character or an outfit. Omitted means `false`, so an older file stays off. |
| `smoothFps` | `true` or `false`. Off raises a lower frame rate by duplicating frames. On, at stitch time, raises a clip below the target rate with ffmpeg motion interpolation (minterpolate). The clip stays the same length. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. Omitted means `false`, so an older file stays off. |
| `loras` | A list of `{ "name", "strength" }`, at most 4. `name` is the file name ComfyUI lists under `models/loras`. `strength` is a number from -2 to 2. Omitted strength is 1. Omitted list means none. A shot can replace this list. |
| `steps` | A whole number from 1 to 100, or omit it. This replaces the graph's step count where that graph has a step input. Omitted means the graph default. |
| `cfg` | A number from 0 to 30, or omit it. This replaces the graph's CFG where that graph has a CFG input. Omitted means the graph default. |
| `sparseAttention` | `off`, `spark`, or `null`. `null` and `off` leave the graph as it is. `spark` inserts ComfyUI Model Sparse Attention (`spark-attn`) on Wan 2.2, LTX-2.3, LTX-2.5, and MiniMax H3. SVD is skipped. A custom graph is changed only when its mapping names a model, and not when the graph already has `BlockSparseAttention`. Omitted means `null`. |
| `stepCache` | `off`, `forecast`, or `null`. `null` and `off` leave the graph as it is. `forecast` inserts ComfyUI Forecast Cache (`ForecastCache`) on SVD, Wan 2.2, LTX-2.3, LTX-2.5, and MiniMax H3. A custom graph is changed only when its mapping names a model, and not when the graph already has `ForecastCache`, `EasyCache`, or `LazyCache`. Omitted means `null`. |
| `negativePrompt` | Text, or omit it. This replaces the graph's built-in negative prompt on Wan 2.2, LTX-2.3, LTX-2.5, and a custom graph whose mapping names `negativePrompt`. Omitted, `null`, or blank means the graph default. SVD and MiniMax H3 have no negative input. |
| `shots` | One object per shot, in order. At least one. At most 200. |

## Transition

```json
{ "mode": "cut", "fadeSec": 0.5, "fadeUnit": "seconds", "fadeFrames": 4 }
```

`mode` is `cut` or `crossfade`. `fadeSec` is from 0.25 to 1. `fadeUnit` is `seconds` or `frames`. `fadeFrames` is a whole number from 0 to 24. A crossfade uses the unit you set. A hard cut keeps the fade fields so the file stays complete.

On a shot, `transition` is that object, or `null` to inherit the project join. The shot value is the join that leads into that shot.

## Shot

| Field | What it is |
| --- | --- |
| `prompt` | Required. The shot action. The style base is not copied into it. |
| `durationSec` | Seconds, from 1 to 10. |
| `preset` | `slow-zoom-in`, `slow-zoom-out`, `pan-right`, or `dramatic-push`. Mock uses this for the camera move. |
| `enabled` | `true` or `false`. `false` leaves the shot out of the stitch and names it. |
| `seed` | A whole number from 0 to 999999999, or `null` when the shot has no stored seed yet. Export writes the number Star Dust would send. |
| `seedPinned` | `true` or `false`. `true` needs a seed number. Pin keeps that number on Retake. It does not lock a character. |
| `images` | `{ "file", "role" }`. `role` is `start` or `end`. One start is required. One end is optional. `file` is a relative path inside the zip or folder, such as `stills/harbor-dusk.png`. No absolute paths and no `..`. |
| `chainFromPrevious` | `true` or `false`. The first shot cannot be `true`. |
| `chainFrameBack` | Whole number from 0 to 12. 0 is the last frame of the previous shot. |
| `chainTrimStartFrames` | Whole number from 0 to 4, or `null` to inherit the project trim. |
| `evenColour` | `true`, `false`, or `null` to inherit the project. The boundary that leads into this shot. `true` matches this shot to the first included shot. `false` leaves this shot's colour as rendered. Omitted means `null`. |
| `comfyuiWorkflow` | A workflow name, `custom:<slug>`, or `null` to inherit the project, then the app default. |
| `comfyLowMemory` | `true`, `false`, or `null` to inherit. |
| `generatedAudio` | `true`, `false`, or `null` to inherit the project. On LTX-2.3 and LTX-2.5, a null project means on. `false` saves a silent mp4. Other graphs ignore it. Omitted means `null`. |
| `loras` | A list of `{ "name", "strength" }`, or `null` to inherit the project list. The same limits as the project list. An empty list means this shot loads no LoRA. Omitted means `null`. |
| `steps` | A whole number from 1 to 100, or omit it to inherit the project. A number replaces the project value. |
| `cfg` | A number from 0 to 30, or omit it to inherit the project. A number replaces the project value. |
| `sparseAttention` | `off`, `spark`, or `null` to inherit the project. `off` leaves this shot's graph as it is. `spark` inserts Model Sparse Attention. Omitted means `null`. |
| `stepCache` | `off`, `forecast`, or `null` to inherit the project. `off` leaves this shot's graph as it is. `forecast` inserts ForecastCache. Omitted means `null`. |
| `negativePrompt` | Text, or omit it to inherit the project. Text replaces the project value. Omitted, `null`, or blank means inherit. |

Unknown fields are an error. A missing field is an error, except `evenColour`, `smoothFps`, `loras`, `generatedAudio`, `steps`, `cfg`, `sparseAttention`, `stepCache`, and `negativePrompt`. An older file that omits `evenColour` stays off on the project and inherits on each shot. An older file that omits `smoothFps` stays off. An older file that omits `loras` has none on the project, and each shot inherits. An older file that omits `generatedAudio` leaves it unset, so LTX-2.3 and LTX-2.5 use generated audio. An older file that omits `steps` or `cfg` leaves that override unset. An older file that omits `sparseAttention` leaves it unset, so the graph stays as it is. An older file that omits `stepCache` leaves it unset, so the graph stays as it is. An older file that omits `negativePrompt` leaves it unset, so the graph keeps its built-in negative prompt. Export writes `steps`, `cfg`, and `negativePrompt` only when they are set. Export writes `sparseAttention` and `stepCache` as `null` when they are unset. A bad duration, an unknown workflow, a missing still, and an unknown schema are all listed together. The file is not partly imported.
