import { useId, useRef, type CSSProperties, type KeyboardEvent, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";

/**
 * Settings' building blocks. A page is a stack of groups; a group is an inset
 * card of rows with an optional heading above it and a footnote below it; a
 * row is a name (and a line of help) on the left and its control on the right.
 * A row that opens a sub-page shows its current value and a chevron instead.
 * Every Settings page and card composes these, so spacing, separators and
 * alignment are decided once, here and in `settings.css`.
 */
export function Group({ title, action, footer, children, className, label, dataSection }: {
  title?: ReactNode;
  action?: ReactNode;
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Names the card for assistive tech when there is no visible title. */
  label?: string;
  dataSection?: string;
}) {
  const headingId = useId();
  return <section className="settings-group" aria-labelledby={title ? headingId : undefined} aria-label={title ? undefined : label} data-setting-section={dataSection}>
    {title || action ? <GroupHead id={headingId} title={title} action={action} /> : null}
    <div className={`settings-card${className ? ` ${className}` : ""}`}>{children}</div>
    {footer ? <div className="settings-group-foot">{footer}</div> : null}
  </section>;
}

function GroupHead({ id, title, action }: { id?: string; title?: ReactNode; action?: ReactNode }) {
  return <div className="settings-group-head">
    {title ? <h3 id={id}>{title}</h3> : <span />}
    {action ? <span className="settings-group-actions">{action}</span> : null}
  </div>;
}

/** One setting: its name and help on the left, its control on the right. */
export function Row({ setting, icon, label, help, children, className }: {
  setting?: string;
  icon?: ReactNode;
  label: ReactNode;
  help?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return <div className={`setting-row${className ? ` ${className}` : ""}`} data-setting={setting}>
    {icon ? <span className="row-icon" aria-hidden="true">{icon}</span> : null}
    <div className="setting-copy">{typeof label === "string" ? <span className="setting-label">{label}</span> : label}{help ? <span className="field-help">{help}</span> : null}</div>
    {children ? <div className="setting-control">{children}</div> : null}
  </div>;
}

/** A row that opens a sub-page: its name, what it is set to now, and a chevron. */
export function NavRow({ setting, icon, label, help, value, onClick, tone }: {
  setting?: string;
  icon?: ReactNode;
  label: string;
  help?: ReactNode;
  value?: ReactNode;
  onClick: () => void;
  /** `accent` draws an action row ("Add a provider"); `danger` a destructive one. */
  tone?: "accent" | "danger";
}) {
  return <button type="button" className={`setting-row is-nav${tone ? ` is-${tone}` : ""}`} data-setting={setting} onClick={onClick}>
    {icon ? <span className="row-icon" aria-hidden="true">{icon}</span> : null}
    <span className="setting-copy"><span className="setting-label">{label}</span>{help ? <span className="field-help">{help}</span> : null}</span>
    {value !== undefined && value !== null && value !== "" ? <span className="row-value">{value}</span> : null}
    {tone ? null : <ChevronRight className="row-chevron" size={14} aria-hidden="true" />}
  </button>;
}

/** An on/off setting. The whole row toggles; the switch itself carries focus and state. */
export function SwitchRow({ setting, icon, label, help, checked, disabled, onChange }: {
  setting?: string;
  icon?: ReactNode;
  label: string;
  help?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  const labelId = useId();
  return <div className={`setting-row is-switch${disabled ? " is-disabled" : ""}`} data-setting={setting} onClick={(event) => {
    if (disabled || (event.target as HTMLElement).closest("button, a, input")) return;
    onChange(!checked);
  }}>
    {icon ? <span className="row-icon" aria-hidden="true">{icon}</span> : null}
    <div className="setting-copy"><span id={labelId} className="setting-label">{label}</span>{help ? <span className="field-help">{help}</span> : null}</div>
    <div className="setting-control">
      <button type="button" role="switch" aria-labelledby={labelId} aria-checked={checked} disabled={disabled} className="toggle" onClick={() => onChange(!checked)}><i /></button>
    </div>
  </div>;
}

export type SegmentOption<T extends string> = { value: T; label: string; icon?: ReactNode };

/**
 * A few exclusive choices side by side, the chosen one on a raised thumb that
 * slides between them. Arrow keys move the choice, as in a radio group.
 */
export function Segmented<T extends string>({ value, options, onChange, ariaLabel, id }: {
  value: T;
  options: readonly SegmentOption<T>[];
  onChange: (value: T) => void;
  ariaLabel: string;
  id?: string;
}) {
  const index = Math.max(0, options.findIndex((option) => option.value === value));
  const group = useRef<HTMLDivElement>(null);
  const move = (event: KeyboardEvent) => {
    const step = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    const next = (index + step + options.length) % options.length;
    onChange(options[next].value);
    group.current?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return <div ref={group} id={id} className="seg" role="radiogroup" aria-label={ariaLabel} style={{ "--n": options.length, "--i": index } as CSSProperties} onKeyDown={move}>
    <span className="seg-thumb" aria-hidden="true" />
    {options.map((option) => <button key={option.value} type="button" role="radio" aria-checked={option.value === value} tabIndex={option.value === value ? 0 : -1} onClick={() => onChange(option.value)}>
      {option.icon}{option.label}
    </button>)}
  </div>;
}

/**
 * Older cards keep these names. They draw the same group heading and row as
 * `Group` and `Row`.
 */
export function SectionGroup({ id, title, help, action, dataSection, children }: { id?: string; title: string; help?: ReactNode; action?: ReactNode; dataSection?: string; children: ReactNode }) {
  const generatedId = useId();
  const headingId = id ?? generatedId;
  return <section className="settings-group" aria-labelledby={headingId} data-setting-section={dataSection}>
    <SectionHead id={headingId} title={title} help={help} action={action} />
    <div className="settings-group-body">{children}</div>
  </section>;
}

export function SectionHead({ id, title, help, action }: { id?: string; title: string; help?: ReactNode; action?: ReactNode }) {
  return <>
    <GroupHead id={id} title={title} action={action} />
    {help ? <p className="settings-group-lede">{help}</p> : null}
  </>;
}

export function SettingRow({ label, help, children }: { label: ReactNode; help?: ReactNode; children?: ReactNode }) {
  return <Row label={label} help={help}>{children}</Row>;
}
