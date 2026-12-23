"use client";

import { useEffect, useState } from "react";
import { ComfyReadinessPanel } from "@/components/ComfyReadinessPanel";
import { ComfyWorkflowCards } from "@/components/ComfyWorkflowCards";
import type { ComfyServerCheck } from "@/lib/comfy-readiness";
import { graphBlurb } from "@/lib/comfy-graph-view";
import type { CustomGraphCard } from "@/lib/custom-workflow";
import { CAPABILITY, CLOUD_RISK_NOTE } from "@/lib/provider-info";
import {
  AppSettings,
  BillingUnit,
  ProviderId,
  StoredRate,
  StudioEnv,
  billingAmountOf,
  billingUnitLabel,
  billingUnitOf,
} from "@/lib/types";

type SettingsResponse = AppSettings & { env: StudioEnv; customWorkflows?: CustomGraphCard[] };

const EMPTY_ENV: StudioEnv = {
  hasFalKey: false,
  hasReplicateToken: false,
  comfyuiUrlFromEnv: false,
  comfyuiAuthConfigured: false,
  hostedCredits: false,
  stripeCredits: false,
  paypalCredits: false,
  creditBalance: null,
  creditPacks: [],
  paypalPacks: [],
  packUnlocked: false,
  packWorkflows: [],
};

const ORDER: ProviderId[] = ["mock", "fal", "replicate", "comfyui"];

const UNIT_OPTIONS: { id: BillingUnit; label: string }[] = [
  { id: "second", label: "Per second" },
  { id: "clip", label: "Per clip" },
  { id: "million-tokens", label: "Per 1M video tokens" },
  { id: "megapixel", label: "Per megapixel of video" },
];

