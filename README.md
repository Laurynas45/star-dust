# Star Dust

Star Dust is a local image-to-video studio that works offline with ffmpeg and no GPU. `docker compose up --build` opens the included Harbor dusk sample: render a mock mp4 and download it.

![Star Dust studio with the Harbor dusk sample](docs/studio-home.png)

![Harbor dusk sample, Slow Zoom In, finished mp4](docs/harbor-dusk.gif)

![Harbor dusk shot list rendered and stitched in the studio](docs/studio-stitch.png)

Mock is camera motion only — a Ken Burns move on the still, not AI motion. The shot list is the product: one clip from a still, render the list in order, then export one stitched mp4. That stitch is ffmpeg. It is not another model.

## Which backend should I use?

Clone it and leave Mock on if you only want the shot list and a stitched mp4. The other rows are for when you want generated motion. None of them lock a character, lip-sync a performance, or turn the shot list into a long film. One clip is still the unit.

| Backend | Use it when | Hardware and keys |
| --- | --- | --- |
| Mock (free) | You want the edit with no GPU and no account. CI renders this. | ffmpeg only. Camera motion on the still, not AI motion. No key. |
| ComfyUI on this machine | ComfyUI is already running where Star Dust runs. | No key in Star Dust. Pick SVD, Wan 2.2 TI2V-5B, Wan 2.2 14B first-last frame, LTX-2.3, LTX-2.5, or MiniMax H3 per shot or per project. TI2V-5B stays the low-VRAM Wan path. LTX-2.5 can steer a clip toward an end still without the Wan 14B weights. MiniMax H3 is a large model for a big or rented GPU. Start with the low-memory preset. Memory notes are guidance, not a measured benchmark. |
| ComfyUI on another machine or a rented GPU | You do not have a card that can hold the model (an AMD iGPU laptop is the usual case). Run ComfyUI on a desktop or a rented GPU and point Star Dust at it. | Set `COMFYUI_BASE_URL`. If that host expects a header, set `COMFYUI_AUTH_HEADER`. Both stay in the environment. They are not saved in the database and not shown in the UI. |
| fal | You want a cloud clip and you already have a fal key. | `FAL_KEY` in the environment. A rate you type yourself, in the billing unit you pick. That total is your estimate, not a vendor quote. |
| Replicate | Same idea, on Replicate. | `REPLICATE_API_TOKEN` in the environment. Same kind of self-entered rate. |

## Docker

```bash
docker compose up --build
```

