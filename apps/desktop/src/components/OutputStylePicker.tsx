import { useEffect, useState } from "react";
import { Feather } from "lucide-react";
import { SelectMenu } from "./SelectMenu";

/**
 * Per-thread output style for the built-in agent. The "Default" row means
 * the app-wide choice from Settings → Agent; choosing a style writes this
 * thread only, through `setSessionConfig({ outputStyleId })`.
 */
export function OutputStylePicker({ styles, chosenId, fallbackId, disabled, applying, onChange }: {
  styles: string[];
  /** This thread's own choice, or null/undefined for the app-wide fallback. */
  chosenId?: string | null;
  /** The app-wide choice shown by the Default row. */
  fallbackId?: string;
  disabled?: boolean;
  applying?: boolean;
  onChange: (id: string | null) => void;
}) {
  const current = chosenId && styles.includes(chosenId) ? chosenId : null;
  const [choice, setChoice] = useState<string | null>(current);
  useEffect(() => { if (!applying) setChoice(current); }, [current, applying]);
  const selected = choice && styles.includes(choice) ? choice : current;
  if (!styles.length) return null;
  const label = selected ?? fallbackId ?? "Default";
  const commit = (value: string) => {
    const next = value === "" ? null : value;
    if (disabled || next === selected) return;
    setChoice(next);
    onChange(next);
  };
  return (
    <div className="selector-chip" title={applying ? "Applying your last change…" : "Output style for this thread"}>
      <SelectMenu
        id="output-style"
        icon={<Feather size={13} aria-hidden="true" />}
        ariaLabel="Output style"
        heading="This Conversation"
        headingInfo="Applies to this conversation. The default comes from Settings → Agent → Output styles."
        className="approval-select"
        value={selected ?? ""}
        placeholder={label}
        options={[
          { value: "", label: fallbackId ? `Default · ${fallbackId}` : "Default", description: "Use the app-wide output style" },
          ...styles.map((name) => ({ value: name, label: name, description: name === (fallbackId ?? "") ? "The app-wide choice" : "This thread only" })),
        ]}
        disabled={disabled || applying}
        onChange={commit}
      />
    </div>
  );
}
