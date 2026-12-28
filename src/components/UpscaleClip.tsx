"use client";

import { useState } from "react";
import { UPSCALE_HONESTY } from "@/lib/upscale-graph";

/**
 * Opt-in post-pass on a finished take.
 * The original clip stays. ComfyUI does the upscale. Hosted credits are not spent.
 */
export function UpscaleClip({
  projectId,
  shotId,
  enabled,
  onDone,
}: {
  projectId: string;
  shotId: string;
  enabled: boolean;
  onDone: () => Promise<void> | void;
}) {
  const [method, setMethod] = useState<"model" | "ravu">("model");
  const [model, setModel] = useState("");
  const [radius, setRadius] = useState<"2" | "3" | "4">("3");
  const [factor, setFactor] = useState<"" | "1.5" | "2">("");
  const [deflicker, setDeflicker] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ravu = method === "ravu";

  async function onUpscale() {
    const name = model.trim();
    if (!ravu && !name) {
      setError("Type the upscale model file name ComfyUI lists.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/projects/${projectId}/shots/${shotId}/upscale`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          method,
          ...(ravu ? { radius: Number(radius) } : { model: name }),
          ...(factor ? { factor } : ravu ? { factor: "2" } : {}),
          deflicker,
        }),
      });
      const data = (await res.json()) as { error?: string; note?: string };
      if (!res.ok) throw new Error(data.error || "Could not upscale this clip");
      await onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not upscale this clip");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-3 space-y-2 rounded-lg border border-white/10 p-3">
      <p className="text-[11px] uppercase tracking-wide text-[var(--muted)]">Upscale finished clip (ComfyUI)</p>
      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted)]">
        <label className="flex items-center gap-2">
          Method
          <select
            className="input !w-auto !py-1"
            value={method}
            disabled={!enabled || busy}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "model" || value === "ravu") {
                setMethod(value);
                if (value === "ravu" && factor === "") setFactor("2");
              }
            }}
          >
            <option value="model">Upscale model</option>
            <option value="ravu">RAVU 2x</option>
          </select>
        </label>
        {ravu && (
          <label className="flex items-center gap-2">
            Radius
            <select
              className="input !w-auto !py-1"
              value={radius}
              disabled={!enabled || busy}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "2" || value === "3" || value === "4") setRadius(value);
              }}
            >
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="4">4</option>
            </select>
          </label>
        )}
      </div>
      {!ravu && (
        <label className="block text-[11px] leading-relaxed text-[var(--muted)]">
          Upscale model
          <input
            className="input mt-1"
            value={model}
            placeholder="the file ComfyUI lists, in models/upscale_models"
            disabled={!enabled || busy}
            onChange={(event) => setModel(event.target.value)}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted)]">
        <label className="flex items-center gap-2">
          Size
          <select
            className="input !w-auto !py-1"
            value={factor}
            disabled={!enabled || busy}
            onChange={(event) => {
              const value = event.target.value;
              if (value === "" || value === "1.5" || value === "2") setFactor(value);
            }}
          >
            {!ravu && <option value="">Model size</option>}
            <option value="1.5">x1.5</option>
            <option value="2">x2</option>
          </select>
        </label>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={deflicker}
            disabled={!enabled || busy}
            onChange={(event) => setDeflicker(event.target.checked)}
          />
          Deflicker
        </label>
        <button
          type="button"
          className="btn-ghost !px-3 !py-1.5"
          disabled={!enabled || busy || (!ravu && !model.trim())}
          onClick={() => void onUpscale()}
        >
          {busy ? "Upscaling…" : "Upscale finished clip"}
        </button>
      </div>
      <p className="text-[11px] leading-relaxed text-[var(--muted)]">{UPSCALE_HONESTY}</p>
      {ravu && (
        <p className="text-[11px] leading-relaxed text-[var(--muted)]">
          RAVU 2x is built into ComfyUI newer than v0.50.0. No upscale model file is needed. x1.5 scales the doubled frames down to 1.5 times the source.
        </p>
      )}
      {error && <p className="whitespace-pre-wrap text-xs leading-relaxed text-amber-100">{error}</p>}
    </div>
  );
}