Open [http://localhost:3000](http://localhost:3000). Harbor dusk is already on the studio page, with two shots and a still. Leave the provider on **Mock**, choose **Render all**, then **Export stitch** or download the mp4.

The app listens on port 3000. Clips and the SQLite database stay in `./data` on the host. Keys are not baked into the image. Stripe, PayPal, and a license key are not required. If you later point at fal or Replicate, pass `FAL_KEY` or `REPLICATE_API_TOKEN` in the environment. For ComfyUI on another machine, pass `COMFYUI_BASE_URL` and, only if that server asks for it, `COMFYUI_AUTH_HEADER`. The image includes DejaVu Sans so caption burn-in has a font. If ffmpeg was built without the `subtitles` filter, burn-in stops and names libass instead of drawing nothing. A sidecar `.srt` does not need that filter.

## Providers

| Provider | What you need |
| --- | --- |
| Mock | No key. Camera motion only (ffmpeg Ken Burns). Not AI motion. |
| fal | `FAL_KEY` |
| Replicate | `REPLICATE_API_TOKEN` |
| ComfyUI | A reachable server, on this machine or at `COMFYUI_BASE_URL`. One of the shipped workflows: SVD, Wan 2.2 TI2V-5B, Wan 2.2 14B first-last frame, LTX-2.3, LTX-2.5, or MiniMax H3. Not a node editor. |

Before a fal or Replicate job is created, Star Dust shows the model name. A key is required. Some vendors bill failed generations, and unused credits can expire. This app does not fetch a vendor price.

In Settings you can type a rate for each fal or Replicate model and pick the billing unit: per second, per clip, per 1M video tokens, or per megapixel of video. The rate is a plain setting, not a key. Before a paid render, Star Dust estimates each shot from that shot's still size, its duration, and 24 fps. Per second uses the duration. Per clip counts one clip. Video tokens are width × height × 24 × seconds ÷ 1024. Megapixels of video are width × height × 24 × seconds ÷ 1,000,000. An older rate with no unit stays per second. The shot list shows the total for every shot, what remaining takes add, and what a retake of an existing clip would add. The budget cap uses that same remaining-takes estimate. It is your own estimate, not a vendor quote. Star Dust has no vendor price table. If no rate is set, or a size-based unit cannot read the still, it says the cost is unknown and does not show a number. Mock and ComfyUI are not billed here.

If the key is missing, the job is not marked running. The error names `FAL_KEY` or `REPLICATE_API_TOKEN`.

ComfyUI posts the workflow you picked to `POST /api/prompt`, polls `GET /api/history/<prompt_id>`, and downloads the video from `GET /api/view`. HTTP calls use the canonical `/api/*` routes. The progress socket stays at `/ws`. `COMFYUI_BASE_URL` is the server root, such as `http://127.0.0.1:8188`. A reverse-proxy subpath is kept, so `https://example.com/comfy` calls `https://example.com/comfy/api/prompt` and `wss://example.com/comfy/ws`. A trailing `/api` on that URL is treated as the API prefix: `http://127.0.0.1:8188/api` calls `/api/prompt` and `/ws`. If the server is down, the job fails with the URL and the status. An out-of-memory error, a missing node, or a missing model fails the job the same way. It does not sit on "running". Before that queue, Star Dust checks the server. See [Check your ComfyUI before rendering](#check-your-comfyui-before-rendering).

While a ComfyUI job runs, the shot and the job show the phase ComfyUI reports. Queued includes a queue position when `GET /api/queue` returns one. Sampling shows ComfyUI's step counter, such as 12/20. A two-sampler graph shows stage 1 or stage 2. A decode node shows decoding. The line also shows how long the job has been running. That step count is ComfyUI's counter, not an estimate of time left. The queue call and the progress socket send `COMFYUI_AUTH_HEADER` the same way as the other ComfyUI calls. The value is not shown. If the progress socket cannot be opened, the job still runs. The line then shows a queue position when that call works, and otherwise only the elapsed time. It does not invent a step count. Mock, fal, and Replicate show the elapsed time only.

Check server on the Providers page reads `GET /api/object_info` for the selected graph. When `COMFYUI_BASE_URL` is set, that check uses the environment host and does not print the URL. `COMFYUI_AUTH_HEADER` is sent as the `Authorization` value (override the header name with `COMFYUI_AUTH_HEADER_NAME`). The page shows whether the header is present. It never shows the value.

Pick the graph in Providers (the app default), on the project, or on a shot. A shot overrides the project, and the project overrides Providers. The low-memory preset is the same idea: start at about 480p, short clip. Each graph's card says what that preset actually writes. A graph you export yourself sits in that same list. See [Use your own ComfyUI graph](#use-your-own-comfyui-graph). The shipped graphs stay as they are. Adding your own does not change them.

**Stable Video Diffusion** (`workflows/comfyui-svd-i2v.api.json`) does not read the text prompt, and it does not take a second reference image. The job says so. It expects `svd_xt_1_1.safetensors` in `ComfyUI/models/checkpoints`. Core nodes only. Default size in the graph is 1024×576, with the shot duration mapped to about 14–25 frames at 6 fps. The low-memory preset uses 768×448 and 14 frames. There is no published system-RAM number here. It is the lightest of the shipped graphs.

**Wan 2.2 TI2V-5B** (`workflows/comfyui-wan22-ti2v-5b.api.json`) reads the prompt. Star Dust injects the start image, the prompt, a frame count from the shot duration (16 fps, snapped to the Wan 4n+1 length, capped at 81 frames), and the output size (the still fitted inside 832×480). The low-memory preset keeps that 832×480 box and caps the length at 17 frames. It does not take the end image. It is one short clip. Place these files on the ComfyUI server:

```
ComfyUI/models/diffusion_models/wan2.2_ti2v_5B_fp16.safetensors
ComfyUI/models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors
ComfyUI/models/vae/wan2.2_vae.safetensors
```

ComfyUI's own notes say this 5B graph fits about 8 GB VRAM with native offloading. That is a VRAM note, not a system-RAM measurement. The text encoder and the diffusion file are large, and offloading uses system RAM. Star Dust does not install the weights and does not publish a measured RAM figure. The loader uses ComfyUI's default weight dtype so offloading stays ComfyUI's job. This remains the low-VRAM Wan path.

Wan 2.2 clips are 16 fps. Joined to a 24 fps clip, the stitch repeats frames unless Smooth frame rate is on. That option is ffmpeg minterpolate at stitch time. It can warp fast motion or thin edges. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. People who want RIFE or FILM can run ComfyUI's built-in Frame Interpolation template on the clip themselves. Star Dust does not ship that graph or those nodes.

**Wan 2.2 14B first-last frame** (`workflows/comfyui-wan22-14b-flf2v.api.json`) is optional. Pick it on a shot or project when that shot has a start still and an end still and you want the clip steered between them. It is not a character lock. Identity can still drift. One short clip is still the unit. If the shot has no end still, the render does not start, and Star Dust does not fall back to TI2V-5B.

There is no core 5B first-last node. A 5B FLF graph needs a custom node, and this file does not use one. It follows ComfyUI's official 14B FLF template: `WanFirstLastFrameToVideo`, the fp8 high-noise and low-noise I2V weights, the Wan 2.1 VAE, and a two-stage 20-step sample (high noise, then low noise). Core nodes only. The template's optional lightx2v 4-step LoRA is not in this file. A LoRA list on the shot or project can load it. Set Steps and CFG on the project or the shot when that LoRA's model card asks for a shorter sample. See [LoRAs (ComfyUI)](#loras-comfyui). This file does not use FreeVideo or a GGUF custom node. GGUF custom nodes are not shipped. A FreeVideo example is [FreeVideo H3 image-to-video](#freevideo-h3-image-to-video). MiniMax H3 is a separate shipped graph, below.

Star Dust injects the start image, the end image, the prompt, the frame count (16 fps, snapped to 4n+1, capped at 81 frames), and the size (both stills fitted inside 640×640, the official template's small size). The low-memory preset fits both stills inside 480×480 and caps the length at 17 frames. The 14B weights are still loaded on that preset. Place these files on the ComfyUI server:

```
ComfyUI/models/diffusion_models/wan2.2_i2v_high_noise_14B_fp8_scaled.safetensors
ComfyUI/models/diffusion_models/wan2.2_i2v_low_noise_14B_fp8_scaled.safetensors
ComfyUI/models/text_encoders/umt5_xxl_fp8_e4m3fn_scaled.safetensors
ComfyUI/models/vae/wan_2.1_vae.safetensors
```

ComfyUI's official FLF template note, for that fp8 graph at 640×640 on an RTX 4090D 24GB, is about 84% VRAM. That is heavier than the TI2V-5B note of about 8 GB VRAM. It is guidance from the template, not a figure Star Dust measured. System RAM is separate. The template also says a resolution around 720p needs more VRAM. This graph stays in the smaller box.

**LTX-2.3 distilled FP8** (`workflows/comfyui-ltx23-i2v.api.json`) reads the prompt. Star Dust injects the start image, the prompt, the frame count, the size, and the seed. Default size is the still fitted inside 960×544, at 24 fps, length snapped to 8n+1 and capped at 121 frames (about five seconds). The low-memory preset fits the still inside 832×480 (about 480p) and caps the length at 25 frames (about one second). The graph always builds the audio latent LTX-2.3 expects and samples it with the video. Generated audio is on unless the project or the shot turns it off. On, Star Dust adds the core node `LTXVAudioVAEDecode` (inputs `samples` and `audio_vae`, the same decode the current official LTX-2 image-to-video templates use) and connects it to `CreateVideo`'s `audio` input, then `SaveVideo`. Off leaves that latent unused, so the mp4 stays silent, the same file this graph saved before. The low-memory preset still decodes audio when the option is on. It does not take the end image. It is one short clip. This is not lip-sync to a given voice, and the prompt is the only control over the sound.

The graph uses core nodes from a current ComfyUI (the LTX-2 nodes in core, plus `CheckpointLoaderSimple`, `CLIPTextEncode`, `LoadImage`, `KSamplerSelect`, `RandomNoise`, `CFGGuider`, `SamplerCustomAdvanced`, `VAEDecodeTiled`, `LTXVAudioVAEDecode` when generated audio is on, `CreateVideo`, and `SaveVideo`). It does not require ComfyUI-LTXVideo. Place these files on the ComfyUI server:

```
ComfyUI/models/checkpoints/ltx-2.3-22b-distilled-fp8.safetensors
ComfyUI/models/text_encoders/gemma_3_12B_it_fp4_mixed.safetensors
```

The checkpoint is the distilled FP8 file from [Lightricks/LTX-2.3-fp8](https://huggingface.co/Lightricks/LTX-2.3-fp8). The text encoder is the Comfy-Org split file `gemma_3_12B_it_fp4_mixed.safetensors` from [Comfy-Org/ltx-2](https://huggingface.co/Comfy-Org/ltx-2). The same checkpoint also supplies the video VAE and the audio VAE. Star Dust writes those filenames on every run.

Lightricks' ComfyUI-LTXVideo README lists a CUDA GPU with 32 GB+ VRAM for the full setup. This graph loads the distilled FP8 checkpoint instead of the full BF16 file `ltx-2.3-22b-distilled-1.1.safetensors`. That is a smaller official file, not a promise that it runs in 8 GB. Community reports, including r/comfyui threads, describe "runs on 8 GB" setups that still need on the order of 32–64 GB of system RAM when the weights do not fit in VRAM. Treat that as a warning. Star Dust did not measure it. If the job runs out of memory, it fails and names that preset.

A GGUF UNet is optional and is not what this file loads. People who want that path install [ComfyUI-GGUF](https://github.com/city96/ComfyUI-GGUF) and edit the diffusion loader. Star Dust does not install custom nodes or weights.

**LTX-2.5** (`workflows/comfyui-ltx25-i2v.api.json`) is optional. The LTX-2.3 graph above is unchanged. This one reads the prompt. Star Dust injects the start image, the prompt, the frame count, the size, and the seed. Default size is the still fitted inside 960×512, at 24 fps, length snapped to 8n+1 and capped at 121 frames (about five seconds). The low-memory preset fits the still inside 832×448 (about 480p) and caps the length at 25 frames (about one second). The same weights are still loaded on that preset. The sides are multiples of 64 so the two-stage path can use half of each side, which is a multiple of 32, and the x2 latent upscaler lands back on that size. It is one short clip.

Without an end still, the graph is the official two-stage image-to-video path: a first sample at half the fitted size, `LTXVLatentUpsampler` with the x2 latent upscaler, then a second sample. The first stage uses the template's long sigma list. The second stage uses the short list, and its noise seed stays 42, the fixed seed in that template. The shot seed is the first stage. With an end still, Star Dust drops the upscaler and the second stage and follows the official first-last template instead: `LTXVAddGuide` on the start still at frame 0 (strength 0.7, the template's value) and on the end still at frame -1 (strength 1.0). One sample, at the fitted size, with `SamplerEulerAncestral` (`eta` 0, `s_noise` 1) and the long sigma list. `LTXVCropGuides` runs after that sample, before the decode. A shot with no end still still runs. This is not a character lock. Identity can still drift.

The graph builds the audio latent the model expects and concatenates it for the sample. Generated audio uses the same option as LTX-2.3, and it defaults to on. On, the graph separates the audio latent after the sample that produces the picture, decodes it with `LTXVAudioVAEDecode`, and passes that audio to `CreateVideo`. On the two-stage path that is the second-stage separate. On the first-last path it is the single sample's separate. Off saves a silent mp4, the same file this graph saved before. The low-memory preset still decodes audio when the option is on. The stitch keeps that audio when the file has an audio stream, the same way it keeps a MiniMax H3 clip's audio, and a music bed ducks under it. This is not lip-sync to a given voice, and the prompt is the only control over the sound.

Core nodes only. No ComfyUI-LTXVideo and no KJNodes. The prompt enhancer is not in the graph, so the extra Gemma enhancer file is not required. The official templates also resize the still with `ResizeImageMaskNode` before `LTXVPreprocess`. This graph does not. `LTXVImgToVideoInplace` and `LTXVAddGuide` scale the image to the latent size themselves. Place these files on the ComfyUI server:

```
ComfyUI/models/diffusion_models/ltx-2.5-22b-distilled-transformer-comfy-int8-convrot.safetensors
ComfyUI/models/text_encoders/gemma4-12b-with-proj-ltx-2.5-comfy-int8-convrot.safetensors
ComfyUI/models/vae/ltx-2.5-video-vae-bf16.safetensors
ComfyUI/models/vae/ltx-2.5-audio-vae-bf16.safetensors
ComfyUI/models/latent_upscale_models/ltx-2.5-latent-spatial-upscaler-x2-bf16-1.0.safetensors
```

The spatial upscaler is only loaded on the two-stage path. The readiness check still looks for it, because that loader is in the shipped file. Star Dust writes these filenames on every run and does not download them.

The weights are in the gated Hugging Face repo [Lightricks/LTX-2.5](https://huggingface.co/Lightricks/LTX-2.5). The ComfyUI LTX-2.5 page also names [Lightricks/LTX-2.5-22b-IC-LoRA-Pixel-Spatial-Upscaler](https://huggingface.co/Lightricks/LTX-2.5-22b-IC-LoRA-Pixel-Spatial-Upscaler) for the upscaler family. Open the repo, accept the model licence, and wait until the download is allowed. The licence on those weights is not MIT. Star Dust ships only the graph JSON. That JSON stays under this project's MIT licence. Read the model card before you use the weights.

Lightricks' ComfyUI page lists a CUDA GPU with 32 GB+ VRAM for the full setup. The files above are the INT8 ConvRot transformer and text encoder, which that page calls the lower-VRAM set, with the BF16 video and audio VAEs. That is guidance from their docs, not a figure Star Dust measured. It is not a promise that the graph fits in 8 GB. System RAM is separate. If the job runs out of memory, it fails and names the low-memory preset.

**MiniMax H3** (`workflows/comfyui-minimax-h3-i2v.api.json`) reads the prompt. It follows the current official ComfyUI image-to-video template (`templates/video_minimax_h3_i2v.json` in Comfy-Org/workflow_templates) on the path with turbo mode off. Core nodes only: `UNETLoader`, `CLIPLoader` (type `minimax`), two `VAELoader` nodes, `LoadImage`, `MiniMaxH3ImageToVideo`, `KSamplerSelect` (`res_multistep`), `BasicScheduler` (`simple`, 20 steps), `BasicGuider`, `RandomNoise`, `SamplerCustomAdvanced`, `VAEDecode`, `VAEDecodeAudio`, `CreateVideo`, and `SaveVideo`. The template's optional turbo LoRA is not in this file. A LoRA list on the shot or project can load it. Set Steps on the project or the shot when that LoRA's model card asks for a shorter sample. This graph's guider has no CFG input, so a CFG value is reported and not written. See [LoRAs (ComfyUI)](#loras-comfyui). No custom node pack.

`MiniMaxH3ImageToVideo` was added in ComfyUI 0.30.0. This graph loads the int8 video VAE, and that loader support was added in ComfyUI 0.31.0. Use ComfyUI 0.31.0 or later. Star Dust does not install nodes.

Star Dust injects the start image, the prompt, the seed, a frame count from the shot duration, and the output size. The frame count is 24 fps, snapped up to the model's 17k+5 grid, and capped at 124 frames (about five seconds). The node default and the template's official 768p are 1344×768. The still is fitted inside that box and is not enlarged. The low-memory preset fits the still inside 864×480, the template's 0.4 megapixel 16:9 size, and caps the length at 22 frames (just under one second). The same weights are still loaded on that preset. It is one short clip.

The node stretches the first frame to that canvas, so the fitted size keeps the still's aspect. `last_frame` is optional. When the shot has an end still, Star Dust uploads it and connects `last_frame`. The node center-crops that image onto the same canvas. A shot with no end still still runs. This is not a character lock. Identity can still drift.

The graph decodes the audio latent with the audio VAE and connects it to `CreateVideo`, then `SaveVideo` (format `auto`, codec `auto`, the same save the template uses). The stitch does not strip a clip's audio. When ffmpeg sees an audio stream, conform keeps it (AAC, 48 kHz, stereo) and the concat includes it. A start-frame trim trims that audio by the same amount. A clip with no audio gets silence only when some other clip in the cut has sound. An H3 clip's audio survives into the stitch when the saved file has an audio stream. An LTX-2.3 or LTX-2.5 clip does the same when Generated audio was on and the saved file has an audio stream. When that option is off, the LTX file is silent and there is no audio to keep. A missing `LTXVAudioVAEDecode` node also leaves the file silent. The audio VAE weights are still required either way, because the sampler needs the audio latent. SVD, Wan, and a custom graph do not get this option.

Place these files on the ComfyUI server. The names are the ones in the current official I2V template, from [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3). The template lists the sizes next to the links. Star Dust did not measure a download and does not download the weights:

```
ComfyUI/models/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
ComfyUI/models/vae/minimax_h3_video_vae_int8_convrot.safetensors
ComfyUI/models/vae/minimax_h3_audio_vae_fp32.safetensors
```

The template lists those four files at about 19.53 GB, 14.61 GB, 2.62 GB, and 577.2 MB. Together that is about 37 GB. This is a large model for a big or rented GPU. There is no measured VRAM or system-RAM figure here. The current template loads the int8 video VAE, not `minimax_h3_video_vae_fp16.safetensors`.

The MiniMax H3 weights use the [MiniMax H3 Community License Agreement](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE), not MIT. That agreement has conditions you must read before commercial use. The grant is limited to the Applicable Territory. The European Union, the United Kingdom, the Republic of Korea, and the United States are excluded unless MiniMax grants a separate license. Commercial products and services that generate more than 20 million US dollars in yearly revenue need prior written authorization from MiniMax. The agreement's additional note says the Qwen3-VL-32B encoder is Apache 2.0. Star Dust ships only the graph JSON. That JSON stays under this project's MIT license.

A 4-step draft for these same FL2VA weights is [pi-H3 1.5 4-step image-to-video](#pi-h3-15-4-step-image-to-video). It needs the ComfyUI-piFlow custom nodes. Use it to iterate on a shot, then render that shot on this graph. A 6-step distilled first-and-last graph on the same weights, using only core nodes, is [Pika H3 Flex first-last image-to-video](#pika-h3-flex-first-last-image-to-video). A low-resolution pass that Steppe then upscales is [MiniMax H3 Steppe image-to-video](#minimax-h3-steppe-image-to-video). A 2+1 Ref2VA adapter that decodes without the 5B video VAE is [DWD UltraFrame image-to-video](#dwd-ultraframe-image-to-video). It needs the ComfyUI-DWD-UltraFrame custom nodes.

A pinned character sheet is sent only when the call has a reference-image input. Mock, the shipped ComfyUI workflows, and the default fal and Replicate calls do not. The face will not match the sheet.

## Shot list

1. **Shot list** — start image, optional end image, prompt, duration, preset. A project can also hold shared style / character text. It is empty unless you set it.
2. **Preview cut** — every shot renders with Mock and stitches, so you can watch the whole edit for $0. The label is camera motion on stills, not AI motion. Preview clips do not overwrite or count as a shot's take.
3. **Render all** — shots run in order on the provider you picked. A finished clip is reused when its content key matches: the source image, the effective prompt (including shared style text), the seed, the backend and model or workflow, the render settings, the start-frame trim when that trim applies, and the key of the upstream clip when the shot chains. Reuse does not spend again. It does not promise the same pixels from another backend, and it does not lock a character. A shot already queued or running is skipped. A chained shot is not skipped when an earlier take in that unbroken chain changed, or when an earlier shot in the chain is rendering again. Shots before that change, and shots that are not chained, stay reused. **Re-render** forces a new take with the same seed. **Approve take** keeps that take in the stitch and out of Render all, Retake, and out-of-date updates. **Retake** changes only that shot's seed and renders that shot plus the chained shots after it, stopping at the next approved take. **Try seeds** renders 2, 3, or 4 seeds of one shot after showing the estimate; a paid run above your typed rate is blocked. Every candidate stays a take. Pick which take the stitch uses.
4. **Export stitch** — the chosen take of each completed shot becomes one mp4. ffmpeg does that. It is not another model. The join is a hard cut, or a short crossfade (0.25–1s, or 0–24 frames, default 4, never longer than 1s) for the whole project or for one join. A crossfade overlaps, so the joined length is shorter than the clips added together, and the shot list shows that. Even out colour between shots is off unless you turn it on. It matches later shots to the first included shot, overall colour and brightness only, and the stitch card and the manifest say so. It does not fix a character or an outfit. A disabled shot, or a shot with no rendered clip, is named in a warning and left out. It is not dropped quietly. A clip that is all black, or nearly all black, or that has a long flat-black run, or that does not move, is named and left out the same way. Include that clip anyway, or render the shot again. A chained hard cut can trim 0–4 start frames of the next clip (default 1). Mixed-provider clips are conformed to one frame rate and size before that join (majority frame rate, higher rate on a tie, letterbox or pillarbox, frame rate by duplicating or dropping frames). Smooth frame rate is off unless you turn it on, on the project or with `--smooth-fps`. On, a clip below that rate is raised with ffmpeg motion interpolation (minterpolate) instead of repeated frames. The clip stays the same length. It runs on CPU, with no GPU and no API key, including on Mock. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. Preview seam uses the same step. Export for edit keeps the original takes. The stitch card and the manifest say whether it was applied. A clip with no audio gets silence when another clip has sound. An optional music file stays in local storage and is never sent to a provider. It loops when it is shorter than the cut and fades out to fit. It ducks under clip audio when a clip has sound, and otherwise plays at the level you set. With a music bed, loudness on masters the file to −14 LUFS. Without one, loudness on stays EBU R128 (−23 LUFS) when a clip has audio. An optional SRT is imported, not transcribed: Star Dust shows the cue count, then burns the cues in with DejaVu Sans or writes a sidecar `.srt`. The stitch card and the preview cut say what will be added, such as `music bed, ducked; 14 captions burned in`. Preview clips have no audio, so that card says the bed plays at its level. The same step writes a contact sheet. See [Reviewing a cut](#reviewing-a-cut).
5. **Export for edit** — one action downloads a zip for an editor. Each shot contributes the approved take when one is set, otherwise the current take. The file name is the shot code and the take's version, such as `SH010_v03.mp4`. A later version never reuses an earlier name, so copying a new export into the same folder does not overwrite `SH010_v01.mp4`. The zip also has a CMX3600 EDL (`cut.edl`) that rebuilds the shot-list order, and `contact-sheet.png`. Hard cuts and crossfade lengths match the stitch, including a start-frame trim on a chained hard cut. Timecode is the conformed frame rate, non-drop. When the project has an SRT, the zip includes `captions.srt` with cue times snapped to that same rate. Each take has a JSON manifest with the prompt, the shared style text, the provider, the ComfyUI workflow name when that provider was ComfyUI, the seed, frames, fps, and size, the chain source, a hash of the source still, whether LTX generated audio was on for that take, and whether the file has an audio stream. The stitch manifest records those two audio facts on each shot as well. API keys, auth headers, and environment values are not written into the zip. The EDL carries cuts, dissolves, and in/out only. It is not a Premiere or Resolve project. The mp4 is a review codec, not a mastering codec. When a clip was flagged as all black, as a long flat-black run, or as not moving, the manifest says so. The file is still in the zip. Smooth frame rate is not applied to these files. The manifest and the EDL say whether the stitch would raise a lower frame rate with ffmpeg motion interpolation (minterpolate). That can warp fast motion or thin edges. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. This does not lock a character, lip-sync, or build a long film, and it does not transcribe speech. Mock ffmpeg produces the full zip with no API key.

## Shot list file

Export shot list, on the project page and at `GET /api/projects/<id>/export/shotlist`, downloads a zip of `shotlist.json` and the stills it names. The schema is `stardust.shotlist/1`. The file carries the shared style text, the join for the project and for each boundary (hard cut or crossfade), Even out colour between shots (off when an older file omits it), Smooth frame rate (off when an older file omits it), last-frame chaining and the frame step-back, each shot's duration, seed, and pin, the provider, the ComfyUI workflow by name, including the low-memory preset, and Generated audio (`true`, `false`, or `null` to inherit; omitted in an older file means unset, and unset means on for LTX-2.3 and LTX-2.5). API keys, auth headers, environment values, billing rates, and payment or license data are not in the zip. The fields are in [docs/shotlist-schema.md](docs/shotlist-schema.md). `examples/harbor-dusk.shotlist.zip` is the Harbor dusk sample. The same list is also a JSON file and a stills folder under `examples/harbor-dusk/`.

Import shot list on the studio page, or `POST /api/shotlist/import`, reads that zip, or a bare JSON file whose image paths point at stills in the zip or beside the file. The whole file is checked first. Every problem is listed, and nothing is created until the file is valid. Sexual content involving a minor is refused before a project is stored or a job is queued. Import always creates a new project. It does not overwrite one you already have.

```bash
npm run render:shotlist -- examples/harbor-dusk.shotlist.zip
```

That imports the file into a temporary project, renders with Mock, stitches, and prints the mp4 path. No API key and no server. It prints a Preflight list first. `--first` renders and stitches only the first enabled shot, so you can check the look before the rest of the list. `--even-colour` turns on Even out colour between shots for that run. The reference is the first included shot. The printed line says what the stitch did, and that it does not fix a character or an outfit. `--smooth-fps` turns on Smooth frame rate for that run. A clip below the stitch rate is raised with ffmpeg minterpolate. The clip stays the same length. The printed line says what the stitch did. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. If the file names fal, Replicate, or ComfyUI, the command still uses Mock unless you pass `--provider` and the matching environment value is set (`FAL_KEY`, `REPLICATE_API_TOKEN`, or `COMFYUI_BASE_URL`), and it says so. Mock is camera motion on the still, not AI motion. The file does not lock a character, lip-sync, or build a long film.

## Add shots from stills

Add shots from stills, on the project page, takes several images at once. Choose them, or drop them on the box. Star Dust adds one shot per image, after the shots already in the list, in file-name order (`shot2.png` before `shot10.png`). Each new shot uses that still as the start image.

A prompt, a backend, and a duration on that form apply to every new shot. Leave the prompt empty and the shot uses the still's file name. Leave the duration empty and the shot is 4 seconds, Slow Zoom In, the same default as a new shot. Leave the backend on the project default and the provider in Settings stays as it is. Choosing Mock, fal, Replicate, or ComfyUI sets the studio provider, the same way the Providers page does. Nothing is rendered, and no credits are spent. Render all still runs the checks it already runs.

A file that is not a PNG, JPEG, WebP, or GIF, an empty file, or a file larger than 12 MB, is named on the page. It is not dropped quietly. The limit is 40 stills in one request. More than that is refused, and nothing from that request is stored.

`POST /api/projects/<id>/shots/batch` is the same action. Send multipart form data. Repeat the `images` field, once per still. Optional fields are `prompt`, `durationSec`, `presetId`, `comfyuiWorkflow`, `comfyLowMemory`, `generatedAudio`, `loras`, `steps`, `cfg`, `sparseAttention`, `stepCache`, and `negativePrompt`. They follow the same rules as `POST /api/projects/<id>/shots`. Leave `durationSec` out and the shot uses the preset length. A number outside 1–10 is clamped to that range, the same as adding one shot. An empty prompt stores the file name. The response lists `added`, `shots`, and `rejected`. `rejected` names the file and the reason. A missing project is a 404. Sexual content involving a minor is refused before a shot is stored.

The MCP tool `add_shots` takes `images`, a list of `{ imagePath }` or `{ imageUrl }`, the same two ways `add_shot` takes one still. The optional prompt, duration, preset, provider, and ComfyUI fields match `add_shot`. The limit is 40. A file the server rejects is named in the result. The tool does not start a render.

## Preflight

Before Render all, and before `npm run render:shotlist` starts a job, Star Dust lists Preflight notes. Each note is a plain-language hint, a short reason, and a suggested fix. The same list is on the project page, above Render all and on the shot it belongs to.

The checks are deterministic:

- The still's pixel size against the working frame. Mock writes 1280×720 and crops to fill it. The shipped SVD graph uses 1024×576 (768×448 on the low-memory preset). Wan, LTX-2.3, LTX-2.5, and MiniMax H3 fit the still inside a box and do not enlarge a small still. When the project output size is set, a different aspect is called out because the stitch pads instead of stretching. fal and Replicate have no frame size in Star Dust, so that check uses the project output only.
- Width or height not divisible by 16. This note appears only when Settings is on ComfyUI and the shot's graph is Wan 2.2 TI2V-5B or Wan 2.2 14B first-last frame. The shipped Wan graph still snaps the size it writes to a multiple of 32, and the note says so. Mock, fal, Replicate, SVD, LTX-2.3, LTX-2.5, and MiniMax H3 do not get this note. MiniMax H3 still snaps the size it writes to a multiple of 32. LTX-2.5 snaps the fitted size to a multiple of 64.
- Prompt wording: an orbit or a fly-through, fast action or a fight, hands in close-up, moving text or a logo, and more than one action (a "then", a semicolon, or a second sentence).
- Across a chained boundary, where shot N+1 starts from shot N's last frame: a different camera phrase, or a different shot-size phrase such as wide shot and close-up. The motion preset counts when the prompt does not name a camera move.

Preflight does not block a render. Sexual content involving a minor is still refused before a job is queued, and that refusal is separate. A note is not a promise that the clip will fail. A clear list is not a promise that the clip will hold together. Star Dust does not lock a character, lip-sync, or turn the shot list into a long film.

Harbor dusk's still is 960×540. Mock writes 1280×720, and the aspect matches, so each Harbor shot gets one note: the still is smaller than the working size and will be scaled up. The shots are not chained, and the prompts do not trip the keyword checks. That is the only Harbor note. No API key.

## Check your ComfyUI before rendering

A missing node or a model filename that is not on the server used to show up only after a batch was queued: a red missing-node error, or a job sitting at 0%. Star Dust now asks the ComfyUI server for `GET /api/object_info` before it queues a shot.

The check is the shipped graph you selected. Every `class_type` in that graph has to exist on the server. Every checkpoint, UNet, CLIP, and VAE filename Star Dust will write in has to be in that loader's list, under the exact name. The project page shows this next to Preflight, and Check server on the Providers page checks the graph selected there. Preflight notes still do not block a render. This check does, when a node or a file is missing.

A missing node says to update ComfyUI. A node that ComfyUI removed or renamed, such as an older Wan Block Swap node, is that case. A missing file names the filename and the folder: `models/checkpoints`, `models/diffusion_models`, `models/text_encoders`, or `models/vae`. A copy inside a subfolder is listed with that prefix, and it does not match the name Star Dust sends. Star Dust does not download weights and does not install nodes.

If the server does not answer, the check stops and says so. It does not wait forever, and the shot is not queued. The check does not measure memory. It does not promise quality, a character lock, or lip-sync.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow wan22-14b-flf2v
npm run comfy:check -- --url http://127.0.0.1:8188 --lora lightx2v_4step.safetensors
npm run comfy:check -- --url http://127.0.0.1:8188 --sparse spark
npm run comfy:check -- --url http://127.0.0.1:8188 --step-cache forecast
```

The command prints a pass/fail table and exits non-zero when a checked graph would not run, or when the server does not answer. With no `--workflow`, it checks SVD, Wan 2.2 TI2V-5B, Wan 2.2 14B first-last frame, LTX-2.3, LTX-2.5, and MiniMax H3. A custom graph is `npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:<slug>`. `--lora` names a file that must appear in `LoraLoaderModelOnly` `lora_name`. Repeat it up to four times. With no `--lora`, the command does not look for LoRA files. `--sparse spark` checks that `BlockSparseAttention` is listed and that `spark-attn` is an allowed method. Without that flag the command does not look for the node. `--step-cache forecast` checks that `ForecastCache` is listed. `--step-cache off` is the default and does not look for the node. No API key. `COMFYUI_AUTH_HEADER` is sent when it is set, and the value is not printed. Mock is unchanged.

The same check warns when a Wan graph's VAE filename does not match the model. Wan 2.2 5B is paired with `wan2.2_vae`. Wan 2.2 14B uses `wan_2.1_vae`. The shipped graphs already match. A mismatch is a note on the project page and in the table. It does not block the queue. It does not promise the picture.

ComfyUI rejects an API prompt that leaves out a required input. A default on the node does not fill that gap. An optional input the graph leaves out is allowed. The check uses the same `/object_info` response. It names the node, the input, and the allowed values. Before the shot is queued, Star Dust sends the server's default, or `auto` when a combo list includes it, or else the first allowed value. It does not replace a value the graph already has, including `fps`. A combo value outside that list is reported, and the shot is not queued. An omitted input with nothing safe to send is not queued either. `npm run comfy:check` prints the finding. A value Star Dust can send does not change the exit code.

On LTX-2.3 and LTX-2.5, a missing `LTXVAudioVAEDecode` node is a note, not a failure. The table says generated audio will be off, and the render saves the silent mp4. A missing audio VAE file still fails the check. That file builds the audio latent before the sample, even when Generated audio is off, so the render does not start. Turning the option off does not skip the file.

## LoRAs (ComfyUI)

Put LoRA files in `ComfyUI/models/loras/` on the ComfyUI server. A file in a subfolder is listed with that prefix, such as `style/film.safetensors`. The name you type is that listed name.

A project holds a list of up to four `{ name, strength }` entries. Strength is a number from -2 to 2. The default is 1. A shot can set its own list. That list replaces the project list. It does not add to it. An empty shot list means that shot loads no LoRA. Leave the shot list unset to use the project list.

On a shipped graph, Star Dust inserts core `LoraLoaderModelOnly` nodes between each `UNETLoader` or `CheckpointLoaderSimple` MODEL output and the nodes that read it. Wan 2.2 14B first-last frame has a high-noise model and a low-noise model. The same list is applied to both. An empty list leaves the graph as it is. The SVD graph uses `ImageOnlyCheckpointLoader`, so a LoRA list is not applied there. A `custom:<slug>` graph is changed only when the mapping names a model output. Star Dust inserts the same `LoraLoaderModelOnly` nodes after each named output, and the same list is applied to each one. When the mapping does not name a model, the graph is not changed. If the shot or the project has a LoRA list, the job note says the LoRAs were not applied.

Before the shot is queued, each name is checked against `LoraLoaderModelOnly` `lora_name` in `GET /api/object_info`. A missing file is named, and the render does not start. A custom graph uses that same check when its mapping names a model output. `npm run comfy:check -- --lora` does the same file check. For `custom:<slug>`, the command also checks each named model output against `/object_info`. A node that is not in the graph is an error when the mapping is loaded. A node whose output is not MODEL is an error from the check, and the render does not start.

A speed LoRA, such as lightx2v or the MiniMax H3 Turbo LoRA, is typically used with fewer steps and CFG 1, per its model card. Set Steps and CFG on the project, or on a shot. A shot number replaces the project number. Leave a field empty to keep the graph default. Steps are a whole number from 1 to 100. CFG is a number from 0 to 30. An empty shot field uses the project value.

On a shipped graph, Star Dust writes those values onto the inputs the graph already has. SVD and Wan 2.2 TI2V-5B use `KSampler` `steps` and `cfg`. Wan 2.2 14B first-last frame uses two `KSamplerAdvanced` nodes. The step count is the full schedule. The high/low split stays the same fraction of that count, rounded, and each stage keeps at least one step. CFG is written on both. A request of one step becomes two, one in each stage, and the job note says so. LTX-2.3 writes steps on `LTXVScheduler` and CFG on `CFGGuider`. LTX-2.5 samples from a fixed sigma list (`ManualSigmas`), so a step count is not written and the job note says so. CFG is written to `video_cfg` and `audio_cfg` on `LTXVDualCFGGuider`. MiniMax H3 writes steps on `BasicScheduler`. Its guider is `BasicGuider`, which has no CFG input, so a CFG value is not written and the job note says so.

A `custom:<slug>` graph writes steps or CFG only when the mapping names that input. Otherwise the job note says the value was not applied.

Mock stores the numbers and does not use them. The clip is still camera motion on the still. fal and Replicate store the numbers and do not send them. Those requests have no `num_inference_steps` field and no guidance field.

This page does not state a speed or memory figure for any LoRA. Star Dust did not measure one.

LoRA weights have their own licences. Star Dust does not ship any LoRA file.

## Sparse attention (Spark)

A project can set Sparse attention to off or spark. Off is the default. A shot can set its own value. That value replaces the project value. Off leaves every graph as it is.

Spark inserts ComfyUI's core Model Sparse Attention node (`BlockSparseAttention`) with method `spark-attn` after the diffusion model, and after any LoRA chain on that model. The node's own defaults stay: keep 20 percent, start 0, end 1, empty dense blocks, `min_tokens` 12288, `extra_tokens` 256, sink conditioning `exact_kv_and_rows`, verbose off. Star Dust does not change those. Sink conditioning is a MiniMax-H3 option on the node. `exact_kv_and_rows` is the node's default, and it is what this setting sends.

This needs ComfyUI v0.48.0 or newer, and the comfy-kitchen kernels that version ships. When the setting is on, the readiness check and `npm run comfy:check -- --sparse spark` look for `BlockSparseAttention` and for `spark-attn` in its method list. If either is missing, the check says so and a render that would insert the node does not start.

It applies to Wan 2.2 TI2V-5B, Wan 2.2 14B first-last frame (both the high-noise and the low-noise model), LTX-2.3, LTX-2.5 (one node, because both sample stages read the same model), and MiniMax H3. It does not apply to SVD. That graph is a UNet with attention head size 64, and the spark kernel runs on head size 128. The job note says it was skipped, and the graph is left as it is.

A `custom:<slug>` graph is changed only when the mapping names a model output, the same place a LoRA list is inserted. If the graph already contains a `BlockSparseAttention` node, Star Dust does not add another one. A VSA-trained graph, such as the FastPAN2 example, stays on its own method. The job note says the node was already there.

Spark trades a little quality for speed. Star Dust did not measure a speedup. This page does not state one.

Mock stores the setting and does not use it. The clip is still camera motion on the still. fal and Replicate store it and do not send it. Those requests have no sparse-attention field.

## Step cache (ForecastCache)

A project can set Step cache to off or forecast. Off is the default. A shot can set its own value. That value replaces the project value. Off leaves every graph as it is.

Forecast inserts ComfyUI's core Forecast Cache node (`ForecastCache`) after the diffusion model, after any LoRA chain on that model, and after any `BlockSparseAttention` node. The node's own defaults stay: `reuse_threshold` 0.2, `start_percent` 0.15, `end_percent` 0.9, `max_skip` 2. Star Dust does not change those.

This needs ComfyUI v0.50.0 or newer. When the setting is on, the readiness check and `npm run comfy:check -- --step-cache forecast` look for `ForecastCache`. If it is missing, the check says so and a render that would insert the node does not start.

It applies to SVD, Wan 2.2 TI2V-5B, Wan 2.2 14B first-last frame (both the high-noise and the low-noise model), LTX-2.3, LTX-2.5 (one node, because both sample stages read the same model), and MiniMax H3. ForecastCache wraps any `MODEL` through `DIFFUSION_MODEL`, so SVD is included.

A `custom:<slug>` graph is changed only when the mapping names a model output, the same place a LoRA list is inserted. If the graph already contains a `ForecastCache`, `EasyCache`, or `LazyCache` node, Star Dust does not add another one. The job note says the node was already there.

ForecastCache needs 3 computed steps before it forecasts. Ultra-short 3–4 step distilled graphs will see little or no skipping. Star Dust did not measure a speedup. This page does not state one.

Mock stores the setting and does not use it. The clip is still camera motion on the still. fal and Replicate store it and do not send it. Those requests have no step-cache field.

## Negative prompt (ComfyUI)

A project can set a negative prompt. Leave it empty to keep the graph's built-in negative prompt. A shot can set its own text. That text replaces the project text. An empty shot field uses the project value. Blank and whitespace-only text are treated as empty, not as a request to clear the graph.

On a shipped graph, Star Dust writes that text onto the negative `CLIPTextEncode`. Wan 2.2 TI2V-5B uses node `6`. Wan 2.2 14B first-last frame uses node `8`. LTX-2.3 uses node `5`. LTX-2.5 uses node `6`. The shipped LTX-2.5 graph starts with `pc game, console game, video game, cartoon, childish, ugly`. A set override replaces that sentence. SVD and MiniMax H3 have no negative prompt text input. The graph is left as it is, and the job note says so.

A `custom:<slug>` graph writes the override only when the mapping names `negativePrompt`. Otherwise the job note says the value was not applied, and the words already in the export stay.

Mock stores the text and does not use it. The clip is still camera motion on the still. fal and Replicate store it and do not send it. Those requests have no negative-prompt field.

## Use your own ComfyUI graph

The shipped graphs stay as they are. A custom graph gets LoRA nodes only when the mapping names a model output. To run a different one, export it from ComfyUI with Export (API) and add a mapping file. Star Dust does not install custom nodes and does not download weights. If the graph needs a custom node pack, you install that pack in ComfyUI yourself. The licence for the weights is yours.

Put two files in `data/workflows`:

- `<slug>.api.json` — the API export. This is not the other ComfyUI save, the one with a `nodes` array.
- `<slug>.map.json` — which node id and input receive the still, the prompt, and the rest.

The slug is a lowercase name such as `wan22-ti2v-5b` or `hunyuan-video-1.5-720p-i2v`. It starts with a letter, then letters, digits, hyphens, or a dot between those. It does not end with a hyphen or a dot, and it does not contain `..`. The id is `custom:wan22-ti2v-5b`. That cannot collide with `svd`, `wan`, `wan-flf`, `ltx`, `ltx25`, or `minimax-h3`.

`examples/workflows/wan22-ti2v-5b.api.json` and `examples/workflows/wan22-ti2v-5b.map.json` are the shipped Wan 2.2 TI2V-5B graph copied as a custom graph. Copy both files into `data/workflows/` and pick `custom:wan22-ti2v-5b`. The copy is only an example. It still needs the same Wan files on the ComfyUI server. Star Dust does not fetch them.

```json
{
  "name": "Wan 2.2 TI2V-5B (example)",
  "startImage": { "node": "7", "input": "image" },
  "prompt": { "node": "5", "input": "text" },
  "negativePrompt": { "node": "6", "input": "text" },
  "seed": { "node": "9", "input": "seed" },
  "steps": { "node": "9", "input": "steps" },
  "cfg": { "node": "9", "input": "cfg" },
  "model": [{ "node": "1" }],
  "frames": { "node": "8", "input": "length", "fps": 16, "rule": "4n+1", "min": 5, "max": 81 },
  "size": {
    "width": { "node": "8", "input": "width" },
    "height": { "node": "8", "input": "height" },
    "maxWidth": 832,
    "maxHeight": 480,
    "snap": 32
  },
  "output": { "node": "11" },
  "lowMemory": { "maxFrames": 17 }
}
```

`name`, `startImage`, and `output` are required. Leave a field out when the graph does not use it.

- `prompt` — the shot prompt is written there. Leave it out and the graph does not read the prompt.
- `negativePrompt` — optional. `{ "node", "input" }`. Star Dust writes the negative-prompt override there when the project or the shot sets one. Leave it out and a set override is not written. The job note says so. When no override is set, the words already in the export stay. They are not cleared.
- `seed` — the shot seed is written there.
- `steps` — optional. `{ "node", "input" }`. Star Dust writes the step override there when the project or the shot sets one. Leave it out and a set step count is not written. The job note says so.
- `cfg` — optional. The same shape. Star Dust writes the CFG override there when one is set. Leave it out and a set CFG is not written. The job note says so.
- `model` — optional. A list of `{ "node": "<id>" }`. `output` is the MODEL slot. Leave it out to use 0. When the shot or the project has a LoRA list, Star Dust inserts core `LoraLoaderModelOnly` nodes after each named output and rewires every node that reads it. The same list is applied to each named node, including a high-noise and low-noise pair. When Sparse attention is spark, Star Dust inserts `BlockSparseAttention` method `spark-attn` after that same output, and after the LoRA chain. A graph that already has a `BlockSparseAttention` node is not changed. When Step cache is forecast, Star Dust inserts `ForecastCache` after that same output, after the LoRA chain, and after any `BlockSparseAttention` node. A graph that already has a `ForecastCache`, `EasyCache`, or `LazyCache` node is not changed. The node has to be in the API graph. An unknown node is an error when the mapping is loaded, and the errors are listed together. A node whose `/object_info` output is not MODEL is an error from `comfy:check` and before a render is queued. Omit `model` and the graph is not changed. If a LoRA list is set, the job note says the LoRAs were not applied. If Sparse attention is spark and `model` is omitted, the job note says Spark was not applied. If Step cache is forecast and `model` is omitted, the job note says ForecastCache was not applied.
- `frames` — shot seconds times `fps`, then snapped. `rule` is `4n+1`, `8n+1`, or another `An+B` where B is smaller than A. `max` caps the length. `fps` is that conversion. Leave `playback` out and other fps widgets stay as exported. `playback` is `{ "node", "input", "scale" }`, with optional `lengthScale` and `lengthOffset`. Star Dust writes `fps` times `scale` on that input. Set `lengthScale` and `lengthOffset` together when the played frame count is `lengthScale` times the sampled length, plus `lengthOffset`. A scale of 2, length scale 2, and offset -5 is an H3 temporal upscale: twice the sampled length, minus 5 frames, at twice the fps.
- `size` — the still is fitted inside the box. Sides snap to `snap` (32 if you omit it). A still that is already smaller is not enlarged.
- `endImage` — if you name it, the shot must have an end still. If it does not, the job does not start, and Star Dust does not switch to another graph. Set `"optional": true` when the node can run without a last frame. A shot with an end still writes the filename, and the wire stays. A shot without one leaves that LoadImage out of the prompt and drops the wire that reads it, and the shot still runs. The optional end image has to name its own LoadImage, not the start image and not the node that saves the video. Leave `endImage` out when the graph should ignore an end still.
- `output` — the node whose file is downloaded. A file from another node is not used.
- `lowMemory` — caps used only when the low-memory preset is on. If you do not set `maxFrames`, or a smaller `maxWidth` and `maxHeight`, the preset does nothing for this graph. It does not change frames or size, and it does not unload weights.

### Vimoo-1.0-Lite TI2V Distilled

`examples/workflows/vimoo-v1-ti2v-lite-distilled.api.json` and `examples/workflows/vimoo-v1-ti2v-lite-distilled.map.json` are an API copy of the ComfyUI-Vimoo template `example_workflows/vimoo_v1_ti2v_lite_distilled.json`. The generation subgraph is expanded the way Export (API) expands it. Copy both files into `data/workflows/` and pick `custom:vimoo-v1-ti2v-lite-distilled`.

This is Vimoo-1.0-Lite TI2V Distilled. The [Vimoo-1.0-Lite-ComfyUI](https://huggingface.co/Vimoo-AI/Vimoo-1.0-Lite-ComfyUI) model card describes one model of about 9.5B for text-to-video and image-to-video, plus a distilled LoRA adapter for that checkpoint. ComfyUI-Vimoo's workflow guide lists this template at 12 steps. The plain Lite template is `vimoo_v1_ti2v_lite.json`, at 50 steps. `vimoo_v1_i2v.json` is the Vimoo-1.0 I2V template, which uses its own checkpoint. The nodes are [ComfyUI-Vimoo](https://github.com/Vimoo-AI/ComfyUI-Vimoo). Star Dust does not install custom nodes and does not download weights.

That pack's README requires ComfyUI 0.34.0 or later and PyTorch 2.9.0 with CUDA 13.0. From the ComfyUI root:

```bash
git clone https://github.com/Vimoo-AI/ComfyUI-Vimoo custom_nodes/ComfyUI-Vimoo
python3 -m pip install -r custom_nodes/ComfyUI-Vimoo/requirements.txt
```

Restart ComfyUI after that. Install the PyTorch build the pack's README names, in the same environment that launches ComfyUI.

Download the files this graph names into `models/`:

```bash
hf download Vimoo-AI/Vimoo-1.0-Lite-ComfyUI \
  diffusion_models/vimoo_v1_lite_bf16.safetensors \
  diffusion_models/vimoo_v1_lite_bf16.safetensors.vimoo.json \
  text_encoders/vimoo_v1_qwen2_5_vl_7b_bf16.safetensors \
  clip_vision/vimoo_v1_siglip_so400m_fp16.safetensors \
  vae/vimoo_v1_wan22_ti2v_vae_fp32.safetensors \
  loras/vimoo_v1_ti2v_distilled_lora_fp32.safetensors \
  loras/vimoo_v1_ti2v_distilled_lora_fp32.safetensors.json \
  --local-dir models
```

`text_encoders/vimoo_v1_glyph_byt5_fp32.safetensors` is produced by `tools/convert_byt5.py` in ComfyUI-Vimoo, from Glyph-SDXL-v2 and the byt5-small tokenizer. The commands are in that repo's README, under Download weights. Keep each `.vimoo.json` and adapter `.json` beside its weights. The nodes read them.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:vimoo-v1-ti2v-lite-distilled
```

The check names a Vimoo node class that `/object_info` does not list, and a weight filename in the graph that the loader's list does not include. That includes the distilled adapter on `VimooDistilledLoRALoader`. The check does not install the nodes and does not download the files.

The mapping writes the start image on `VimooDistilledTI2VInput`. `task` in the export is `i2v`. It writes the prompt on `VimooTextEncode`. Shot seconds become a frame count on `VimooTI2VConditioning` `length`, at 24 fps, snapped to `4n+1`, at least 5 frames, capped at 121. It writes the size on `VimooResolution` `width` and `height`. The still is fitted inside 1280×720, and the sides snap to 16. The template saves `resolution` as `auto`. This copy sets `manual`, so those width and height values are the size the node uses. `fps` on `VimooLiteDistilledSampler` and on `VimooSaveVideo` stays 24, the frame rate saved in the template. The mapping's `fps` only turns shot seconds into a frame count.

`VimooLiteDistilledSampler` has no seed input. The node samples with fixed seed 1234. Steps stay 12 and CFG stays 1 on `VimooTI2VSchedule`. That node rejects other values for this adapter, so the mapping leaves steps and CFG unnamed. A step count or CFG set on the project or the shot is left off the graph, and the job note says so. The adapter filename is already in the export, on `VimooDistilledLoRALoader`. The mapping names `VimooModelLoader` node `1`. A LoRA list is inserted after that MODEL output. The adapter in the export stays. Star Dust ships no LoRA file.

ComfyUI-Vimoo states that its plugin code, the Vimoo model weights, and the official adapters are Apache License 2.0. The Vimoo-1.0-Lite-ComfyUI model card states that the Vimoo weights and official adapters in that repository are Apache License 2.0. Both say third-party components remain under their own licences.

### PAN 2 int8 image-to-video

`examples/workflows/pan2-i2v-int8.api.json` and `examples/workflows/pan2-i2v-int8.map.json` are a core-node image-to-video graph for PAN 2. ComfyUI has no official workflow template for it. [PR #17755](https://github.com/Comfy-Org/ComfyUI/pull/17755) adds the model and does not add a workflow file. Copy both files into `data/workflows/` and pick `custom:pan2-i2v-int8`.

This is MBZUAI's PAN 2, the 29B world model, as image-to-video on the int8 checkpoint. The nodes are ComfyUI core: `UNETLoader`, `CLIPLoader` with type `pan2`, `VAELoader`, `CLIPTextEncode`, `LoadImage`, `Wan22ImageToVideoLatent`, `KSampler`, `VAEDecode`, `CreateVideo`, and `SaveVideo`. Star Dust does not install custom nodes and does not download weights.

ComfyUI v0.46.0 or later. The v0.46.0 release notes list that pull request. v0.45.0 does not include it.

The weights are the [Comfy-Org/PAN2](https://huggingface.co/Comfy-Org/PAN2) repack of [IFM/PAN2](https://huggingface.co/IFM/PAN2). Put them in `models/`:

```bash
hf download Comfy-Org/PAN2 \
  diffusion_models/pan2_int8_convrot.safetensors \
  text_encoders/qwen3.5_9b_int8_convrot.safetensors \
  vae/wan2.2_vae.safetensors \
  --local-dir models
```

Those three files are 26,680,974,884 bytes (26.7 GB), 9,748,121,532 bytes (9.7 GB), and 1,409,400,960 bytes (1.4 GB). The same repo also has `pan2_bf16.safetensors` at 67,369,650,976 bytes (67.4 GB) and `qwen3.5_9b_bf16.safetensors` at 19,306,312,328 bytes (19.3 GB). This graph loads the int8 pair and the Wan 2.2 VAE. PR #17755 reports 15.2 seconds per step on an RTX 5090 for 241 frames with int8 weights and int8 attention, and an activation peak of 3.8 GB for the chunked video feed-forward at that length. Star Dust did not measure VRAM. The int8 set is already about 38 GB of weights before activations. This is not a graph for a low-memory machine. The mapping sets no low-memory cap, so the low-memory preset does not change the frame count or the size, and it does not unload the weights.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:pan2-i2v-int8
```

The check names a core node class that `/object_info` does not list, including `Wan22ImageToVideoLatent` and a `CLIPLoader` whose type list includes `pan2`, and a weight filename the loader's list does not include. The check does not install nodes and does not download the files.

`Wan22ImageToVideoLatent`, in that pull request, takes `width` and `height` from 32 to 16384 in steps of 32, and `length` from 1 to 16384 in steps of 4. The latent is `height // 16` by `width // 16`, and `((length - 1) // 4) + 1` frames in time. The [IFM/PAN2](https://huggingface.co/IFM/PAN2) model card states 704×1248 at 24 fps, a 44×78 latent, up to 481 frames (20 seconds). 704 and 1248 are multiples of 32, and 481 is `4n+1`. This copy uses that size. The mapping fits the still inside 1248×704 and snaps the sides to 32. Shot seconds become a frame count on `length` at 24 fps, snapped to `4n+1`, at least 5 frames, capped at 481. Length 1 is legal on the node, and that one latent frame is the encoded start image, so this example starts at 5. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count.

The mapping writes the start image on `LoadImage`. It writes the prompt on the positive `CLIPTextEncode`. It writes the seed, and a step or CFG override, on `KSampler`. It names `UNETLoader` node `1`. A LoRA list is inserted after that MODEL output, and `KSampler` then reads the chain. The export uses 50 steps, euler, simple, and CFG 2.5, the defaults named in the pull request. `PAN2.sampling_settings` is shift 9.0 and multiplier 1.0. `UNETLoader` builds a flow model, and `ModelSamplingDiscreteFlow` reads those settings when the checkpoint loads. `ModelSamplingSD3` sets a shift and hardcodes multiplier 1000, which would replace 1.0, so this graph leaves that node out.

PAN 2 expects a structured JSON caption. The pull request says a short free-text prompt produces noise, including the example's own one-liner. The positive text in the export is one structured caption. Star Dust replaces it with the shot prompt, so write the shot prompt in that form. The negative text is the authors' fixed negative from `inference/pan-prompt-rewriter/assets/generic_negative.txt`, with the three `time_range_sec` values set to `0 to 10` for the 241-frame default. The mapping names that negative `CLIPTextEncode`. A set override replaces those words. When no override is set, those words stay when the shot length changes. The pull request says the prompt rewriter's system prompt can run through `TextGenerateV2` on the same text-encoder file. That pull request does not ship a template for the node, so this graph leaves it out. The [FastPAN2 image-to-video](#fastpan2-image-to-video) example is the later official template. It runs that rewriter on a separate caption model.

The IFM/PAN2 model card states: "PAN 2 is developed by the Institute of Foundation Models (IFM) at MBZUAI. Its own code and weights are released under the Apache License, Version 2.0." The LICENSE appendix on that repository reads "Copyright 2026 Mohamed bin Zayed University of Artificial Intelligence (MBZUAI)" and "Licensed under the Apache License, Version 2.0". The same card says third-party components (Wan 2.2, Qwen3.5-9B, and Diffusers) are used under their own licenses, and that the Wan 2.2 and Qwen3.5-9B weights are used as released and have not been modified or fine-tuned by MBZUAI. The NOTICE names those three as Apache License, Version 2.0. The Comfy-Org/PAN2 card lists `license: apache-2.0`. That is the repack this graph names, including the int8 files.

### FastPAN2 image-to-video

`examples/workflows/fastpan2-i2v.api.json` and `examples/workflows/fastpan2-i2v.map.json` are an API copy of [templates/video_fastpan2.json](https://github.com/Comfy-Org/workflow_templates/blob/3e8383770ee8e4e7fb0665a7184e149f78fb7a5c/templates/video_fastpan2.json) from [workflow_templates](https://github.com/Comfy-Org/workflow_templates) commit `3e8383770ee8e4e7fb0665a7184e149f78fb7a5c` (v0.11.130, 9 Dec 2026). That commit adds the template titled FastPAN2: World Model. The same file on `main` at `4c11a13120e354e70ebcd20f197e3886b961a084` (10 Dec 2026) is the same bytes. The source is the UI save, with a `nodes` array and one subgraph. This copy is the API export. Copy both files into `data/workflows/` and pick `custom:fastpan2-i2v`.

This is IFM's FastPAN2, the 8-step distilled student of PAN 2, as image-to-video on the int8 checkpoint. The [9 Dec 2026 IFM post](https://ifm.ai/blog/fastpan2/) calls it FastPAN2-8NFE-128VSA2-90S: 8 transformer calls, VSA2 sparse attention on 128-token tiles, and 90% sparsity. The [IFM/FastPAN2](https://huggingface.co/IFM/FastPAN2) card says the same, and says each video takes 8 transformer calls with no classifier-free guidance. The teacher it names is 50 steps at guidance 2.5. `custom:pan2-i2v-int8` is that teacher path: 50 steps, CFG 2.5, no sparse-attention node, and the shot prompt has to be a hand-written structured JSON caption. This graph is the student: 8 steps, CFG 1, `BlockSparseAttention` method `vsa` keeping 10%, and a plain action prompt rewritten locally before the positive encode.

The nodes are ComfyUI core: `UNETLoader`, `BlockSparseAttention` (display name Model Sparse Attention), two `CLIPLoader` nodes, `VAELoader`, `PrimitiveStringMultiline`, `PrimitiveFloat`, `StringFormat`, `TextGenerateV2`, `RegexReplace`, `RegexExtract`, `PreviewAny`, `CLIPTextEncode`, `LoadImage`, `Wan22ImageToVideoLatent`, `KSampler`, `VAEDecode`, `CreateVideo`, and `SaveVideo`. Star Dust does not install nodes and does not download weights.

The template's Extract Caption JSON subgraph is expanded the way Export (API) expands a subgraph. The inner nodes keep the parent id: `44:37` `RegexReplace` trims after the last `}`, `44:38` `RegexExtract` takes the `refined_prompt` group, `44:39` `RegexReplace` unescapes quotes, and `44:40` `RegexReplace` normalizes the ending. `PreviewAny` sits between that chain and the positive `CLIPTextEncode`. For a string it returns that string, and it is also an output node. This copy keeps it. The video file is still read from `SaveVideo` node `20`. The three `MarkdownNote` nodes are left out.

ComfyUI v0.48.0 or later. The template index sets `minComfyUIVersion` to `0.48.0`. The [v0.48.0](https://github.com/Comfy-Org/ComfyUI/releases/tag/v0.48.0) notes, published 9 Dec 2026, list Fast PAN2 and [pull request #18281](https://github.com/Comfy-Org/ComfyUI/pull/18281), Support vsa2, merged as commit [`9721335`](https://github.com/Comfy-Org/ComfyUI/commit/9721335060b02db4dd453e8c29abd287b3a112e4) on 9 Dec 2026. That is the change that lets method `vsa` run a FastPAN2 checkpoint. The [tutorial](https://docs.comfy.org/tutorials/video/pan2/fastpan2) says to update to 0.48.0 or newer.

The weights are the files the template links, from [Comfy-Org/PAN2](https://huggingface.co/Comfy-Org/PAN2) and [Comfy-Org/Qwen3.8-27B](https://huggingface.co/Comfy-Org/Qwen3.8-27B). Put them in `models/`:

```bash
hf download Comfy-Org/PAN2 \
  diffusion_models/fastpan2_int8_convrot.safetensors \
  text_encoders/qwen3.5_9b_int8_convrot.safetensors \
  vae/wan2.2_vae.safetensors \
  --local-dir models
hf download Comfy-Org/Qwen3.8-27B \
  text_encoders/qwen3.8_27b_w4a8.safetensors \
  --local-dir models
```

The tutorial lists `qwen3.5_9b_int8_convrot.safetensors` at 9.1 GB, `qwen3.8_27b_w4a8.safetensors` at 16.1 GB, and `wan2.2_vae.safetensors` at 1.3 GB. It does not state a size for `fastpan2_int8_convrot.safetensors`. The template's model note lists those three at 9.08 GB, 16.1 GB, and 1.31 GB. The files those links name are 27,466,522,060 bytes (27.5 GB), 9,748,121,532 bytes (9.7 GB), 17,286,101,500 bytes (17.3 GB), and 1,409,400,960 bytes (1.4 GB). `CLIPLoader` node `3` loads the Qwen3.5-9B file with type `pan2`. Node `24` loads the Qwen3.8-27B file with type `stable_diffusion`. That second file is the caption model. Star Dust did not measure VRAM. The mapping sets no low-memory cap, so the low-memory preset does not change the frame count or the size, and it does not unload the weights.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:fastpan2-i2v
```

The check names a core node class that `/object_info` does not list, including `BlockSparseAttention` and `TextGenerateV2`, and a weight filename the loader's list does not include. That includes both text-encoder files. The check does not install nodes and does not download the files.

The template wires `Wan22ImageToVideoLatent` `length` to `ComfyMathExpression` `4 * ceil(a * 24 / 4) + 1`, where `a` is the duration float. At the template duration of 5 seconds that is 121. The node's saved widget is 241, and Export (API) does not use it, because the input is linked. Star Dust writes a value and does not rewire a linked input, and the mapping has no separate field for the duration float. This copy leaves the math node out and writes `length` as 121, so the shot can set it. The mapping writes that integer at 24 fps, snapped to `4n+1`, at least 5 frames, capped at 481. Length 1 is legal on the node, and that one latent frame is the encoded start image, so this example starts at 5. One second becomes 25 frames. Four seconds become 97. Five seconds become 121. Ten seconds become 241. Twenty seconds become 481. A longer shot stays at 481. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count.

`PrimitiveFloat` node `7` stays 5. `StringFormat` node `26` builds the rewriter request as `{a}` plus `duration_sec: {b:g}` from the action text and that float, so the caption model always sees `duration_sec` 5. The caption describes a 5 second action while the clip length follows the shot. The negative `StringFormat` node `14` also reads node `7`. Its three `time_range_sec` placeholders are `0 to {a:g}`, so those ranges stay `0 to 5`. The mapping does not name `negativePrompt`, so that template stays. The IFM/FastPAN2 card says not to pass a negative prompt, because the teacher's guidance is distilled in. The template still builds this negative and connects it. CFG on `KSampler` is 1.

The template and the tutorial use 1248×800. The IFM/FastPAN2 card states 1248×704 at 24 fps, from 5 to 20 seconds. The IFM post times 704×1248 clips. The tutorial says the template renders landscape at 1248×800 while the upstream reference output is portrait. This copy uses the template size. The mapping fits the still inside 1248×800 and snaps the sides to 32. A still that is already smaller is not enlarged. 800 and 1248 are multiples of 32.

The mapping writes the start image on `LoadImage`. The template's image is `architectural_rendering_modern.png`. This copy uses `star-dust-start.png`, the same placeholder as the other examples. The template note says bypassing `LoadImage` turns the workflow into text-to-video. This copy keeps the image connected, because a Star Dust shot has a start still. It writes the prompt on `PrimitiveStringMultiline` node `6`, the user action text. The export keeps the template's plaza sentence. Star Dust replaces it with the shot prompt. Write that prompt as the action, not as a JSON caption. It writes the seed, and a step or CFG override, on `KSampler`. The export's seed is 43. It names `UNETLoader` node `1`. A LoRA list is inserted after that MODEL output, and `BlockSparseAttention` then reads the chain. Star Dust ships no LoRA file. This graph already has `BlockSparseAttention` method `vsa`. Sparse attention set to spark does not add a second node. The job note says so. A VSA-trained checkpoint stays on `vsa`.

`KSampler` stays 8 steps, euler, simple, denoise 1, and CFG 1 until an override. `BlockSparseAttention` stays `vsa`, keep 10%, start 0, end 1, dense blocks empty, `min_tokens` 12288, `extra_tokens` 256, and sink conditioning `exact_kv_and_rows`. In the v0.48.0 node, `extra_tokens` is ignored when the method is `vsa`. `TextGenerateV2` stays at the template widgets: `max_length` 8192, sampling on, temperature 0.2, top_k 0, top_p 0.9, min_p 0, repetition penalty 1, presence penalty 0, seed 1, thinking off, the default template on, and `mtp` `auto`. The start image is connected as `images.image1`. The system prompt is the template's rewriter policy, on node `9`.

The [tutorial](https://docs.comfy.org/tutorials/video/pan2/fastpan2) says the licence is Apache 2.0. The [IFM/FastPAN2](https://huggingface.co/IFM/FastPAN2) card lists `license: apache-2.0` and says "Apache 2.0, as the teacher." The [IFM/PAN2](https://huggingface.co/IFM/PAN2) card states: "PAN 2 is developed by the Institute of Foundation Models (IFM) at MBZUAI. Its own code and weights are released under the Apache License, Version 2.0." The same card says third-party components (Wan 2.2, Qwen3.5-9B, and Diffusers) are used under their own licenses, and that the Wan 2.2 and Qwen3.5-9B weights are used as released and have not been modified or fine-tuned by MBZUAI. The FastPAN2 card says the text encoder, tokenizer, Wan 2.2 VAE, and scheduler are the teacher's, unchanged. The [Comfy-Org/PAN2](https://huggingface.co/Comfy-Org/PAN2) card lists `license: apache-2.0` and names IFM/PAN2 and IFM/FastPAN2 as the original repositories. That is the repack this graph's diffusion, Qwen3.5, and VAE files come from. The [Comfy-Org/Qwen3.8-27B](https://huggingface.co/Comfy-Org/Qwen3.8-27B) card lists `license: apache-2.0` and names [Qwen/Qwen3.8-27B](https://huggingface.co/Qwen/Qwen3.8-27B) as the base model. That Qwen card also lists `license: apache-2.0`. Star Dust ships no weights. The graph JSON stays under this project's MIT license.

### HunyuanVideo 1.5 720p image-to-video

`examples/workflows/hunyuan-video-1.5-720p-i2v.api.json` and `examples/workflows/hunyuan-video-1.5-720p-i2v.map.json` are an API copy of the official template [templates/video_hunyuan_video_1.5_720p_i2v.json](https://github.com/Comfy-Org/workflow_templates/blob/main/templates/video_hunyuan_video_1.5_720p_i2v.json). Bypassed nodes are left out the way Export (API) leaves them out. Copy both files into `data/workflows/` and pick `custom:hunyuan-video-1.5-720p-i2v`.

This is Tencent's HunyuanVideo 1.5, the 8.3B image-to-video model, at 720p. The nodes are ComfyUI core: `DualCLIPLoader`, `CLIPVisionLoader`, `CLIPVisionEncode`, `UNETLoader`, `VAELoader`, `CLIPTextEncode`, `LoadImage`, `HunyuanVideo15ImageToVideo`, `ModelSamplingSD3`, `BasicScheduler`, `RandomNoise`, `KSamplerSelect`, `CFGGuider`, `SamplerCustomAdvanced`, `VAEDecode`, `CreateVideo`, and `SaveVideo`. Star Dust does not install custom nodes and does not download weights.

ComfyUI v0.3.71 or later. The v0.3.71 release notes list [pull request #10819](https://github.com/Comfy-Org/ComfyUI/pull/10819), HunyuanVideo 1.5. v0.3.70 does not include it.

The files this graph names are the ones the template links, from [Comfy-Org/HunyuanVideo_1.5_repackaged](https://huggingface.co/Comfy-Org/HunyuanVideo_1.5_repackaged) and [Comfy-Org/sigclip_vision_384](https://huggingface.co/Comfy-Org/sigclip_vision_384). The repack keeps the Hunyuan files under `split_files/`. ComfyUI lists a file by the name in the loader folder. A file left under `split_files/` is listed with that prefix and does not match. Move each file into the loader folder:

```bash
hf download Comfy-Org/HunyuanVideo_1.5_repackaged \
  split_files/diffusion_models/hunyuanvideo1.5_720p_i2v_fp16.safetensors \
  split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors \
  split_files/text_encoders/byt5_small_glyphxl_fp16.safetensors \
  split_files/vae/hunyuanvideo15_vae_fp16.safetensors \
  --local-dir models
mkdir -p models/diffusion_models models/text_encoders models/vae models/clip_vision
mv models/split_files/diffusion_models/hunyuanvideo1.5_720p_i2v_fp16.safetensors models/diffusion_models/
mv models/split_files/text_encoders/qwen_2.5_vl_7b_fp8_scaled.safetensors models/text_encoders/
mv models/split_files/text_encoders/byt5_small_glyphxl_fp16.safetensors models/text_encoders/
mv models/split_files/vae/hunyuanvideo15_vae_fp16.safetensors models/vae/
hf download Comfy-Org/sigclip_vision_384 \
  sigclip_vision_patch14_384.safetensors \
  --local-dir models/clip_vision
```

The template's model-links note lists `hunyuanvideo1.5_720p_i2v_fp16.safetensors` at 15.51 GB, `qwen_2.5_vl_7b_fp8_scaled.safetensors` at 8.74 GB, `byt5_small_glyphxl_fp16.safetensors` at 418.3 MB, `hunyuanvideo15_vae_fp16.safetensors` at 2.35 GB, and `sigclip_vision_patch14_384.safetensors` at 816.8 MB. The template's 1080p upscaler and EasyCache are bypassed. This copy leaves them out.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:hunyuan-video-1.5-720p-i2v
```

The check names a core node class that `/object_info` does not list, including `HunyuanVideo15ImageToVideo` and a `DualCLIPLoader` whose type list includes `hunyuan_video_15`, and a weight filename the loader's list does not include. That includes both text-encoder files on `DualCLIPLoader`. The check does not install nodes and does not download the files.

`HunyuanVideo15ImageToVideo` takes `width` and `height` from 16 up in steps of 16, and `length` from 1 in steps of 4 (1, 5, 9, and so on). The latent is `height // 16` by `width // 16`, and `((length - 1) // 4) + 1` frames in time. The template uses 1280×720 and length 121. The [ComfyUI tutorial](https://docs.comfy.org/tutorials/video/hunyuan/hunyuan-video-1-5) describes image-to-video of 5–10 seconds. At 24 fps, 121 frames is about 5 seconds and 241 frames is about 10 seconds. 1280, 720, 121, and 241 are legal on the node. The mapping fits the still inside 1280×720 and snaps the sides to 16. Shot seconds become a frame count on `length` at 24 fps, snapped to `4n+1`, at least 5 frames, capped at 241. Length 1 is legal on the node, and that one latent frame is the encoded start image, so this example starts at 5. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count.

The mapping writes the start image on `LoadImage`. It writes the prompt on the positive `CLIPTextEncode`. It writes the seed on `RandomNoise` `noise_seed`. It writes a step override on `BasicScheduler` `steps`, and a CFG override on `CFGGuider` `cfg`. It names `UNETLoader` node `12`. A LoRA list is inserted after that MODEL output. `BasicScheduler` and `ModelSamplingSD3` then read the chain. The export uses 20 steps, euler, simple, denoise 1, and CFG 6. `ModelSamplingSD3` shift stays 7. The template note says 50 steps is the Hunyuan team's setting for 720p image-to-video, and that the template uses 20 because 50 takes too long. CFG 6 and shift 7 are that same 720p image-to-video setting. The negative text in the export is empty. When no override is set, that empty text stays. A set override replaces it.

The template also has `VAEDecodeTiled`, bypassed, with its image output not connected. A note on the template says to use it when the decode takes too long. This copy uses the enabled `VAEDecode`. The [HunyuanVideo 1.5 ComfyUI README](https://github.com/Tencent-Hunyuan/HunyuanVideo-1.5/blob/main/ComfyUI/README.md) says that if you enable tiled VAE decoding, set `temporal_size` to 4096 to avoid artifacts.

Tencent's README states a minimum of 14 GB of GPU memory with model offloading enabled, and says that figure was measured with offloading on. The ComfyUI tutorial describes this model on a 24 GB GPU. The template note says to set `weight_dtype` to `fp8_e4n3fn` on an out-of-memory error. `UNETLoader` lists `fp8_e4m3fn`. This graph leaves `weight_dtype` at `default`. Star Dust did not measure VRAM. This is guidance, not a benchmark. The mapping sets no low-memory cap, so the low-memory preset does not change the frame count or the size, and it does not unload the weights.

The weights are under the Tencent Hunyuan Community License Agreement, for Tencent HunyuanVideo 1.5, release date November 21, 2025. That is not the MIT license and not the Apache License. The agreement opens with: "THIS LICENSE AGREEMENT DOES NOT APPLY IN THE EUROPEAN UNION, UNITED KINGDOM AND SOUTH KOREA AND IS EXPRESSLY LIMITED TO THE TERRITORY, AS DEFINED BELOW." Territory means the worldwide territory, excluding the European Union, the United Kingdom, and South Korea. Section 5(c) says you must not use, reproduce, modify, distribute, or display the Tencent Hunyuan Works, or their Output or results, outside that Territory, and that any such use is unlicensed and unauthorized. Star Dust ships no weights.

### pi-H3 1.5 4-step image-to-video

`examples/workflows/pi-h3-1.5-4step-i2v.api.json` and `examples/workflows/pi-h3-1.5-4step-i2v.map.json` are an API copy of [workflows/pi-H3-1_5.json](https://github.com/Lakonik/ComfyUI-piFlow/blob/f259c78d494b16536626617104383ec0d88c0960/workflows/pi-H3-1_5.json) from [ComfyUI-piFlow](https://github.com/Lakonik/ComfyUI-piFlow) commit `f259c78d494b16536626617104383ec0d88c0960` (v1.4.3, 2 Dec 2026). That file is the pi-H3 1.5 workflow without DWD. It decodes the video with the VAE. Copy both files into `data/workflows/` and pick `custom:pi-h3-1.5-4step-i2v`.

This is a 4-step draft for MiniMax H3 image-to-video. The shipped MiniMax H3 graph above stays the full render, at 20 steps. Use this copy to iterate on a shot, then render that shot on the shipped graph. The custom nodes are [ComfyUI-piFlow](https://github.com/Lakonik/ComfyUI-piFlow): `pi-Flow Scheduler` and `Load LakonLab Adapter`. The rest are ComfyUI core: `UNETLoader`, `CLIPLoader` with type `minimax`, two `VAELoader` nodes, `LoadImage`, `MiniMaxH3ImageToVideo`, `MiniMaxH3SigmaShift`, `BlockSparseAttention` (display name Model Sparse Attention), `KSamplerSelect` (`euler`), `BasicGuider`, `RandomNoise`, `SamplerCustomAdvanced`, `VAEDecode`, `VAEDecodeAudio`, `CreateVideo`, and `SaveVideo`. Star Dust does not install custom nodes and does not download weights.

The source file's `pi-H3 Adapter (2 or 4 steps)` subgraph loads both adapters and switches with the expression `a > 2`. This copy fixes that switch at 4. `Load LakonLab Adapter` loads `pi_h3_1_5_4step_adapter.safetensors` at strength 1. `pi-Flow Scheduler` `steps` is 4, `min_raw_t` is 0, `max_raw_t` is 1.0, and `final_step_size_scale` is 0.5. The [pi-H3 1.5 docs](https://github.com/Lakonik/ComfyUI-piFlow/blob/f259c78d494b16536626617104383ec0d88c0960/docs/piH3.md) set those two scheduler values for both 2 and 4 steps. The mapping does not name steps or CFG. A step count or CFG set on the project or the shot is left off the graph, and the job note says so. `BasicGuider` has no CFG input. The 2-step adapter file is not in this graph.

ComfyUI-piFlow's README requires ComfyUI 0.45.0 or later, and says to uninstall any non-official pi-H3, AsymFlow, or pi-Flow extension before installing this one. From the ComfyUI `custom_nodes` directory:

```bash
git clone https://github.com/Lakonik/ComfyUI-piFlow
```

Restart ComfyUI after that.

The non-DWD 4-step adapter is the fp16 file the docs say to save as `models/loras/pi_h3_1_5_4step_adapter.safetensors`. The base files are the same four the shipped MiniMax H3 graph loads, from [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3). The docs also list INT8 DWD adapters. This graph does not load those. It decodes video with `VAEDecode` and the video VAE, and audio with `VAEDecodeAudio`.

```bash
hf download Lakonik/pi-H3 \
  pi_h3_1_5_4step_adapter/diffusion_pytorch_model.safetensors \
  --local-dir models
mkdir -p models/loras
mv models/pi_h3_1_5_4step_adapter/diffusion_pytorch_model.safetensors \
  models/loras/pi_h3_1_5_4step_adapter.safetensors
```

```
ComfyUI/models/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
ComfyUI/models/vae/minimax_h3_video_vae_int8_convrot.safetensors
ComfyUI/models/vae/minimax_h3_audio_vae_fp32.safetensors
ComfyUI/models/loras/pi_h3_1_5_4step_adapter.safetensors
```

Only the FL2VA trunk is supported. The [ComfyUI Wiki note](https://comfyui-wiki.com/en/news/2026-12-02-pi-h3-1-5) says there is still no Ref2VA adapter, so reference-image conditioning is not available.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:pi-h3-1.5-4step-i2v
```

The check names a piFlow node class that `/object_info` does not list, and says to clone ComfyUI-piFlow into `ComfyUI/custom_nodes/ComfyUI-piFlow`. A missing core node, such as `BlockSparseAttention` or `MiniMaxH3ImageToVideo`, still says to update ComfyUI. The check names a weight filename the loader's list does not include, including `pi_h3_1_5_4step_adapter.safetensors` in `models/loras`. The check does not install the nodes and does not download the files.

The source file leaves the first-frame and last-frame `LoadImage` nodes bypassed, and the `ImageScale` nodes with them. This copy enables the first frame, because a Star Dust shot has a start still. `last_frame` stays unconnected. The node treats that input as optional and stretches the first frame to the canvas. The mapping's `endImage` field, when set, requires an end still on every shot, and a shot without one does not start. This draft leaves `endImage` out, so a shot that the shipped MiniMax H3 graph can run can run here too. The source `ResolutionSelector` is 16:9 at 0.97 megapixels, multiple 32, which is 1344×768. This copy writes width and height on `MiniMaxH3ImageToVideo` and leaves the selector and `ImageScale` out. The mapping fits the still inside 1344×768 and snaps the sides to 32. A still that is already smaller is not enlarged.

The source Duration subgraph is `max(5, round(seconds * 24))`, then snapped up onto the 17k+5 grid. The mapping does that on `length`, at 24 fps, rule `17n+5`, at least 5 frames, capped at 124. 124 frames is about five seconds, the length the source workflow saves as its default, and the cap on the shipped MiniMax H3 graph. The `MiniMaxH3ImageToVideo` tooltip says the trained range is about 124–362 frames and that longer is untested. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count. One second becomes 39 frames. Five seconds become 124. A longer shot stays at 124.

The mapping writes the start image on `LoadImage`. It writes the prompt on `MiniMaxH3ImageToVideo` `prompt`. The export keeps the workflow's example prompt, in the detailed MiniMax H3 format (`integrated_multimodal_description`, `overall_soundscape`, `non_diegetic_music`). Star Dust replaces it with the shot prompt. The pi-H3 1.5 docs say 1.5 punishes short or loosely formatted prompts, and that detailed prompts in the official MiniMax H3 format give the best results. Write the shot prompt in that form. It writes the seed on `RandomNoise` `noise_seed`. The export's seed is 42. It names `UNETLoader` node `1`. A LoRA list is inserted after that MODEL output, and `Load LakonLab Adapter` then reads the chain. The source file's optional `LoraLoaderModelOnly` is bypassed and is not in this copy. The adapter filename in the export stays. Star Dust ships no LoRA file.

`BlockSparseAttention` stays as the source file saves it: `sol-attn`, tau 1, start 0, end 1, dense blocks `0, 1`, `min_tokens` 12288, `extra_tokens` 0, sink conditioning `exact_kv_and_rows`. The docs say ComfyUI's built-in Sol-Attn runs in INT8 and visibly degrades pi-H3 videos, and that bypassing the node uses dense attention. This copy keeps the node. The Spark-Attn and Kijai Sol-Attn workflows in that repo are separate files. This copy does not use them. `MiniMaxH3SigmaShift` stays at video shift 12 and audio shift 3. `KSamplerSelect` stays `euler`, the sampler the source file saves. `CreateVideo` stays at the source widgets: fps 24, bit depth `auto`, color space `sRGB`, chroma subsampling `auto`, codec `none`. `SaveVideo` stays `video/pi-H3`, format `auto`, codec `auto`.

The [pi-H3 1.5 docs](https://github.com/Lakonik/ComfyUI-piFlow/blob/f259c78d494b16536626617104383ec0d88c0960/docs/piH3.md) time the DWD workflows at 2 steps, INT8 ConvRot, on an unlocked RTX 3090 with CUDA 13, models loaded and the prompt encoded. For ComfyUI's built-in Sol-Attn those times are 14.3 s, 36.7 s, and 74.0 s at 864×480 for 5 s, 10 s, and 15 s, and 35.9 s, 87.2 s, and 164.6 s at 1344×768. That page calls the DWD workflows the fastest path and does not publish a separate time for this non-DWD 4-step file. It does not state a VRAM figure. Star Dust did not measure VRAM or speed. The mapping sets no low-memory cap, so the low-memory preset does not change the frame count or the size, and it does not unload the weights.

[Lakonik/pi-H3](https://huggingface.co/Lakonik/pi-H3) states: "The pi-H3 adapters are Model Derivatives of MiniMax H3 and are distributed under the MiniMax H3 Community License Agreement." The MiniMax H3 weights are under that same [MiniMax H3 Community License Agreement](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE), not MIT. The agreement's license date is August 2, 2026. The grant is limited to the Applicable Territory. The European Union, the United Kingdom, the Republic of Korea, and the United States are excluded unless MiniMax grants a separate license. Commercial products and services that generate more than 20 million US dollars in yearly revenue need prior written authorization from MiniMax. The agreement's additional note says the Qwen3-VL-32B encoder is Apache 2.0. ComfyUI-piFlow's README states: "This code repository is licensed under the Apache-2.0 License. Models used in the workflows are subject to their own respective licenses." Star Dust ships no weights. The graph JSON stays under this project's MIT license.

### FreeVideo H3 image-to-video

`examples/workflows/freevideo-h3-i2v.api.json` and `examples/workflows/freevideo-h3-i2v.map.json` are an API copy of [example_workflows/FreeVideo-All-in-One.json](https://github.com/FlashML-org/FreeVideo/blob/64746dbf8e3a981ecb03874ff452936f10d4c35f/example_workflows/FreeVideo-All-in-One.json) from [FreeVideo](https://github.com/FlashML-org/FreeVideo) commit `64746dbf8e3a981ecb03874ff452936f10d4c35f` (v0.6.23, 6 Dec 2026). That file is the template ComfyUI lists as Workflow → Browse Templates → FreeVideo → FreeVideo-All-in-One. It is the UI save, with a `nodes` array. This copy is the API export. Copy both files into `data/workflows/` and pick `custom:freevideo-h3-i2v`.

This is an optional low-memory path for MiniMax H3 image-to-video. The shipped MiniMax H3 graph stays as it is. FreeVideo's README states: "FreeVideo runs MiniMax H3 in as little as 8 GB of VRAM and 16 GB of RAM on NVIDIA graphics cards with compute capability 8.0 or higher (such as the RTX 30 series or newer, professional cards included), with acceleration adapted to your hardware." That is FreeVideo's claim. Star Dust did not measure VRAM or system RAM. Apple silicon is a preview in that same README. This example is the NVIDIA path.

The nodes are [FreeVideo](https://github.com/FlashML-org/FreeVideo): `FreeVideoGenerate` and `FreeVideoMedia`. The first frame and the last frame are core `LoadImage` nodes. The template leaves both image sockets empty and connects `FreeVideoMedia` with an empty media list, which is text-to-video. This copy wires the start still to `FreeVideoMedia` `first`, because a Star Dust shot has a start still. The last frame is wired the same way, on `last`. `FreeVideoGenerate`'s own `first` and `last` sockets stay unconnected. Connecting those and the media bundle together is refused: the node says to use the media panel or the direct sockets, not both. Star Dust does not install custom nodes and does not download weights.

FreeVideo's own agent builds this same API shape and posts it to ComfyUI `POST /api/prompt`. `FreeVideoGenerate` is an output node. It saves the mp4 and puts the filename in history. The mapping reads the video from that node. There is no `SaveVideo`.

From the ComfyUI `custom_nodes` directory:

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/FlashML-org/FreeVideo.git
```

Restart ComfyUI. Open Workflow → Browse Templates → FreeVideo → FreeVideo-All-in-One, and complete the setup in FreeVideo Settings. Settings downloads the model packs into FreeVideo's installation. They are not filenames in this graph, and they do not go through `UNETLoader`. The check looks for the FreeVideo node classes. It does not look for weight files, because the export names none.

FreeVideo names four packs: Video model, Prompt model, Video & audio decoder, and Sampling caches. At this commit the video weights are [OpenVDN/vdn-minimax-h3](https://huggingface.co/OpenVDN/vdn-minimax-h3) revision `751739ee5b9e3ac802dca5d5111075fdaeb47885`, and the edge weights and sampling caches are [OpenVDN/vdn-minimax-h3-edge](https://huggingface.co/OpenVDN/vdn-minimax-h3-edge). FreeVideo's README says it chooses int8 on GeForce RTX 30, 40 and 50 series cards and other Ampere cards, and FP8 on workstation and datacenter cards of newer architectures. The prompt model is [t8star/Vdn-Minimax-H3-Comfy](https://huggingface.co/t8star/Vdn-Minimax-H3-Comfy) revision `d6aa5dfc669a749dc9364a36f3b6d4d1545a53e8`, file `text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors`, 15,687,142,551 bytes. The video and audio decoder files are the VAE, audio VAE, and vocoder inside the OpenVDN video repo. This graph turns on the faster second pass (`two_pass` true, 8 first-pass steps, 3 second-pass steps). That pass uses the latent upscaler FreeVideo's manifest names, [LBH-123-AI/Minimax_h3_latent_Upscaler](https://huggingface.co/LBH-123-AI/Minimax_h3_latent_Upscaler) `minimax_h3_latent_upscaler_3d_conv_v1/minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors`, 690,592,672 bytes. The audio reference cache is optional and is used only for an audio reference. This graph does not connect one. Star Dust does not download any of these files.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:freevideo-h3-i2v
```

The check names a FreeVideo node class that `/object_info` does not list, and says to run `cd ComfyUI/custom_nodes && git clone https://github.com/FlashML-org/FreeVideo.git`. A missing core node, such as `LoadImage`, still says to update ComfyUI. The check does not install the nodes and does not download the files.

The mapping writes the start image on the first-frame `LoadImage`. It writes the prompt on `FreeVideoGenerate` `text`. The export keeps the template's example prompt, in the detailed MiniMax H3 format (`integrated_multimodal_description`, `overall_soundscape`, `non_diegetic_music`). Star Dust replaces it with the shot prompt. Write the shot prompt in that form. It writes the seed on `seed`. The export's seed is 2026090903. `endImage` is optional. A shot with an end still writes that file on the last-frame `LoadImage`, and `FreeVideoMedia` `last` stays connected. That is first-and-last. A shot with no end still leaves that LoadImage out of the prompt and drops `last`. The first frame stays, and the shot still runs. The mapping does not require an end still.

`width` and `height` are multiples of 32, at least 256. The template saves 1344×768. The mapping fits the still inside that box and snaps the sides to 32. A still that is already smaller is not enlarged. A fitted side under 256 does not meet FreeVideo's minimum, and the node rejects it. The template's Duration is 10 seconds. FreeVideo rounds that up onto a 17n+5 frame grid at 24 fps, which is 243 frames (10.125 seconds). The node tooltip says a count of 5+17n, at least 39, replaces Duration, and that videos longer than 15 seconds are experimental. 39 frames is 1.625 seconds, the shortest length the node accepts. 362 frames is about 15.08 seconds. The mapping writes `frames` at 24 fps, rule `17n+5`, at least 39, capped at 362. One second becomes 39 frames. Four seconds become 107. Ten seconds become 243. Fifteen seconds become 362. A longer shot stays at 362. `seconds` stays 10, the template's duration, and is not the length that is sampled once `frames` is on that grid. There is no separate fps widget. The mapping's `fps` only turns shot seconds into a frame count.

`two_pass` stays true. `base_steps` stays 8 and `refine_steps` stays 3. The node tooltip says the faster second pass runs only with 8 first-pass steps, and that any other count generates in one pass. Changing the step count may reduce quality. The mapping does not name steps or CFG. `FreeVideoGenerate` has no CFG input. A step count or CFG set on the project or the shot is left off the graph, and the job note says so.

FreeVideo does not expose a diffusion MODEL output. `FreeVideoLoRA` outputs `FREEVIDEO_LORAS`, which `LoraLoaderModelOnly` cannot take. The mapping omits `model`. A LoRA list on the shot or the project is not inserted. The job note says the LoRAs were not applied. FreeVideo's LoRA node says FreeVideo needs no acceleration LoRA. This copy does not include `FreeVideoLoRA`. Star Dust ships no LoRA file.

The mapping sets no low-memory cap, so the low-memory preset does not change the frame count or the size, and it does not unload the weights. FreeVideo places weights itself.

FreeVideo's README states: "The code is released under the Apache License 2.0. The model weights are licensed under the MiniMax H3 Community License, which includes territorial and acceptable-use restrictions." That licence is the [MiniMax H3 Community License Agreement](https://huggingface.co/OpenVDN/vdn-minimax-h3-edge/blob/main/LICENSE) on the edge weights, the same agreement the shipped MiniMax H3 graph names. The license date is August 2, 2026. The grant is limited to the Applicable Territory. The European Union, the United Kingdom, the Republic of Korea, and the United States are excluded unless MiniMax grants a separate license. Commercial products and services that generate more than 20 million US dollars in yearly revenue need prior written authorization from MiniMax. The agreement's additional note says the Qwen3-VL-32B encoder is Apache 2.0. The latent upscaler's own manifest names MIT. Star Dust ships no weights. The graph JSON stays under this project's MIT license.

### MiniMax H3 Steppe image-to-video

`examples/workflows/minimax-h3-steppe-i2v.api.json` and `examples/workflows/minimax-h3-steppe-i2v.map.json` sample MiniMax H3 image-to-video at a low base size, then upscale the video latent with Steppe. Copy both files into `data/workflows/` and pick `custom:minimax-h3-steppe-i2v`.

The sampler side follows the shipped MiniMax H3 graph: the same FL2VA int8 trunk, the same text encoder, the same two VAEs, `MiniMaxH3ImageToVideo`, `res_multistep`, and `BasicScheduler` at 20 steps. The upscale side follows [example_workflows/h3_video_steppe_upscale_spatiotemporal.json](https://github.com/TensorForger/ComfyUI-Steppe/blob/5fe50b319414e72dcd1abec8a98bfbbf49a0993d/example_workflows/h3_video_steppe_upscale_spatiotemporal.json) from [ComfyUI-Steppe](https://github.com/TensorForger/ComfyUI-Steppe) commit `5fe50b319414e72dcd1abec8a98bfbbf49a0993d` (1.4.0, 8 Dec 2026). That file is a reference-to-video graph. This copy is image-to-video. The chain after the sampler is `LTXVSeparateAVLatent` (display name Separate AV Latent), then `SteppeUpscaleLatent`, then `VAEDecode` with the H3 video VAE, then `CreateVideo`. Star Dust does not install custom nodes and does not download weights.

ComfyUI-Steppe 1.4.0 or later. H3 video is not in older releases. From the ComfyUI `custom_nodes` directory:

```bash
git clone https://github.com/TensorForger/ComfyUI-Steppe
```

Restart ComfyUI after that. ComfyUI-Manager, or `comfy node install steppe`, is the same pack.

`SteppeLoadUpscaler` loads `steppe_h3_video_259M_4step.safetensors` from [TensorForger/Steppe-H3-Video](https://huggingface.co/TensorForger/Steppe-H3-Video). Put that file in `ComfyUI/models/latent_upscale_models/`. `dtype` stays `auto`, `compile` stays off, and `h3_tiling` stays `auto`. `SteppeUpscaleLatent` has spatial and temporal on, HFF 0.95, guidance 1, and steps 0, which uses the file's four Euler steps. Only the H3 video VAE is supported. The H3 image VAE uses a different latent space, and this graph does not load it.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:minimax-h3-steppe-i2v
```

The check names a Steppe node class that `/object_info` does not list, and says to clone ComfyUI-Steppe. A missing core node, such as `MiniMaxH3ImageToVideo` or `LTXVSeparateAVLatent`, still says to update ComfyUI. The check names a weight filename the loader's list does not include, including `steppe_h3_video_259M_4step.safetensors` in `models/latent_upscale_models`. The check does not install the nodes and does not download the files.

The four MiniMax files are the same ones the shipped graph loads. The Steppe file is the fifth:

```
ComfyUI/models/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
ComfyUI/models/vae/minimax_h3_video_vae_int8_convrot.safetensors
ComfyUI/models/vae/minimax_h3_audio_vae_fp32.safetensors
ComfyUI/models/latent_upscale_models/steppe_h3_video_259M_4step.safetensors
```

Spatial upscaling doubles width and height. The export writes 384×544 on `MiniMaxH3ImageToVideo`, the 3:4 portrait size in the Steppe example (0.2 megapixels, multiple of 32). The mapping fits the still inside that box and snaps the sides to 32. A still that is already smaller is not enlarged. 384×544 becomes 768×1088 after the upscale. A 16:9 still fitted inside the box is doubled from that fitted size, not stretched to 768×1088.

Temporal upscaling interpolates latent frames. H3 stays on a `17n+5` grid. 22 sampled frames become 39, 39 become 73, and 124 become 243. The played count is twice the sampled length, minus 5. Temporal upscaling needs at least 22 sampled frames. The mapping writes `length` at 24 fps, rule `17n+5`, at least 22, capped at 124. One second becomes 39 sampled frames and plays as 73. Four seconds become 107 and play as 209. Five seconds become 124 and play as 243. A longer shot stays at 124 sampled frames. `playback` writes `CreateVideo` `fps` at 48, twice the 24 fps used to count frames. The export's fps is already 48.

`LTXVSeparateAVLatent` splits the sampler output. The video latent goes through Steppe and the H3 video VAE. The audio latent goes to `VAEDecodeAudio` and then to `CreateVideo`, around the upscaler. The original audio, when the sample has any, is that stream.

The mapping writes the start image on `LoadImage`. It writes the prompt on `MiniMaxH3ImageToVideo` `prompt`. It writes the seed on `RandomNoise` `noise_seed`. It writes a step override on `BasicScheduler` `steps`. `BasicGuider` has no CFG input, so a CFG value is left off the graph and the job note says so. `endImage` is optional. A shot with an end still writes that file on the end `LoadImage`, and `last_frame` stays connected. A shot with no end still leaves that LoadImage out and drops `last_frame`. The shot still runs. It names `UNETLoader` node `1`. A LoRA list is inserted after that MODEL output. Star Dust ships no LoRA file.

The low-memory preset caps the sampled length at 22 frames, which plays as 39 frames at 48 fps. It does not change the 384×544 box, and it does not unload the weights. The H3 files are still the large set the shipped graph loads.

`h3_tiling` `auto` plans the upscaler pass for free VRAM. `tiled` keeps intermediate features in system RAM. `full` keeps the whole grid on the GPU. The [ComfyUI-Steppe README](https://github.com/TensorForger/ComfyUI-Steppe) lists upscaler-only times and GPU allocations for 384×544, 124 frames to 768×1088, 243 frames on an RTX 5090. That list does not include the H3 sample or the VAE decode. Star Dust did not measure VRAM or speed. Those notes are guidance, not a benchmark.

The Steppe weights are under the MiniMax H3 Community License Agreement, the same agreement the shipped MiniMax H3 graph names. ComfyUI-Steppe's code is MIT. Star Dust ships no weights. The graph JSON stays under this project's MIT license.

### Pika H3 Flex first-last image-to-video

`examples/workflows/pika-h3-flex-fl2va.api.json` and `examples/workflows/pika-h3-flex-fl2va.map.json` are an API copy of [templates/video_pika_h3_flex_fl2va.json](https://github.com/Comfy-Org/workflow_templates/blob/eabca39e45ea28b45ebba760e0d39aad3433acfb/templates/video_pika_h3_flex_fl2va.json) from [workflow_templates](https://github.com/Comfy-Org/workflow_templates) commit `eabca39e45ea28b45ebba760e0d39aad3433acfb` (10 Dec 2026). The source is the UI save, with a `nodes` array and one subgraph titled Image to Video (Pika H3 Flex). This copy is the API export, flattened the way Export (API) expands a subgraph. Copy both files into `data/workflows/` and pick `custom:pika-h3-flex-fl2va`.

This is a 6-step distilled first-and-last image-to-video path for MiniMax H3, with synchronized audio. The shipped MiniMax H3 graph stays the 20-step render. This copy uses the template's LCM sampler and its fixed sigma list. The nodes are ComfyUI core: `UNETLoader`, `LoraLoaderModelOnly`, `CLIPLoader` with type `minimax`, two `VAELoader` nodes, two `LoadImage` nodes, `MiniMaxH3ImageToVideo`, `KSamplerSelect` (`lcm`), `ManualSigmas`, `BasicGuider`, `RandomNoise`, `SamplerCustomAdvanced`, `VAEDecode`, `VAEDecodeAudio`, `CreateVideo`, and `SaveVideo`. Star Dust does not install nodes and does not download weights.

`MiniMaxH3ImageToVideo` was added in ComfyUI 0.30.0. This graph loads the int8 video VAE, and that loader support was added in ComfyUI 0.31.0. Use ComfyUI 0.31.0 or later, the same floor as the shipped MiniMax H3 graph. `ManualSigmas` and `LoraLoaderModelOnly` are older core nodes. Sparse attention set to spark inserts `BlockSparseAttention`, which needs ComfyUI v0.48.0 or newer. The export itself does not include that node.

The subgraph's `ComfyMathExpression`, `PrimitiveFloat`, `PrimitiveInt`, `GetImageSize`, and `MarkdownNote` nodes are left out. The template's duration float is 5 seconds. The expression snaps that onto the 17k+5 grid at 24 fps, which is 124 frames. This copy writes `length` as 124, so the shot can set it. Width and height are written on `MiniMaxH3ImageToVideo`. The template's outer size is 1344×768, the same 768p box as the shipped graph. The inner widgets are 864×1536 because `GetImageSize` reads the template's portrait still. This copy does not keep that still's size. The template images are `ref_popart_woman.png` and `lastP_spin_jump_hole.png`. This copy uses `star-dust-start.png` and `star-dust-end.png`, the same kind of placeholder as the other examples.

The four base files are the ones the shipped MiniMax H3 graph loads, from [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3). The fifth file is the Pika H3 Flex LoRA from that same repo, `pika_h3_flex_fl2va_v1_bf16.safetensors`, at strength 1. Put it in `models/loras/`:

```
ComfyUI/models/diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors
ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors
ComfyUI/models/vae/minimax_h3_video_vae_int8_convrot.safetensors
ComfyUI/models/vae/minimax_h3_audio_vae_fp32.safetensors
ComfyUI/models/loras/pika_h3_flex_fl2va_v1_bf16.safetensors
```

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:pika-h3-flex-fl2va
```

The check names a core node class that `/object_info` does not list, including `ManualSigmas`, `LoraLoaderModelOnly`, and `MiniMaxH3ImageToVideo`, and says to update ComfyUI. It names a weight filename the loader's list does not include, including `pika_h3_flex_fl2va_v1_bf16.safetensors` in `models/loras`. The check does not install nodes and does not download the files.

The mapping writes the start image on the first-frame `LoadImage`. It writes the prompt on `MiniMaxH3ImageToVideo` `prompt`. The export keeps the template's example prompt, in the detailed MiniMax H3 format (`integrated_multimodal_description`, `overall_soundscape`, `non_diegetic_music`). Star Dust replaces it with the shot prompt. Write the shot prompt in that form. It writes the seed on `RandomNoise` `noise_seed`. The export's seed is 915756813683825, the seed the template runs. `endImage` is optional. A shot with an end still writes that file on the last-frame `LoadImage`, and `last_frame` stays connected. That is first-and-last. A shot with no end still leaves that LoadImage out of the prompt and drops `last_frame`. The first frame stays, and the shot still runs. The node stretches the first frame to the canvas. It center-crops a last frame onto that same canvas. This is not a character lock. Identity can still drift.

`width` and `height` are multiples of 32. The mapping fits the still inside 1344×768 and snaps the sides to 32. A still that is already smaller is not enlarged. The mapping writes `length` at 24 fps, rule `17n+5`, at least 5 frames, capped at 124. 124 frames is about five seconds, the template duration and the cap on the shipped MiniMax H3 graph. One second becomes 39 frames. Four seconds become 107. Five seconds become 124. A longer shot stays at 124. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count.

`KSamplerSelect` stays `lcm`. `ManualSigmas` stays `1.0, 0.972973, 0.923077, 0.8, 0.571429, 0.333333, 0.0`, six steps and a terminal zero. The mapping does not name steps or CFG. `BasicGuider` has no CFG input, and `ManualSigmas` has no step count. A step count or CFG set on the project or the shot is left off the graph, and the job note says so. `CreateVideo` stays at the template widgets: fps 24, the decoded audio connected, bit depth `auto`, color space `sRGB`, chroma subsampling `auto`, codec `none`. `SaveVideo` stays `video/Pika_H3_Flex_FL2VA`, format `auto`, codec `auto`. The graph decodes the audio latent and writes it into the mp4. The stitch keeps that audio when the file has an audio stream.

The mapping names `LoraLoaderModelOnly` node `16`, the Pika H3 Flex LoRA's MODEL output. A LoRA list on the shot or the project is inserted after that output, so it runs after the Pika LoRA. Sparse attention set to spark inserts `BlockSparseAttention` method `spark-attn` after that same output, and after the user LoRA chain. The Pika LoRA stays on the diffusion loader. Star Dust ships no extra LoRA file.

The low-memory preset fits the still inside 864×480, the shipped graph's 0.4 megapixel 16:9 size, and caps the length at 22 frames (just under one second). The same weights are still loaded on that preset. It does not unload the Pika LoRA.

The Pika H3 Flex LoRA and the MiniMax H3 weights are under the [MiniMax H3 Community License Agreement](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE), not MIT. The agreement's license date is August 2, 2026. The grant is limited to the Applicable Territory. The European Union, the United Kingdom, the Republic of Korea, and the United States are excluded unless MiniMax grants a separate license. Commercial products and services that generate more than 20 million US dollars in yearly revenue need prior written authorization from MiniMax. The agreement's additional note says the Qwen3-VL-32B encoder is Apache 2.0. Star Dust ships no weights. The graph JSON stays under this project's MIT license.

### DWD UltraFrame image-to-video

`examples/workflows/dwd-ultraframe-i2v.api.json` and `examples/workflows/dwd-ultraframe-i2v.map.json` are an API copy of [example_workflows/03_DWD_UltraFrame_I2V_StartFrame_2plus1_3plus1.json](https://github.com/Relic-Studios/ComfyUI-DWD-UltraFrame/blob/fb340e31d01a666a9c3d3fecbd4ebe8d23bd81e6/example_workflows/03_DWD_UltraFrame_I2V_StartFrame_2plus1_3plus1.json) from [ComfyUI-DWD-UltraFrame](https://github.com/Relic-Studios/ComfyUI-DWD-UltraFrame) tag `v1.2.2` (commit `fb340e31d01a666a9c3d3fecbd4ebe8d23bd81e6`). That file is the UI save, with a `nodes` array. This copy is the API export. Copy both files into `data/workflows/` and pick `custom:dwd-ultraframe-i2v`.

This is Relic Studios' DWD UltraFrame adapter on stock MiniMax H3 Ref2VA. The [6 Dec 2026 ComfyUI Wiki note](https://comfyui-wiki.com/en/news/2026-12-06-dwd-ultraframe) and the pack README describe a 2.55 GiB LoRA that distills Ref2VA to `2+1` (two low-res steps plus one high-res step) or `3+1`, and that decodes 1080p and 2K from the adapter head. Image-to-video still loads the video VAE to encode the start frame. The 5B video decode is what this graph skips. The shipped MiniMax H3 graph stays the 20-step FL2VA render. The custom nodes are `DWDUltraFrameLoader`, `DWDUltraFrameConfig`, `DWDUltraFramePromptHelper`, and `DWDUltraFrameDecode`. The rest are ComfyUI core: `UNETLoader`, `CLIPLoader` with type `minimax`, two `VAELoader` nodes, `LatentUpscaleModelLoader`, two `LoadImage` nodes, two `ImageScale` nodes, two `MiniMaxH3ImageToVideo` nodes, `KSamplerSelect` (`euler`), two `RandomNoise` nodes, two `BasicGuider` nodes, two `SamplerCustomAdvanced` nodes, `MiniMaxH3LatentUpscaleWithModel`, `VAEDecodeAudio`, `CreateVideo`, and `SaveVideo`. Star Dust does not install custom nodes and does not download weights.

The source file's `MarkdownNote` is left out. The I2V workflow leaves `last_frame` unconnected. This copy adds the last-frame `LoadImage` from the pack's first-to-last workflow, and wires `last_frame` on both stages. The official first-to-last workflow also scales that last frame to the low-res and high-res canvases. This copy reads the last-frame `LoadImage` directly, because a shot with no end still has to drop that LoadImage and the wires that read it. `MiniMaxH3ImageToVideo` crops a last frame onto the canvas. The start frame still goes through the two `ImageScale` nodes. The source images are `start_frame.png` and, on the first-to-last file, `end_frame.png`. This copy uses `star-dust-start.png` and `star-dust-end.png`.

`DWDUltraFrameLoader` in the source workflow sets `auto_download_if_missing` to true. This copy sets it to false, so a missing adapter fails instead of downloading. Strength stays 1. Video shift stays 12. Audio shift stays 6. Sparse attention on the loader stays enabled, dense blocks `0, 1`, tau 1.0, start 0.0, preset `Fast Sparse (dense 0,1 | tau 1.0 — Fastest)`. `DWDUltraFrameConfig` stays `2+1 Fast (3 steps — Recommended)`, Portrait 2K (`1440x2560 <- 768x1344`), 124 frames, snap on. The mapping does not name steps or CFG. A step count or CFG set on the project or the shot is left off the graph, and the job note says so. `BasicGuider` has no CFG input, and the step count is the setup node's mode.

ComfyUI-DWD-UltraFrame's README requires ComfyUI 0.46 or later. From the ComfyUI `custom_nodes` directory:

```bash
git clone https://github.com/Relic-Studios/ComfyUI-DWD-UltraFrame
```

Or `comfy node install comfyui-dwd-ultraframe`. Restart ComfyUI after that.

The I2V workflow loads the int8 Ref2VA trunk, the int8 text encoder, the fp16 video VAE used only to encode the start frame, the fp32 audio VAE, the LMS latent upscaler, and the UltraFrame adapter:

```
ComfyUI/models/diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors
ComfyUI/models/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors
ComfyUI/models/vae/minimax_h3_video_vae_fp16.safetensors
ComfyUI/models/vae/minimax_h3_audio_vae_fp32.safetensors
ComfyUI/models/latent_upscale_models/h3_upscaler_lms_v0.1.safetensors
ComfyUI/models/loras/DWD_Ultraframe.safetensors
```

The pack README lists `qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors` for 24 GB cards. This copy keeps the I2V workflow's int8 text encoder. The wiki note says 24 GB is the floor and that those numbers use the NVFP4 encoder. Star Dust did not measure VRAM.

```bash
npm run comfy:check -- --url http://127.0.0.1:8188 --workflow custom:dwd-ultraframe-i2v
```

The check names an UltraFrame node class that `/object_info` does not list, and says to clone ComfyUI-DWD-UltraFrame into `ComfyUI/custom_nodes`. A missing core node, such as `MiniMaxH3LatentUpscaleWithModel` or `MiniMaxH3ImageToVideo`, still says to update ComfyUI. The check names a weight filename the loader's list does not include, including `DWD_Ultraframe.safetensors` in `models/loras`. The check does not install the nodes and does not download the files.

The mapping writes the start image on the first-frame `LoadImage`. It writes the prompt on `DWDUltraFramePromptHelper` `detailed_description`. The helper still adds the export's summary, soundscape, and music around that text. Star Dust replaces the detailed description with the shot prompt. It writes the seed on stage-1 `RandomNoise` `noise_seed`. The export's stage-1 seed is 2004. Stage-2 stays 2005, the source workflow's seed+1. `endImage` is optional. A shot with an end still writes that file on the last-frame `LoadImage`, and `last_frame` stays connected on both stages. A shot with no end still leaves that LoadImage out of the prompt and drops `last_frame`. The first frame stays, and the shot still runs. This is not a character lock. Identity can still drift.

The mapping writes `frames` on `DWDUltraFrameConfig`, at 24 fps, rule `17n+5`, at least 22 frames, capped at 124. 124 frames is about five seconds, the I2V workflow default and the cap on the other MiniMax H3 examples. The setup node itself allows up to 362. One second becomes 39 frames. Four seconds become 107. Five seconds become 124. A longer shot stays at 124. The mapping does not write width or height. Both stages, both start-frame scales, and the latent upscaler read those sizes from `DWDUltraFrameConfig`, and the mapping writes one size pair. The canvas stays the Portrait 2K preset. `fps` on `CreateVideo` stays 24. The mapping's `fps` only turns shot seconds into a frame count.

The mapping names `DWDUltraFrameLoader` node `3`, the adapter's MODEL output. A LoRA list on the shot or the project is inserted after that output, so it runs after the UltraFrame adapter. Sparse attention set to spark inserts `BlockSparseAttention` method `spark-attn` after that same output, and after the user LoRA chain. The UltraFrame adapter stays on the diffusion loader. The loader already applies its own Sol-Attn patch. Spark still inserts the core node because this graph has no `BlockSparseAttention` node. Star Dust ships no extra LoRA file.

The low-memory preset caps the length at 22 frames, the setup node's minimum. It does not change the Portrait 2K canvas, and it does not unload the adapter.

ComfyUI-DWD-UltraFrame's README states the pack is GNU AGPL-3.0-or-later. The MiniMax H3 weights are under the [MiniMax H3 Community License Agreement](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE), not MIT. The agreement's license date is August 2, 2026. The grant is limited to the Applicable Territory. The European Union, the United Kingdom, the Republic of Korea, and the United States are excluded unless MiniMax grants a separate license. Commercial products and services that generate more than 20 million US dollars in yearly revenue need prior written authorization from MiniMax. Star Dust ships no weights. The graph JSON stays under this project's MIT license.

A bad mapping is refused in full. A wrong node id, a missing input, a wired input, and a bad length rule are all reported together. Star Dust does not run part of a broken mapping. An input that is already connected to another node is an error, because Star Dust writes a value and does not rewire the graph. An optional end image is the exception for a shot that has no end still: that LoadImage and the wire that reads it are left out of the prompt. The rest of the graph is not rewired.

The id shows up next to the shipped graphs in Providers, on the project, and on a shot. A shot list stores `custom:<slug>`. Shipped graphs in that file stay their titles. If the files have been removed, the shot fails and names the slug. It does not fall back to SVD or to another shipped graph.

The same readiness check runs: missing node classes, model filenames already in the export, a required input the graph omits, and a combo value that is not in the server's list. `COMFYUI_AUTH_HEADER` is sent the same way and is not stored.

## After a clip finishes

When a clip file is written, on Mock, fal, Replicate, or ComfyUI, Star Dust reads it with ffmpeg `signalstats`. A frame counts as flat black only when it is a flat field at black level: average luma at most 18 and brightest luma at most 20. Limited-range black sits at 16. A dark picture with any highlight does not count. Three cases are flagged:

- **All or nearly all black.** The clip is flagged when at least 95% of frames are flat black. A one-second fade on a four-second shot is about 25% and is not flagged.
- **A long flat-black run.** The same flat-black frame, in a row. The bar is the smaller of 0.5 seconds and 12 frames, at this clip's frame rate. At 24 fps those are both 12 frames. At a lower rate, 0.5 seconds is the shorter bar. At a higher rate, 12 frames is the shorter bar. A clip shorter than that bar stays on the 95% check. A run at the start is a black opening. A run of that length at the end, or in the middle, is flagged the same way. The note states the length in seconds and in frames. A fade from black of 0.5 seconds or less is not a flat field for that whole time, so it is not flagged. A one-second fade-in on a dark scene with a highlight is not flat black, so it is not flagged.
- **No motion.** `YDIF` is the mean absolute luma change from the previous frame. The first frame is ignored. With at least 4 frames, the clip is flagged when the mean of the rest is at most 0.02 and the largest jump is at most 0.04. That is encoder noise on a still. A slow pan of the Harbor still measured about 0.06 mean and 0.4 max, so it is not flagged.

A file ffmpeg cannot read is not flagged, and the render still counts as finished. The note does not promise picture quality, a character lock, or lip-sync.

The shot and the job show the note in plain language. Export stitch names the clip and leaves it out. **Include in the stitch anyway** puts that clip in the next stitch. Render the shot again to make a new take. On a chained hard cut, start-frame trim can drop 0–4 frames at the start of the next clip (the default is 1). Star Dust does not trim a black run for you, and that trim does not remove a longer opening. `npm run render:shotlist` prints the same note and leaves the clip out. It exits non-zero in that case. `--include-flagged` puts the clip in the mp4.

For a ComfyUI clip that is all black, nearly all black, or that does not move, the note lists four reported causes of an all-black Wan clip, in this order: `--use-sage-attention` or `--fast fp16_accumulation`; an fp16 VAE (`--fp32-vae`); the VAE file paired with the wrong Wan model (`wan2.2_vae` for 5B, `wan_2.1_vae` for 14B); and VAE Decode (Tiled) on Wan. That list is not a promise that one of them is this clip. A black opening does not use that list.

A black opening on ComfyUI LTX-2.3 or LTX-2.5 adds one sentence. ComfyUI 0.44.x has a reported LTX image-to-video regression: the first frames can be black, then the picture looks normal (Comfy-Org/ComfyUI issue 17618). The note names that as one possible cause, not a certainty. Mock, fal, Replicate, and the other ComfyUI graphs get the same run check without that sentence. The shipped LTX graphs use `LTXVImgToVideoInplace` and `LTXVAddGuide`. The check does not know whether that regression is this file.

Mock clips are inspected too. When `CI` is `true` or `1`, a Mock clip is not flagged, so the Mock suite stays green. That includes a flat-color Ken Burns, which would otherwise look like a still.

**Upscale finished clip (ComfyUI).** On a finished take, Upscale finished clip sends that mp4 to a ComfyUI server and saves a new take next to it. The original file stays. The button is on the shot card. `POST /api/projects/<id>/shots/<shotId>/upscale` is the same action, and the MCP tool `upscale_clip` calls it. It works for a clip from Mock, fal, Replicate, or ComfyUI, as long as a ComfyUI server is configured. It does not spend hosted credits. A clip that came from fal or Replicate is not charged again for this pass.

The graph uses core nodes only. It uploads the clip the same way a still is uploaded, then `LoadVideo` and `GetVideoComponents`. The default method is an upscale model: `UpscaleModelLoader` and `ImageUpscaleWithModel` upscale the frames with the file you name. That file lives in `ComfyUI/models/upscale_models`. An optional size of x1.5 or x2 resizes the result to that multiple of the source clip. Leave the size on model size and the frames stay at the upscale model's own size. The other method is built-in RAVU 2x: `ImageUpscaleRAVU` doubles both sides, with radius 2, 3, or 4 (default 3). No weight file is downloaded. x2 keeps that doubled size. x1.5 scales the doubled frames down with the same `ImageScale` step the model path uses, so the output size matches x1.5 on the model path. Deflicker is on unless you turn it off. `VideoDeflicker` follows the original frames, scaled to the same size, as its guide. `OpticalFlowLoader` loads `raft_large.pth`. `CreateVideo` keeps the source frame rate and audio, and `SaveVideo` writes the file. The shot shows the same ComfyUI phase line as a render while it runs. The same black-frame and no-motion checks run on the new take.

`ImageUpscaleRAVU` is a core node added after ComfyUI v0.50.0 (Comfy-Org/ComfyUI PR #18674, merged 25 Dec 2026). A v0.50.0 server has no such node. The readiness check says so and names the update. Use ComfyUI master or the next release after v0.50.0. The RAVU code in ComfyUI is LGPL-3.0-or-later. It is part of ComfyUI. Star Dust does not vendor it.

It sharpens and enlarges. It does not fix a face, a character, or motion, and it does not regenerate the clip. The upscale model and the deflicker pass run on the GPU ComfyUI is using. A long clip, or a 4x model left at its own size, takes longer and uses more VRAM than the stitch's ffmpeg steps. Star Dust did not measure a VRAM figure. If ComfyUI runs out of memory, the job fails and the original take is unchanged.

`VideoDeflicker` is a core node added in ComfyUI v0.46.0 (18 Nov 2026). An older server has no such node. The readiness check says so and names the update. Turn deflicker off to run the upscale without it. `npm run comfy:check -- --url http://127.0.0.1:8188 --workflow upscale --upscale-model your-file.safetensors` reports a missing node, a missing upscale model, a missing `raft_large.pth`, and a combo value that is not in the server's list. `--deflicker-off` checks the graph without `VideoDeflicker`. `--upscale-method ravu` checks the RAVU graph and does not need `--upscale-model`. `--ravu-radius` is 2, 3, or 4.

```
ComfyUI/models/upscale_models/<the file name ComfyUI lists>
ComfyUI/models/optical_flow/raft_large.pth
```

ComfyUI's Video Upscale (GAN x4) blueprint names `RealESRGAN_x4plus.safetensors` as one example file. The Real-ESRGAN project is BSD 3-Clause (Copyright 2021, Xintao Wang, [xinntao/Real-ESRGAN](https://github.com/xinntao/Real-ESRGAN)). Star Dust does not ship that file and does not download it. Any upscale model ComfyUI lists can be chosen. Read that file's own licence. `OpticalFlowLoader` in ComfyUI v0.46.0 says only torchvision's `raft_large.pth` is supported. Those weights were ported from [princeton-vl/RAFT](https://github.com/princeton-vl/RAFT), which is BSD 3-Clause (Copyright 2020, princeton-vl). Star Dust does not ship or download that file either.

The stitch uses the new take unless the shot is approved. Export for edit keeps the original takes on disk and writes the take it used. When that take was upscaled, the manifest records the method, the model or the RAVU label, the RAVU radius when that method was used, the size factor, whether deflicker was on, the strength, direction, and threshold sent to `VideoDeflicker`, and which earlier take it came from.

## Multi-shot continuity

People making anything longer than one clip usually save the last frame of clip N and feed it in as the start image of clip N+1, then fight a seam at the join.

**Start from previous shot's last frame** does that inside the shot list. When the option is on and the previous shot has a finished take, ffmpeg extracts a frame near the end of that clip and the next take uses it. The default is the last frame. You can step back up to 12 frames when that last frame is soft or blurred. The still is stored like any other image. Your original still stays on the shot. Turn the option off and the next render uses that still again. If the previous shot is not rendered yet, this shot waits behind it when that take is already queued, or it tells you to render the previous shot first. It does not silently use your still. Mock, fal, Replicate, and ComfyUI all go through the same step. Preview cut does not: it is camera motion on your stills.

**Joins** are a hard cut (the default, same as before) or a crossfade. The length is 0.25, 0.5, 0.75, or 1 second, or 0–24 frames (default 4). Frames never run longer than 1 second. Set it on the project, or override the join that leads into one shot. The shot list shows the joined length. Crossfades shorten that total by the overlap.

**Even out colour between shots** is off unless you turn it on, on the project or on the join that leads into one shot. The reference is the first shot included in that stitch. Each later shot that is on is matched to it at stitch time with one Reinhard transfer in CIE LAB: the mean and standard deviation of the whole clip, then one grade on every frame, so the picture does not flicker. ffmpeg only, including on Mock, with no GPU and no API key. It evens overall colour and brightness only. It does not fix a character, a face, or an outfit. Export for edit still has the original takes. The stitch card and the manifest say what was applied.

A shot can be turned off with **Include in the stitch**. Export stitch then names that shot, and any shot that has no rendered clip, and leaves them out of the mp4. They do not vanish from the join with no warning.

**Start-frame trim.** When the next shot started from the previous shot's exact last frame, a hard cut can trim 0–4 frames from the start of that next clip. The default is 1, which drops the repeated frame. 2, 3, or 4 also trims the early frames a model often re-enacts, which softens that freeze at the seam. Set it on the project, or override one shot (inherit, or 0–4). Trim 0 keeps every frame.

The trim applies only on a hard cut, only when the shot started from the previous shot's last frame, and only when that still is the exact last frame (offset 0). A crossfade does not trim. A shot that is not chained does not trim. Stepping back 1–12 frames uses a different still, so that join trims nothing and the previous take is left whole. The trim never deletes the whole clip.

This softens a re-enacted freeze at the seam. Identity and details can still drift. It is not a character lock, and it does not keep identity continuous. Star Dust does not lip-sync and does not turn the shot list into a long film.

**Out of date.** If you render a shot again, retake it, or pick a different take, every later shot that still chains from that take was built from a frame that is no longer in the cut. The studio marks those shots out of date: the previous shot's take changed since this one was rendered. Render all renders them again, including shots further down that same unbroken chain, and leaves the shots before the change and any unchained shot as they are. Retake does that for the shot you chose and the chain after it, and leaves the earlier takes on disk. Older projects do not need a migration. The mark is computed from the take the stitch already uses and the frame the chained shot was rendered from. An approved take stops that walk: only the unapproved shots between approved takes are marked out of date.

**Approve take.** Approve keeps the take you picked. Render all, Retake, and out-of-date updates do not render that shot again, and the stitch uses it. If you edit that shot's prompt or image, Star Dust says the approved take no longer matches this shot and waits for you to re-render it. This does not lock a character, lip-sync, or build a long film.

**Seed.** Each shot has its own seed. You can type a number and pin it. While it is pinned, Retake and Retake all keep that number. The seed is shown on the shot card, on the contact sheet, in the stitch manifest, and in the Export for edit manifest. Mock records the seed and still builds the clip with ffmpeg; it does not redraw the picture from the seed. fal and Replicate are sent the seed and may ignore it. The shipped ComfyUI graphs write it into the sampler. A graph edited outside Star Dust may ignore it. This does not lock a character.

**Lock take.** Lock keeps that take out of Retake, Try seeds, and Retake all. It is also left out of the cost estimate. Unlock puts it back in. This does not lock a character, lip-sync, or build a long film.

**Reuse.** The same content key loads the finished clip instead of rendering it. That avoids paying again for an unchanged shot. Mock records the seed and still builds the clip with ffmpeg; it does not invent a new picture from the seed. A different backend can still return different pixels for the same key. Reuse is not a character lock, and identity can still drift.

**Preview seam.** On a join, Preview seam builds a short mp4 of about the last 1.5 seconds of the previous take and the first 1.5 seconds of the next one. It uses the same hard cut, including the 0–4 start-frame trim (default 1, which drops the repeated frame), or the same crossfade, as Export stitch. When Smooth frame rate is on, it uses that same ffmpeg motion interpolation. A short window on CPU is the whole preview. Fast motion and thin edges can warp. It is not RIFE or FILM. It does not add detail, fix a character, or regenerate motion. ffmpeg only, so it works on Mock with no API key. It does not replace any take. It helps you spot the seam. It does not fix drift, lock a character, or guarantee continuity.

Chaining helps continuity of pose and framing. Identity and details still drift over many chained shots. Star Dust does not lock characters, does not lip-sync, and does not turn the shot list into a long film. One clip is still the unit.

**Chain depth** is the length of the unbroken run of "Start from previous shot's last frame" that ends on this shot. The option off is depth 0. Depth 1 means this shot is on and the previous shot is off, or this is the first shot, which cannot chain. Each earlier shot that also has the option on adds one. While the option is on, the studio shows that number on the shot.

Pose and framing may continue along that run. Identity and details usually drift after several chained shots, and the studio says so from chain depth 4. The practice is to reload this shot's original still instead of chaining further. Star Dust does not break the chain for you. **Use original still** turns the option off for that shot, so the next take uses the original still again. It does not delete the still or the extracted last frame.

Wan 2.2 TI2V-5B remains the low-VRAM ComfyUI path, with the ~8 GB VRAM note, and it does not take the end image. Wan 2.2 14B first-last frame is the optional heavier graph when a shot has an end still. It steers that one clip between the two stills. It is not a character lock, and identity can still drift. A shot with no end still fails instead of silently using TI2V-5B. MiniMax H3 is a separate shipped graph. It can take an end still, and a shot with no end still still runs. GGUF custom nodes are not shipped. FreeVideo is an optional example, [FreeVideo H3 image-to-video](#freevideo-h3-image-to-video), not a shipped graph.

### Shared style / character text

Last-frame chaining is one continuity lever. Shared wording is the other cheap one.

**Shared style / character text** is a single project field. Harbor dusk leaves it empty, so those sample prompts are sent alone and the dusk harbor mood stays in the shot text. When you set the field, every take and every preview job stores the effective prompt: that text, then a comma, then the shot prompt. A double comma or a dangling comma at the join is dropped. The shot prompt stays the action or scene. Star Dust does not copy the base into each shot.

This is the shared-base pattern people rebuild in ComfyUI (FunPack Prompt Combiner / Story Writer style): the same words in front of every shot. It is text only — not a character lock. Identity can still drift across shots. Together with last-frame chaining, a reel can share wording and a starting frame. Star Dust does not lock a face, lip-sync, or turn the shot list into a long film. One clip is still the unit.

Gallery: download one take, or download all takes as a zip. Preview clips stay out of that gallery. Jobs can be cancelled and retried.

## Reviewing a cut

Before you spend or share a cut, look at the contact sheet and read a mixed-pass note if one is there.

Every stitch writes a PNG contact sheet next to the mp4. One thumbnail per shot, in shot-list order. Each cell is labelled with the shot id, the take version (a preview clip says preview), the provider (mock, fal, Replicate, or ComfyUI), the seed, and the duration. Download it from the studio next to the mp4. Export for edit includes the same sheet as `contact-sheet.png`.

If the cut mixes free Mock or preview clips with takes from fal, Replicate, or ComfyUI, Export stitch stops and names those shots under MIXED PASSES. It also stops when a shot in the cut is out of date, and names that shot. You can stitch anyway or cancel. Mock is camera motion on the still. A preview clip is that same free path and is not a take. An out-of-date shot was rendered from a frame that is no longer the one in the cut. The stitch does not make those clips match, and it does not promise quality. It does not lock a character, lip-sync, or turn the shot list into a long film.

The free Mock path still writes the mp4 and the contact sheet with no API key.

## Local install

ffmpeg is required (`ffmpeg -version`).

```bash
npm install
cp .env.example .env.local   # only when you use fal or Replicate
npm run dev
```

Open [http://localhost:3000](http://localhost:3000).

```bash
npm run demo
```

`npm run demo` renders one mock mp4 from the sample still and exits 0. No API key.

```bash
npm run lint
npm run build
npm run test:providers
npm run test:mcp
```

`test:providers` checks the minor-content refusal (the image is not stored), missing-key failures, a ComfyUI stand-in that queues, polls, and downloads, take skipping, take selection in the stitch, an unknown cost when no rate is set, per-second, per-clip, per-megapixel, and per-1M-video-token estimates from the still size, duration, and 24 fps (an older rate with no unit stays per second; the shot list separates the total, remaining takes, and a retake of an existing clip; the budget cap uses that estimate) with no API key, a budget cap that blocks a paid Render all, Wan, Wan 14B first-last frame, LTX, and MiniMax H3 workflow injection against that stand-in (both stills when an end image is set; a clear refusal with no TI2V fallback when the Wan first-last graph has no end still; MiniMax H3 still runs when the end still is missing and connects `last_frame` when it is set), workflow selection, a custom graph (`custom:<slug>`, mapping errors reported together, frame snapping, size fitting, and injection against the stand-in, with no fallback when the files are gone), and the Vimoo-1.0-Lite TI2V Distilled example (the graph and mapping load, injection writes the still, prompt, 24 fps frame count, and 1280×720 size, steps and CFG stay unnamed, and a fixture names missing Vimoo nodes and weight files), and the PAN 2 int8 image-to-video example (the graph and mapping load, injection writes the still, prompt, seed, 24 fps frame count, and 1248×704 size, a step count and CFG are written on `KSampler`, the negative text stays, and a fixture names missing core nodes and weight files), and the FastPAN2 image-to-video example (the graph and mapping load, injection writes the still, the action text, the seed, the 24 fps frame count, and the 1248×800 size, the rewriter duration stays 5 seconds, a step count and CFG are written on `KSampler`, and a fixture names a missing `BlockSparseAttention` or `TextGenerateV2` and a missing weight file), and the DWD UltraFrame image-to-video example (the graph and mapping load, injection writes the still, the detailed description, the stage-1 seed, and the 24 fps frame count, an optional end still is sent or dropped, user LoRAs and spark insert after the adapter, and a fixture names a missing UltraFrame node, a missing adapter, and a missing weight file), and the HunyuanVideo 1.5 720p image-to-video example (the graph and mapping load, injection writes the still, prompt, seed, 24 fps frame count, and 1280×720 size, a step count and CFG are written on `BasicScheduler` and `CFGGuider`, the negative text stays, and a fixture names missing core nodes and weight files), remote-URL and auth-header failures, out-of-memory and missing node or model failures, and a local stitch. It also renders a 3-shot Mock project with last-frame chaining and a crossfade, with no API key, and checks that the mp4 duration matches the clips minus the fades. It checks that a chained hard cut trims the default 1 start frame, that a trim of 3 drops 3 frames, that trim 0 keeps every frame, that a crossfade, an unchained shot, and a stepped-back chain do not trim, that stepping back stays inside 0–12, and that an older drop-duplicate boolean migrates to 1 or 0. It checks that changing an upstream take marks the chained shots after it out of date, that Render all renders those shots again, and that an unchained shot and a shot before the change stay reused. It checks that an unchanged content key is reused with no new job, that Retake changes one seed and re-renders only that shot and the chained shots after it, and that Try 2–4 seeds keeps each candidate, shows no charge on Mock, and blocks a paid run above the typed rate. It checks that a seam preview is about the last 1.5 seconds plus the first 1.5 seconds, that a hard cut applies the same 0–4 start-frame trim (a trim of 1 and a trim of 3) and a crossfade does not, and that this mp4 renders with ffmpeg and no API key. It also checks chain depth for an unbroken last-frame run (0, 1, 3, and 5 or more) and that the depth note does not claim a lock or a fix. It also checks that a project style base is joined onto Mock take and preview prompts, that an empty style base leaves the shot prompt unchanged, and that a joined prompt which is sexual content involving a minor is refused before a job is queued. It also checks that Stripe and PayPal left unset stay on that same path, that a signed Stripe webhook and a mocked PayPal capture each grant a credit pack without calling those networks, that a low balance blocks a paid Render all, and that an unset license key still renders Mock. It also builds an edit-export zip with Mock and no API key, and checks the CMX3600 timecodes, the versioned filenames, and that API keys, auth headers, and environment values are absent. It stitches Mock clips with a generated test-tone music bed and a 2-cue SRT, and checks the duration, an audio stream, and that the captions were burned in. It also writes a contact sheet from a Mock stitch with no API key, and checks mixed-pass detection for a free clip joined with a real provider take and for an out-of-date shot. It checks that a shot can pin its own seed, that a locked take is skipped by Retake and Retake all and left out of the cost estimate, and that the seed is on the contact sheet, the stitch manifest, and the Export for edit manifest, with no API key. It also round-trips a shot list export and import, checks that a bad file lists every error and creates nothing, refuses a minor-sexual prompt on import before anything is stored, and runs `npm run render:shotlist` on `examples/harbor-dusk.shotlist.zip` to an mp4 with no API key. It also stitches solid-colour Mock clips with Even out colour between shots on, checks that a later shot moves toward the first shot and that a boundary can keep its own colour, and runs `npm run render:shotlist -- examples/harbor-dusk.shotlist.zip --even-colour` to an mp4 with no API key. It builds a 16 fps clip with ffmpeg, stitches it with a 24 fps Mock clip with Smooth frame rate on, and checks that the duration matches the off case within a frame, the frame rate is the target, and the interpolated frames are not exact duplicates. With the option off, the stitch still duplicates frames. It runs `npm run render:shotlist -- examples/harbor-dusk.shotlist.zip --smooth-fps` to an mp4 with no API key. It checks Preflight on that Harbor still (960×540 against Mock's 1280×720) and that those notes do not block the Mock render. It checks ComfyUI readiness against fixture `/object_info` JSON, with no live ComfyUI server and no API key, including `npm run comfy:check`, and a Wan VAE filename that does not match the 5B or 14B model. It also adds shots from a batch of stills and checks file-name order, a shared prompt and duration, a rejected type, an empty file, a file over 12 MB, a request over 40 stills that stores nothing, a missing project, and that nothing is queued. It checks ComfyUI LoRA lists: validation, injection on each shipped graph (both Wan 14B stages, an empty list leaves the graph unchanged), injection on a custom graph whose mapping names a model output, an unchanged custom graph when the mapping does not, an empty shot list that loads none, a bad model node id, a missing file in a fixture, and a shot-list round trip. It checks sampler overrides: validation from 1 to 100 steps and 0 to 30 CFG, shot-over-project precedence, graph patching for each shipped graph including the Wan 14B proportional split, a custom mapping, a shot-list round trip, and that Mock, fal, and Replicate keep the values without sending them. It builds a black clip, a frozen clip, a black opening, a short fade from black, and a dark scene with a highlight with ffmpeg, checks that the black clip, the frozen clip, and the black opening are flagged and left out of the stitch until included, and checks that a slow pan, a dark moving shot, the short fade, and the dark scene with a highlight are not flagged. Mock clips are not flagged when `CI` is set. It also builds the upscale graph for the model path and for RAVU 2x, checks it against fixture `/object_info` JSON including a server without `VideoDeflicker` (ComfyUI before v0.46.0), a server without `ImageUpscaleRAVU` (ComfyUI v0.50.0), and the same server with deflicker off, and upscales a finished Mock clip through a ComfyUI stand-in. The original take stays, the new take is inspected, the edit manifest records the upscale settings, and hosted credits are not spent. It does not call fal, Replicate, Stripe, PayPal, or a real ComfyUI server. `npm run test:mcp` checks the coding-agent tools against a fake HTTP API, including optional `loras`, `steps`, and `cfg` on `create_project` and `add_shot`, `add_shots` for a list of stills, and `upscale_clip`. No network and no GPU.

## Use from a coding agent (MCP)

A coding agent can drive a studio that is already running. The agent talks to a small MCP server, and that server calls the same HTTP API as the web UI. Credit checks, safety checks, the licence gate, and provider config stay on the studio. The MCP server does not add credits and does not call Stripe or PayPal.

Start the studio first (`npm run dev`, or `docker compose up`). Then, from this repo:

```bash
npm run mcp
```

That is `npx tsx scripts/mcp-server.ts`. It speaks MCP on stdin and stdout. `STAR_DUST_URL` is the studio origin. The default is `http://localhost:3000`.

Claude Code reads `.mcp.json` in this repo. Cursor reads `.cursor/mcp.json`. Use the same entry in either file. The working directory is this repo, so `npx tsx` finds the script.

```json
{
  "mcpServers": {
    "star-dust": {
      "command": "npx",
      "args": ["tsx", "scripts/mcp-server.ts"],
      "env": {
        "STAR_DUST_URL": "http://localhost:3000"
      }
    }
  }
}
```

The tools list providers and the ComfyUI readiness check, create a project, add a shot from a local still or an image URL, add one shot per still from a list of files or URLs, start a render, read job progress, copy the finished mp4, export the shot list zip, and upscale a finished take with `upscale_clip`. `add_shots` takes up to 40 stills. Leave the prompt out and each shot uses the file name. A file the server rejects is named. The tool does not start a render. `create_project` and `add_shot` accept optional `steps` (a whole number from 1 to 100) and `cfg` (a number from 0 to 30). Omit one to leave it unset. They also accept `sparseAttention` (`off` or `spark`) and `stepCache` (`off` or `forecast`). Omit one and the project stays off; a shot inherits. `add_shot` accepts `generatedAudio`. It is stored on the shot. LTX-2.3 and LTX-2.5 use it. Omit it to inherit the project, which defaults to on. `false` saves a silent mp4. SVD, Wan, and `custom:<slug>` ignore it. A graph that is not ready, a missing key, and a low credit balance come back as errors the agent can read. Mock needs no key.

## Safety

Star Dust refuses sexual content involving a minor before a job is queued and does not store that image.

## Hosted credits / self-hosted pack

Docker, Mock, the shot list, preview cut, and the stitch are the free studio. They need no account, no Stripe key, no PayPal key, and no license key. `npm run demo` stays offline.

**Hosted credits** are one-time packs, not a subscription. There is one balance for this installation, stored in the local SQLite file, not a per-person account. Stripe and PayPal add to that same balance. Either can be set alone, or both.

Stripe turns on with `STRIPE_SECRET_KEY` and a one-time price id. Use `STRIPE_PRICE_CREDITS` (credits come from `STRIPE_CREDITS_AMOUNT`, or 100 if that is empty) or a named pair such as `STRIPE_PRICE_CREDITS_STUDIO` and `STRIPE_CREDITS_STUDIO`. The webhook adds credits after Stripe reports the payment as paid. The same Checkout session cannot add credits twice.

PayPal turns on with `PAYPAL_CLIENT_ID`, `PAYPAL_CLIENT_SECRET`, and `PAYPAL_PACK_AMOUNT`. `PAYPAL_MODE` is `sandbox` or `live`; empty means sandbox. Credits for that amount come from `PAYPAL_CREDITS_AMOUNT`, then the matching Stripe pack size, then 100. A named pack uses `PAYPAL_PACK_AMOUNT_STUDIO` and `PAYPAL_CREDITS_STUDIO`. Checkout is a PayPal order with intent `CAPTURE`. The server captures it when the buyer returns, and `PAYMENT.CAPTURE.COMPLETED` can confirm the same order when `PAYPAL_WEBHOOK_ID` is set. The same PayPal order cannot add credits twice.

A paid fal or Replicate **Render all** estimates one credit per second (override with `STAR_DUST_CREDITS_PER_SECOND`) and is blocked when the balance is lower. Credits are spent when those jobs are queued. A single shot and a retry use the same balance, so they cannot skip it. The operator's `FAL_KEY` or `REPLICATE_API_TOKEN` still has to be in the environment. Mock, ComfyUI, preview cut, and stitch do not spend credits. If Stripe and PayPal are both unset, the pay buttons stay hidden and Render all behaves as before: your own key, your own rate in the billing unit you picked, and the optional budget cap.

**Self-hosted pack** is optional and does not gate that core. Set `STAR_DUST_LICENSE_KEY` to unlock a local worker plan (`workflows/pack-hold.json`, `npx tsx scripts/pack-worker.ts <projectId>`, and `GET /api/projects/<id>/pack-worker`). Any non-empty value unlocks it. The key is read from the environment only. Star Dust does not call a license server, so an air-gapped Mock render still runs when the key is unset. Without the key, Mock, fal, Replicate, ComfyUI, and the shipped SVD, Wan TI2V-5B, Wan 14B first-last frame, LTX-2.3, LTX-2.5, and MiniMax H3 graphs stay available.

## Layout

```
scripts/mcp-server.ts    stdio MCP server for coding agents. Calls the HTTP API.
src/app/                 studio UI and API
src/lib/storage.ts       SQLite (data/star-dust.sqlite), including the optional credit ledger
src/lib/credits.ts       hosted credit balance, off unless Stripe or PayPal packs are set
src/lib/paypal-billing.ts  PayPal order capture for that same balance
src/lib/pack.ts          optional self-hosted pack (local license check)
src/lib/providers/       mock, fal, Replicate, ComfyUI
src/lib/edit-export.ts   zip of versioned takes, a CMX3600 EDL, a per-take manifest, and a contact sheet
src/lib/shotlist.ts      portable shot list, schema stardust.shotlist/1
src/lib/preflight.ts     advisory still, prompt, and chain notes before a render
src/lib/clip-check.ts    after a clip finishes, ffmpeg flags a black or frozen file
src/lib/colour-match.ts  whole-clip CIE LAB match at stitch time, ffmpeg only, off by default
src/lib/conform.ts       one frame rate and size; Smooth frame rate is optional ffmpeg minterpolate, off by default
src/lib/comfy-readiness.ts  ComfyUI node, model-file, and required-input check before a shot is queued
fixtures/comfyui/        object_info fixtures for that check. No live server.
docs/shotlist-schema.md  fields in that file
examples/                Harbor dusk shot list, and examples/workflows for custom ComfyUI graphs (Wan 2.2 TI2V-5B, Vimoo-1.0-Lite TI2V Distilled, PAN 2 int8 image-to-video, FastPAN2 image-to-video, HunyuanVideo 1.5 720p image-to-video, MiniMax H3 Steppe image-to-video, Pika H3 Flex first-last image-to-video, DWD UltraFrame image-to-video)
src/lib/contact-sheet.ts ffmpeg contact sheet for a stitch and for that zip
src/lib/mixed-pass.ts    names free clips and out-of-date shots before a stitch
workflows/               shipped ComfyUI graphs (SVD, Wan 2.2 TI2V-5B, Wan 2.2 14B FLF2V, LTX-2.3, LTX-2.5, MiniMax H3) and the optional pack plan
data/workflows/          your own ComfyUI API graph and its mapping (not in git)
samples/                 Harbor dusk still and shot list
```
