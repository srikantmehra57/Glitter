import { useRef, useState } from "react";
import { describeError } from "../lib/errors";
import { useShallow } from "zustand/react/shallow";
import { isTauri } from "../lib/format";
import { useModalDialog } from "../lib/dialogFocus";
import { usePresence } from "../lib/presence";
import { readyAgents, useAppStore } from "../lib/store";
import { ChatGptSignInButton } from "./ChatGptPlan";
import { EmberTiles } from "./EmberTiles";

export function Onboarding() {
  const s = useAppStore(useShallow((state) => ({
    detectionChecked: state.detectionChecked,
    agents: state.agents,
    workspaces: state.workspaces,
    preview: state.preview,
    settingsOpen: state.settingsOpen,
    error: state.error,
    chatGptStatus: state.chatGptStatus,
    chatGptError: state.chatGptError,
    chatGptBusy: state.chatGptBusy,
    signInChatGpt: state.signInChatGpt,
    cancelChatGpt: state.cancelChatGpt,
    refreshDetection: state.refreshDetection,
    setWorkspaceDialogOpen: state.setWorkspaceDialogOpen,
    enterPreview: state.enterPreview,
    setSettingsOpen: state.setSettingsOpen,
  })));
  const dialog = useRef<HTMLDialogElement>(null);
  const [dismissed, setDismissed] = useState(false);
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(false);
  const browserPreview = !isTauri();
  // Detection counts connected plans and API providers.
  const ready = readyAgents(s).length > 0;
  // The window opens before detection finishes. Until it has, "no key" is not
  // a fact yet, so none of these welcome states may show.
  const settled = s.detectionChecked;
  const needsSetup = Boolean(!browserPreview && settled && !ready);
  const needsProject = Boolean(!browserPreview && settled && !s.workspaces.length && ready);
  const show = !dismissed && !s.preview && !s.settingsOpen && (browserPreview || needsSetup || checking || Boolean(error) || needsProject);
  // The dialog stays mounted for one exit after it is dismissed, so it can animate out.
  const { mounted } = usePresence(show);
  useModalDialog(show, dialog);
  const openProviders = () => { setDismissed(true); s.setSettingsOpen(true, "Models"); };
  if (!mounted) return null;
  return <dialog ref={dialog} className="hero" aria-labelledby="onboarding-title" onCancel={(event) => { event.preventDefault(); setDismissed(true); }}>
    <EmberTiles />
    <div className="brand" style={{ paddingLeft: 0 }}><img src="/spark.svg" alt="" /><span>Glitter</span></div>
    <h2 id="onboarding-title">
      {browserPreview ? "This tab cannot reach your agent"
        : needsSetup ? "Connect a model to start"
        : needsProject ? "Open a workspace"
        : "Welcome to Glitter"}
    </h2>
    <p>
      {browserPreview ? "The browser preview never calls a model provider. Use the Glitter desktop window to work for real, or explore the interface here."
        : needsSetup ? "Connect your ChatGPT plan or add an API key for a model provider. Glitter stores your credentials in your Mac’s Keychain."
        : needsProject ? "Your agent is ready. Open a workspace, then start a thread."
        : "Glitter is an agent harness for your code. Connect a model provider to start."}
    </p>
    {(error || s.error) && <p role="alert">{error || s.error}</p>}
    {needsSetup && (s.chatGptError || s.chatGptStatus?.error) ? <p role="alert">{s.chatGptError || s.chatGptStatus?.error}</p> : null}
    {needsSetup && s.chatGptStatus?.pending ? <p role="status">Finish signing in in your browser, then return to Glitter.</p> : null}
    <div className="row" style={{ justifyContent: "flex-start", flexWrap: "wrap" }}>
      {browserPreview ? (
        <button className="primary" onClick={s.enterPreview}>Explore the interface</button>
      ) : needsProject ? (
        <button className="primary" onClick={() => { setDismissed(true); s.setWorkspaceDialogOpen(true); }}>Open a workspace</button>
      ) : (
        <>
          {s.chatGptStatus?.pending ? <button type="button" className="chip" disabled={s.chatGptBusy} onClick={() => void s.cancelChatGpt()}>Cancel sign-in</button>
            : s.chatGptStatus?.accounts.length ? <button type="button" className="primary" onClick={openProviders}>Manage ChatGPT accounts</button>
              : <ChatGptSignInButton disabled={s.chatGptBusy} onClick={() => void s.signInChatGpt()} />}
          <button type="button" className="secondary" onClick={openProviders}>Add a provider key</button>
        </>
      )}
      {!browserPreview && !needsProject ? (
        <button className="chip" disabled={checking} onClick={() => { setChecking(true); setError(""); void s.refreshDetection().catch((cause) => setError(describeError("Could not continue", cause))).finally(() => setChecking(false)); }}>{checking ? "Checking…" : "Recheck"}</button>
      ) : null}
      {!browserPreview ? (
        <button className="chip" onClick={s.enterPreview}>Explore the interface</button>
      ) : null}
      <button className="text-btn" onClick={() => setDismissed(true)}>Close</button>
    </div>
    <p className="muted" style={{ marginTop: 16, marginBottom: 0 }}>Independent. Not affiliated with any model provider.</p>
  </dialog>;
}
