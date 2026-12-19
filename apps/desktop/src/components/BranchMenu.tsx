import { useEffect, useRef, useState } from "react";
import { EXIT_FAST_MS, usePresence } from "../lib/presence";
import { Check, GitBranch, Plus, Search } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { describeError } from "../lib/errors";
import { useAppStore } from "../lib/store";

/**
 * The branch chip in the title bar. One field finds a branch or names a new
 * one: typing filters the list, and a name that matches no branch offers
 * Create. Enter switches to an exact match, otherwise creates the branch.
 */
export function BranchMenu({ branch, worktree, locked }: { branch: string; worktree: boolean; locked: boolean }) {
  const s = useAppStore(useShallow((state) => ({
    dirty: Boolean(state.git?.dirty),
    repository: state.git?.repository !== false && Boolean(state.git),
    branches: state.branches,
    refreshBranches: state.refreshBranches,
    switchBranch: state.switchBranch,
    confirm: state.confirm,
  })));
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const pop = usePresence(open, EXIT_FAST_MS);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => { if (root.current && !root.current.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [open]);
  const label = `${worktree ? "Worktree branch" : "Current branch"}: ${branch}${s.dirty ? " · uncommitted changes" : ""}`;
  const chip = <><GitBranch size={12} aria-hidden="true" /><span className="branch-name">{branch}</span>{s.dirty ? <i className="dirty" aria-label="uncommitted changes" /> : null}</>;
  // Without a repository snapshot there is nothing to switch; the chip stays a label.
  if (!s.repository) return <span className="branch" title={label}>{chip}</span>;
  const query = name.trim();
  const shown = (s.branches ?? []).filter((item) => !query || item.name.toLowerCase().includes(query.toLowerCase()));
  const exact = s.branches?.find((item) => item.name === query);
  const go = async (target: string, create: boolean) => {
    if (busy || !target.trim()) return;
    setError(null);
    // Git carries uncommitted changes to the other branch, and stops when it cannot.
    if (s.dirty && !(await s.confirm({ title: `${create ? "Create" : "Switch to"} ${target.trim()} with uncommitted changes?`, body: "Your changes come along. If they would be overwritten on that branch, nothing is switched.", confirmLabel: create ? "Create branch" : "Switch" }))) return;
    setBusy(true);
    try {
      await s.switchBranch(target.trim(), create);
      setName("");
      setOpen(false);
    } catch (cause) {
      setError(describeError(create ? "Could not create the branch" : "Could not switch branches", cause));
    } finally { setBusy(false); }
  };
  const toggle = () => {
    if (!open) { setError(null); setName(""); void s.refreshBranches(); }
    setOpen(!open);
  };
  return <div ref={root} className="branch-menu" onKeyDown={(event) => { if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus(); } }}>
    <button ref={trigger} type="button" className="branch" aria-haspopup="dialog" aria-expanded={open} aria-label={label} title={locked ? "Stop the running turn to switch branches" : label} disabled={locked} onClick={toggle}>{chip}</button>
    {pop.mounted ? <div className={`branch-popover${pop.closing ? " closing" : ""}`} role="dialog" aria-label="Branches">
      <form className="branch-find" onSubmit={(event) => { event.preventDefault(); if (exact) { if (!exact.current) void go(exact.name, false); } else void go(name, true); }}>
        <Search size={13} aria-hidden="true" />
        <input aria-label="Find or create a branch" placeholder="Find or create a branch" value={name} maxLength={200} spellCheck={false} autoFocus onChange={(event) => setName(event.target.value)} />
      </form>
      {error ? <p className="branch-error" role="alert">{error}</p> : null}
      {query && !exact ? <button type="button" className="branch-create" disabled={busy} onClick={() => void go(name, true)}>
        <Plus size={13} aria-hidden="true" /><span>Create <span className="branch-name">{query}</span></span><kbd aria-hidden="true">↵</kbd>
      </button> : null}
      <div className="menu-heading" aria-hidden="true">{query ? "Matching branches" : "Recent branches"}</div>
      {!s.branches ? <p className="branch-note">Loading branches…</p> : shown.length ? <ul>
        {shown.map((item) => <li key={item.name}>
          <button type="button" disabled={busy || item.current} aria-current={item.current ? "true" : undefined} title={item.upstream ? `${item.name} → ${item.upstream}` : item.name} onClick={() => void go(item.name, false)}>
            <span className="branch-name">{item.name}</span>
            {item.current ? <Check size={12} aria-hidden="true" /> : null}
          </button>
        </li>)}
      </ul> : <p className="branch-note">No branch matches “{query}”.</p>}
    </div> : null}
  </div>;
}