function RateFields(props: {
  provider: "fal" | "replicate";
  model: string;
  rate: StoredRate | undefined;
  onDraft: (next: StoredRate | null) => void;
  onSave: (raw: string, unit: BillingUnit) => void;
}) {
  const title = props.provider === "fal" ? "fal" : "Replicate";
  const amount = billingAmountOf(props.rate);
  const storedUnit = billingUnitOf(props.rate);
  const [unit, setUnit] = useState<BillingUnit>(storedUnit);
  useEffect(() => {
    setUnit(storedUnit);
  }, [storedUnit, props.model]);
  const amountText = amount == null ? "" : String(amount);
  return (
    <div className="grid gap-3 sm:grid-cols-[1fr_16rem]">
      <div>
        <label className="label" htmlFor={`${props.provider}-rate`}>
          {title} rate
        </label>
        <input
          id={`${props.provider}-rate`}
          className="input"
          type="number"
          min={0}
          step="0.01"
          placeholder="Blank if unknown"
          value={amountText}
          onChange={(e) => {
            const raw = e.target.value.trim();
            if (raw === "") props.onDraft(null);
            else props.onDraft(unit === "second" ? Number(raw) : { amount: Number(raw), unit });
          }}
          onBlur={(e) => props.onSave(e.target.value, unit)}
        />
        <p className="mt-1 text-[11px] text-[var(--muted)]">
          For {props.model}. {billingUnitLabel(unit)}. Your number, not a vendor price.
        </p>
      </div>
      <div>
        <label className="label" htmlFor={`${props.provider}-unit`}>
          Billing unit
        </label>
        <select
          id={`${props.provider}-unit`}
          className="input"
          value={unit}
          onChange={(e) => {
            const next = e.target.value as BillingUnit;
            setUnit(next);
            if (amount == null) return;
            props.onDraft(next === "second" ? amount : { amount, unit: next });
            props.onSave(String(amount), next);
          }}
        >
          {UNIT_OPTIONS.map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [probeMsg, setProbeMsg] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<ComfyServerCheck | null>(null);
  const [checkingComfy, setCheckingComfy] = useState(false);
  const [creditNote, setCreditNote] = useState<string | null>(null);
  const [buying, setBuying] = useState<string | null>(null);

  useEffect(() => {
    void fetch("/api/settings")
      .then((res) => {
        if (!res.ok) throw new Error("load");
        return res.json();
      })
      .then(setSettings)
      .catch(() => setError("Could not load providers."));
  }, []);

  useEffect(() => {
    if (!settings?.env.hostedCredits) return;
    const flag = new URLSearchParams(window.location.search).get("credits");
    if (flag === "success") {
      setCreditNote(
        "Stripe accepted the payment. The balance updates when the webhook confirms it. Opening this page does not add credits."
      );
    } else if (flag === "paypal") {
      setCreditNote(
        "PayPal captured the payment. The balance on this page includes that pack. Opening this page again does not add credits."
      );
    } else if (flag === "paypal-error") {
      setCreditNote("PayPal did not capture the payment. No credits were added.");
    } else if (flag === "cancel") {
      setCreditNote("Checkout was cancelled. No credits were added.");
    }
  }, [settings?.env.hostedCredits]);

  async function save(patch: Record<string, unknown>) {
    setSaving(true);
    setMessage(null);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "save");
      setSettings((prev) =>
        prev
          ? { ...prev, ...data }
          : { ...data, env: data.env ?? EMPTY_ENV }
      );
      setMessage("Saved");
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function probe() {
    if (!settings) return;
    setCheckingComfy(true);
    setProbeMsg(null);
    setReadiness(null);
    try {
      const res = await fetch("/api/comfyui/readiness", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ workflow: settings.comfyuiWorkflow }),
      });
      const data = (await res.json()) as ComfyServerCheck & { error?: string };
      if (!res.ok || !data.workflows) {
        throw new Error(data.error || "Could not check ComfyUI.");
      }
      setReadiness(data);
    } catch (err) {
      setProbeMsg(err instanceof Error ? err.message : "Could not check ComfyUI.");
    } finally {
      setCheckingComfy(false);
    }
  }

  async function refreshBalance() {
    const res = await fetch("/api/settings");
    if (!res.ok) return;
    setSettings(await res.json());
  }

  async function buy(provider: "stripe" | "paypal", packId: string) {
    const key = `${provider}:${packId}`;
    setBuying(key);
    setMessage(null);
    try {
      const res = await fetch(
        provider === "paypal" ? "/api/credits/paypal/checkout" : "/api/credits/checkout",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ packId }),
        }
      );
      const data = await res.json();
      if (!res.ok || typeof data.url !== "string") {
        throw new Error(data.error || "Could not start checkout.");
      }
      window.location.href = data.url;
    } catch (err) {
      setMessage(err instanceof Error ? err.message : "Could not start checkout.");
      setBuying(null);
    }
  }

  function saveRate(provider: "fal" | "replicate", model: string, raw: string, unit: BillingUnit) {
    const trimmed = raw.trim();
    if (trimmed !== "" && (!Number.isFinite(Number(trimmed)) || Number(trimmed) < 0)) {
      setMessage("Rate must be a number that is zero or more.");
      return;
    }
    void save({
      rateUpdate: {
        provider,
        model,
        perSecond: trimmed === "" ? null : Number(trimmed),
        unit,
      },
    });
  }

  if (error) return <p className="text-sm text-rose-300">{error}</p>;
  if (!settings) return <p className="text-sm text-[var(--muted)]">Loading providers…</p>;

  const falRate = settings.rates.fal[settings.falModel];
  const replicateRate = settings.rates.replicate[settings.replicateModel];

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-semibold text-white">Providers</h1>
        <p className="mt-2 max-w-2xl text-sm text-[var(--muted)]">
          Mock is the default and needs no key. API keys live in{" "}
          <code className="text-violet-300">.env.local</code> only — never in
          this page and never in the database. Rates are plain settings you type
          yourself, in the billing unit you pick.
        </p>
      </div>

      <section className="grid gap-3 sm:grid-cols-2">
        {ORDER.map((id) => (
          <button
            key={id}
            type="button"
            onClick={() => save({ provider: id })}
            className={`rounded-2xl border p-4 text-left transition ${
              settings.provider === id
                ? "border-violet-500/60 bg-violet-500/10"
                : "border-[var(--border)] bg-[var(--panel)] hover:border-violet-500/30"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-white">{CAPABILITY[id].title}</span>
              {settings.provider === id && (
                <span className="text-[10px] uppercase tracking-wide text-violet-300">Active</span>
              )}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">{CAPABILITY[id].label}</p>
          </button>
        ))}
      </section>
      {message && <p className="text-xs text-emerald-300">{saving ? "Saving…" : message}</p>}

      <section className="panel space-y-3 p-6">
        <h2 className="text-sm font-semibold text-violet-200">Keys</h2>
        <ul className="space-y-2 text-sm">
          <li className="flex items-center justify-between rounded-lg bg-[var(--panel-2)] px-3 py-2">
            <code className="text-violet-300">FAL_KEY</code>
            <span className={settings.env.hasFalKey ? "text-emerald-300" : "text-rose-300"}>
              {settings.env.hasFalKey ? "Present" : "Missing"}
            </span>
          </li>
          <li className="flex items-center justify-between rounded-lg bg-[var(--panel-2)] px-3 py-2">
            <code className="text-violet-300">REPLICATE_API_TOKEN</code>
            <span className={settings.env.hasReplicateToken ? "text-emerald-300" : "text-rose-300"}>
              {settings.env.hasReplicateToken ? "Present" : "Missing"}
            </span>
          </li>
          <li className="flex items-center justify-between rounded-lg bg-[var(--panel-2)] px-3 py-2">
            <code className="text-violet-300">COMFYUI_BASE_URL</code>
            <span className={settings.env.comfyuiUrlFromEnv ? "text-emerald-300" : "text-[var(--muted)]"}>
              {settings.env.comfyuiUrlFromEnv ? "Set" : "Unset"}
            </span>
          </li>
          <li className="flex items-center justify-between rounded-lg bg-[var(--panel-2)] px-3 py-2">
            <code className="text-violet-300">COMFYUI_AUTH_HEADER</code>
            <span className={settings.env.comfyuiAuthConfigured ? "text-emerald-300" : "text-[var(--muted)]"}>
              {settings.env.comfyuiAuthConfigured ? "Present" : "Unset"}
            </span>
          </li>
        </ul>
        <p className="text-xs leading-relaxed text-[var(--muted)]">{CLOUD_RISK_NOTE}</p>
      </section>

      {settings.env.hostedCredits && (
        <section className="panel space-y-4 p-6">
          <h2 className="text-sm font-semibold text-violet-200">Hosted credits</h2>
          <p className="text-xs leading-relaxed text-[var(--muted)]">
            One-time credit packs for this installation. Not a subscription. Stripe
            and PayPal add to the same balance when each is configured. Mock,
            preview cut, and stitch do not spend credits. A paid fal or Replicate
            Render all does, and it is blocked when the balance is too low.
          </p>
          <p className="text-sm text-white">
            Balance:{" "}
            <span className="font-semibold">{settings.env.creditBalance ?? 0}</span> credits
          </p>
          {creditNote && <p className="text-xs text-amber-100">{creditNote}</p>}
          <div className="flex flex-wrap gap-2">
            {settings.env.stripeCredits &&
              settings.env.creditPacks.map((pack) => (
                <button
                  key={`stripe-${pack.id}`}
                  type="button"
                  className="btn-primary"
                  disabled={buying !== null}
                  onClick={() => void buy("stripe", pack.id)}
                >
                  {buying === `stripe:${pack.id}`
                    ? "Opening checkout…"
                    : `Buy ${pack.label} (${pack.credits} credits)`}
                </button>
              ))}
            {settings.env.paypalCredits &&
              settings.env.paypalPacks.map((pack) => (
                <button
                  key={`paypal-${pack.id}`}
                  type="button"
                  className="btn-primary"
                  disabled={buying !== null}
                  onClick={() => void buy("paypal", pack.id)}
                >
                  {buying === `paypal:${pack.id}`
                    ? "Opening PayPal…"
                    : `Buy ${pack.label} with PayPal (${pack.credits} credits, ${pack.amount} ${pack.currency})`}
                </button>
              ))}
            <button type="button" className="btn-ghost" onClick={() => void refreshBalance()}>
              Refresh balance
            </button>
          </div>
        </section>
      )}

      <section className="panel space-y-4 p-6">
        <h2 className="text-sm font-semibold text-violet-200">Your rates</h2>
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          Enter a rate for the fal or Replicate model you selected, and pick how
          that model bills: per second, per clip, per 1M video tokens, or per
          megapixel of video. Before a paid render, Star Dust estimates each shot
          from that shot&apos;s still size, its duration, and 24 fps. Per second
          uses the duration. Per clip counts one clip. Video tokens are width ×
          height × 24 × seconds ÷ 1024. Megapixels of video are width × height ×
          24 × seconds ÷ 1,000,000. An older rate with no unit stays per second.
          This is your own estimate, not a vendor quote. Star Dust has no vendor
          price table. Leave a rate blank and the cost stays unknown. An optional
          budget cap blocks a paid render whose estimate is over it.
        </p>
        <RateFields
          provider="fal"
          model={settings.falModel}
          rate={falRate}
          onDraft={(next) => {
            const rates = {
              fal: { ...settings.rates.fal },
              replicate: { ...settings.rates.replicate },
            };
            if (next == null) delete rates.fal[settings.falModel];
            else rates.fal[settings.falModel] = next;
            setSettings({ ...settings, rates });
          }}
          onSave={(raw, unit) => saveRate("fal", settings.falModel, raw, unit)}
        />
        <RateFields
          provider="replicate"
          model={settings.replicateModel}
          rate={replicateRate}
          onDraft={(next) => {
            const rates = {
              fal: { ...settings.rates.fal },
              replicate: { ...settings.rates.replicate },
            };
            if (next == null) delete rates.replicate[settings.replicateModel];
            else rates.replicate[settings.replicateModel] = next;
            setSettings({ ...settings, rates });
          }}
          onSave={(raw, unit) => saveRate("replicate", settings.replicateModel, raw, unit)}
        />
        <div>
          <label className="label" htmlFor="budget-cap">
            Budget cap, optional
          </label>
          <input
            id="budget-cap"
            className="input"
            type="number"
            min={0}
            step="0.01"
            placeholder="No cap"
            value={settings.budgetCap == null ? "" : String(settings.budgetCap)}
            onChange={(e) =>
              setSettings({
                ...settings,
                budgetCap: e.target.value.trim() === "" ? null : Number(e.target.value),
              })
            }
            onBlur={(e) => {
              const raw = e.target.value.trim();
              if (raw === "") {
                void save({ budgetCap: null });
                return;
              }
              const cap = Number(raw);
              if (!Number.isFinite(cap) || cap < 0) {
                setMessage("Budget cap must be a number that is zero or more.");
                return;
              }
              void save({ budgetCap: cap });
            }}
          />
        </div>
      </section>

      <section className="panel space-y-4 p-6">
        <h2 className="text-sm font-semibold text-violet-200">Model and server</h2>
        <p className="text-xs text-[var(--muted)]">
          The model name is shown again before a fal or Replicate job starts.
          Star Dust does not fetch a vendor price.
        </p>
        <div>
          <label className="label" htmlFor="fal-model">
            fal model
          </label>
          <input
            id="fal-model"
            className="input"
            value={settings.falModel}
            onChange={(e) => setSettings({ ...settings, falModel: e.target.value })}
            onBlur={() => save({ falModel: settings.falModel })}
          />
        </div>
        <div>
          <label className="label" htmlFor="replicate-model">
            Replicate model
          </label>
          <input
            id="replicate-model"
            className="input"
            value={settings.replicateModel}
            onChange={(e) => setSettings({ ...settings, replicateModel: e.target.value })}
            onBlur={() => save({ replicateModel: settings.replicateModel })}
          />
        </div>
        <div>
          <p className="label">ComfyUI workflow</p>
          <p className="mb-2 text-xs leading-relaxed text-[var(--muted)]">
            App default for projects and shots that do not pick their own. Memory
            lines are approximate guidance, not a benchmark from this app.
          </p>
          <ComfyWorkflowCards
            selected={settings.comfyuiWorkflow}
            custom={settings.customWorkflows ?? []}
            onSelect={(id) => {
              setReadiness(null);
              void save({ comfyuiWorkflow: id });
            }}
          />
          {graphBlurb(settings.comfyuiWorkflow, settings.customWorkflows ?? []).missing && (
            <p className="mt-3 text-xs leading-relaxed text-rose-100">
              {graphBlurb(settings.comfyuiWorkflow, settings.customWorkflows ?? []).goodAt}
            </p>
          )}
          <label className="mt-3 flex items-start gap-2 text-xs leading-relaxed text-[var(--muted)]">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={settings.comfyLowMemory}
              onChange={(e) => save({ comfyLowMemory: e.target.checked })}
            />
            <span>
              Low-memory preset for shots that do not override it. Each card above says what that
              means. For a custom graph it caps frames or size only when the mapping says so.
              Otherwise it does nothing.
            </span>
          </label>
        </div>
        <div>
          <label className="label" htmlFor="comfy-url">
            ComfyUI base URL
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="comfy-url"
              className="input"
              value={settings.comfyuiBaseUrl}
              disabled={settings.env.comfyuiUrlFromEnv}
              onChange={(e) => setSettings({ ...settings, comfyuiBaseUrl: e.target.value })}
              onBlur={() => save({ comfyuiBaseUrl: settings.comfyuiBaseUrl })}
            />
            <button
              type="button"
              className="btn-ghost shrink-0"
              disabled={checkingComfy}
              onClick={() => void probe()}
            >
              {checkingComfy ? "Checking…" : "Check server"}
            </button>
          </div>
          <p className="mt-2 text-xs leading-relaxed text-[var(--muted)]">
            {settings.env.comfyuiUrlFromEnv
              ? "COMFYUI_BASE_URL is set, so Check server uses that host. The value stays in the environment and is not shown here. The box above is saved but not used until the variable is unset."
              : "Saved for ComfyUI on this machine. To use another computer or a rented GPU, set COMFYUI_BASE_URL instead of pasting that host here."}{" "}
            {settings.env.comfyuiAuthConfigured
              ? "COMFYUI_AUTH_HEADER is present and is sent as Authorization. The value is not shown."
              : "Set COMFYUI_AUTH_HEADER if the server expects an Authorization value. It is not stored."}{" "}
            Star Dust posts <code>{graphBlurb(settings.comfyuiWorkflow, settings.customWorkflows ?? []).file}</code>, polls{" "}
            <code>/api/history</code>, and downloads the video. A down server, a missing model or node, or an
            out-of-memory error fails the job instead of leaving it running.
          </p>
          {probeMsg && <p className="mt-2 text-xs text-white">{probeMsg}</p>}
          {(readiness || checkingComfy) && (
            <ComfyReadinessPanel report={readiness} checking={checkingComfy} onRecheck={() => void probe()} />
          )}
        </div>
      </section>

      <section className="panel space-y-3 p-6">
        <h2 className="text-sm font-semibold text-violet-200">Self-hosted pack</h2>
        <p className="text-xs leading-relaxed text-[var(--muted)]">
          Optional. The MIT studio does not need a license. Set{" "}
          <code className="text-violet-300">STAR_DUST_LICENSE_KEY</code> in the
          environment to unlock a local worker plan. The key stays in the
          environment and is not sent anywhere.
          {settings.env.hostedCredits
            ? " Hosted credit packs are on for this process."
            : " Hosted credit packs stay hidden until Stripe or PayPal is configured."}
        </p>
        <p className="text-sm text-white">
          {settings.env.packUnlocked ? "Pack unlocked." : "Pack locked. Core providers still run."}
        </p>
        {settings.env.packUnlocked &&
          settings.env.packWorkflows.map((workflow) => (
            <p key={workflow.id} className="text-xs leading-relaxed text-[var(--muted)]">
              <span className="text-white">{workflow.title}.</span> {workflow.detail}
            </p>
          ))}
      </section>
    </div>
  );
}
