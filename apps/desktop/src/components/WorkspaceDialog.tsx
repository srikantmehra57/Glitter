import { useEffect, useRef, useState } from "react";
import { FolderOpen, Minus, X } from "lucide-react";
import { useModalDialog } from "../lib/dialogFocus";
import { useAppStore } from "../lib/store";
import { workspaceName } from "../lib/format";
import type { WorkspaceStatus } from "../lib/types";
import { WORKSPACE_ICONS, WorkspaceIcon } from "./WorkspaceIcon";
import { WORKSPACE_STATUSES } from "./WorkspaceStatus";

const STATUS_CHOICES = [{ id: undefined, label: "None", Icon: Minus }, ...WORKSPACE_STATUSES];

export function WorkspaceDialog() {
  const state = useAppStore((s) => s.workspaceDialog);
  const open = Boolean(state);
  const setOpen = useAppStore((s) => s.setWorkspaceDialogOpen);
  const updateWorkspace = useAppStore((s) => s.updateWorkspace);
  const target = useAppStore((s) => s.workspaces.find((item) => item.id === s.workspaceDialog?.workspaceId));
  const pickFolder = useAppStore((s) => s.pickWorkspaceFolder);
  const dialog = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [icon, setIcon] = useState<string>();
  const [status, setStatus] = useState<WorkspaceStatus>();
  // The dialog stays drawn while it closes, so it keeps the copy it opened with.
  const shown = useRef(target);
  if (open) shown.current = target;
  const editing = shown.current;

  useModalDialog(open, dialog);
  useEffect(() => {
    if (!open) return;
    const saved = shown.current;
    setName(saved?.name ?? "");
    setIcon(saved?.icon);
    setStatus(saved?.status);
    field.current?.focus();
  }, [open]);

  const cancel = () => { if (!state?.picking) setOpen(false); };

  const submit = () => {
    if (!editing) { void pickFolder({ name, icon, status }); return; }
    setOpen(false);
    void updateWorkspace(editing.id, { name, icon, status });
  };

  return <dialog
    ref={dialog}
    className="modal workspace-dialog"
    aria-labelledby="workspace-dialog-title"
    aria-hidden={!open}
    onCancel={(event) => { event.preventDefault(); cancel(); }}
    onClose={cancel}
    onClick={(event) => { if (event.target === event.currentTarget) cancel(); }}
  >
    <form onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <header>
        <h2 id="workspace-dialog-title">{editing ? "Edit workspace" : "Open a workspace"}</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={cancel}><X size={16} /></button>
      </header>
      <div className="workspace-fields">
        <label>
          Workspace name
          <span className="workspace-name-field">
            <WorkspaceIcon icon={icon} size={16} />
            <input ref={field} value={name} onChange={(event) => setName(event.target.value)}
              placeholder={editing ? workspaceName(editing.path) : "Use folder name"} maxLength={80} autoComplete="off" spellCheck={false} />
          </span>
        </label>
        <fieldset>
          <legend>Icon</legend>
          <div className="workspace-icons">
            {WORKSPACE_ICONS.map(({ id, label, Icon }) => (
              <label key={id} title={label}>
                <input type="radio" name="workspace-icon" value={id} aria-label={label}
                  checked={(icon ?? "folder") === id} onChange={() => setIcon(id)} />
                <Icon size={18} aria-hidden="true" />
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>Status</legend>
          <div className="workspace-statuses">
            {STATUS_CHOICES.map(({ id, label, Icon }) => (
              <label key={label}>
                <input type="radio" name="workspace-status" value={id ?? ""} checked={status === id} onChange={() => setStatus(id)} />
                <Icon size={16} aria-hidden="true" />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        {state?.error && <p role="alert">{state.error}</p>}
      </div>
      <footer>
        <button type="button" className="ghost-btn" onClick={cancel}>Cancel</button>
        <button type="submit" className="primary" aria-disabled={state?.picking}>
          {editing ? "Save" : <><FolderOpen size={15} aria-hidden="true" />Choose folder…</>}
        </button>
      </footer>
    </form>
  </dialog>;
}
