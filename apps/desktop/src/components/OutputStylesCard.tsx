import { useState } from "react";
import { HARNESS_OUTPUT_STYLE_INSTRUCTIONS_LENGTH, HARNESS_OUTPUT_STYLE_LIMIT, HARNESS_OUTPUT_STYLE_NAME_LENGTH, outputStyleProblem } from "../lib/outputStyles";
import type { OutputStyle } from "../lib/types";
import { Group, Row } from "./SettingsSection";

const EXAMPLE_STYLES: OutputStyle[] = [
  { name: "Concise", instructions: "Keep answers short. Lead with the outcome, then the details that matter. Skip restating the request." },
  { name: "Teaching", instructions: "Explain each step briefly as you go, and call out the one or two decisions a reader should notice." },
];

/**
 * Settings → Agent: named output styles for the built-in agent. The chosen
 * style's instructions join every prompt after Lean Loop and before the
 * project's AGENTS.md; a style never overrides permission, protected-file or
 * Plan mode rules, which are enforced by the host, not by prompt text.
 */
export function OutputStylesCard({ styles, chosenId, onChange, onChoose, syncError, onRetry }: {
  styles: OutputStyle[];
  chosenId?: string;
  onChange: (styles: OutputStyle[]) => void;
  onChoose: (id: string | undefined) => void;
  syncError?: string | null;
  onRetry?: () => void;
}) {
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const full = styles.length >= HARNESS_OUTPUT_STYLE_LIMIT;
  const add = () => {
    const next = { name: name.trim(), instructions: instructions.trim() };
    const issue = outputStyleProblem(next);
    if (issue) { setProblem(issue); return; }
    if (styles.some((style) => style.name.toLowerCase() === next.name.toLowerCase())) { setProblem("That name is already used."); return; }
    if (full) { setProblem(`At most ${HARNESS_OUTPUT_STYLE_LIMIT} output styles.`); return; }
    onChange([...styles, next]);
    setName("");
    setInstructions("");
    setProblem(null);
  };
  const remove = (index: number) => {
    const removed = styles[index];
    onChange(styles.filter((_, kept) => kept !== index));
    if (removed && chosenId === removed.name) onChoose(undefined);
  };
  return <>
    {syncError ? <div className="settings-error" role="alert">
      <p>{syncError}</p>
      {onRetry ? <button type="button" className="text-btn" onClick={onRetry}>Retry applying output styles</button> : null}
    </div> : null}
    {styles.length ? <Group title="Output styles">
      {styles.map((style, index) => <Row key={`${style.name}:${index}`} label={<span className="setting-label rule-text">{style.name}</span>} help={style.instructions}>
        {chosenId === style.name
          ? <span className="settings-hint" role="status">In use</span>
          : <button type="button" className="ghost-btn small" aria-label={`Use output style ${style.name}`} onClick={() => onChoose(style.name)}>Use</button>}
        <button type="button" className="ghost-btn small" aria-label={`Remove output style ${style.name}`} onClick={() => remove(index)}>Remove</button>
      </Row>)}
      {chosenId ? <Row label="No style" help="Clear the chosen output style.">
        <button type="button" className="ghost-btn small" aria-label="Clear output style" onClick={() => onChoose(undefined)}>Clear</button>
      </Row> : null}
    </Group> : null}
    <Group title="New output style" label="Output styles" dataSection="new-output-style" footer="The chosen style's instructions are added after Lean Loop and before the project's AGENTS.md. A style shapes the reply only: it cannot change permissions, protected files or Plan mode.">
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); add(); }}>
        <div className="settings-form-grid">
          <div className="field"><label htmlFor="output-style-name">Name</label><input id="output-style-name" aria-label="Output style name" value={name} placeholder="Concise" maxLength={HARNESS_OUTPUT_STYLE_NAME_LENGTH} spellCheck={false} disabled={full} onChange={(event) => { setName(event.target.value); setProblem(null); }} /></div>
          <div className="field"><label htmlFor="output-style-instructions">Instructions</label><input id="output-style-instructions" aria-label="Output style instructions" value={instructions} placeholder="Keep answers under 120 words." maxLength={HARNESS_OUTPUT_STYLE_INSTRUCTIONS_LENGTH} disabled={full} onChange={(event) => { setInstructions(event.target.value); setProblem(null); }} /></div>
        </div>
        <div className="settings-form-foot">
          {problem ? <p className="settings-error" role="alert">{problem}</p> : full ? <p className="settings-hint" role="status">The list holds {HARNESS_OUTPUT_STYLE_LIMIT} styles. Remove one to add another.</p> : <span />}
          <button type="submit" className="secondary small" disabled={full}>Add output style</button>
        </div>
      </form>
      <div className="settings-form-foot">
        <span className="settings-hint">Examples: {EXAMPLE_STYLES.map((style) => style.name).join(", ")}.</span>
        <button type="button" className="text-btn" onClick={() => { setName(EXAMPLE_STYLES[0].name); setInstructions(EXAMPLE_STYLES[0].instructions); setProblem(null); }}>Use the Concise example</button>
      </div>
    </Group>
  </>;
}
