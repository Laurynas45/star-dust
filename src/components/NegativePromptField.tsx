"use client";

/**
 * Empty means unset: the project keeps the graph's built-in negative prompt,
 * and a shot keeps the project value.
 */
export function NegativePromptField(props: {
  value: string | null;
  placeholder: string;
  hint: string;
  onChange: (negativePrompt: string | null) => void;
}) {
  return (
    <div className="mt-3">
      <label className="block text-[11px] text-[var(--muted)]">
        Negative prompt
        <textarea
          key={`negative:${props.value ?? "default"}`}
          className="input mt-1 min-h-16 resize-y text-sm text-white"
          placeholder={props.placeholder}
          defaultValue={props.value ?? ""}
          onBlur={(event) => {
            const raw = event.target.value.trim();
            const next = raw === "" ? null : raw;
            if (next !== props.value) props.onChange(next);
          }}
        />
      </label>
      <p className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{props.hint}</p>
    </div>
  );
}
