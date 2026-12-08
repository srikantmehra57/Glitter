import { useShallow } from "zustand/react/shallow";
import { CHATGPT_PROVIDER_ID, CHATGPT_USAGE_URL } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { openUrl } from "../lib/bridge";
import { describeError } from "../lib/errors";
import { useAppStore } from "../lib/store";
import { ProviderMark } from "./AgentPicker";
import { LoaderCircle } from "lucide-react";
import { Group, Row } from "./SettingsSection";

export function ChatGptSignInButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="primary" data-oai-siwc-button="" onClick={onClick} disabled={disabled}>
    <ProviderMark id={CHATGPT_PROVIDER_ID} size={16} />Continue with ChatGPT
  </button>;
}

export function ChatGptUsageLink({ primary = false }: { primary?: boolean }) {
  return <button type="button" className={primary ? "primary small" : "text-btn"} onClick={() => void openUrl(CHATGPT_USAGE_URL).catch((error) => useAppStore.setState({ error: describeError("Could not open ChatGPT usage settings", error) }))}>Manage usage</button>;
}

/** The ChatGPT accounts on this Mac, the one in use first, and a way to add another. */
export function ChatGptPlanCard() {
  const { status, busy, error, signIn, cancel, signOut } = useAppStore(useShallow((state) => ({
    status: state.chatGptStatus,
    busy: state.chatGptBusy,
    error: state.chatGptError,
    signIn: state.signInChatGpt,
    cancel: state.cancelChatGpt,
    signOut: state.signOutChatGpt,
  })));
  const pending = status?.pending ?? false;
  const accounts = status?.accounts ?? [];
  const problem = error || status?.error;
  return <Group title="Accounts" footer="Eligible requests use your plan’s included access. ChatGPT counts that usage, not Glitter.">
    {accounts.map((account) => {
      const active = status?.activeId === account.id;
      return <Row key={account.id} icon={<span className={`account-dot${active && account.planEnabled ? " is-on" : ""}`}><ProviderMark id={CHATGPT_PROVIDER_ID} size={22} /></span>} label={account.label}
        help={active ? account.planEnabled ? "In use" : "Plan access is off" : account.signedIn ? "Saved account" : "Signed out"}>
        {active && account.planEnabled ? <ChatGptUsageLink /> : null}
        <button type="button" className="ghost-btn small" data-oai-siwc-button="" disabled={busy || pending}
          aria-label={`${active ? account.planEnabled ? "Reconnect" : "Enable plan for" : "Continue with"} ${account.label}`}
          onClick={() => void signIn(account.id, active && !account.planEnabled)}>
          {active ? account.planEnabled ? "Reconnect" : "Enable plan" : "Use"}
        </button>
        {account.signedIn ? <button type="button" className="ghost-btn small" disabled={busy || pending} aria-label={`Sign out of ${account.label}`} onClick={() => void signOut(account.id)}>Sign out</button> : null}
      </Row>;
    })}
    {pending ? <Row icon={<LoaderCircle size={16} className="spin" />} label={<span className="setting-label" role="status">Finish signing in in your browser</span>} help="Then come back to Glitter.">
      <button type="button" className="ghost-btn small" disabled={busy} onClick={() => void cancel()}>Cancel</button>
    </Row> : accounts.length ? <Row label="Another account" help="Switch between accounts here at any time.">
      <button type="button" className="ghost-btn small" data-oai-siwc-button="" disabled={busy} onClick={() => void signIn()}>Add account</button>
    </Row> : <Row label="Use your ChatGPT plan" help="Sign in once; your plan’s models join the picker.">
      <ChatGptSignInButton disabled={busy} onClick={() => void signIn()} />
    </Row>}
    {problem ? <p className="settings-error card-message" role="alert">{problem}</p> : null}
  </Group>;
}
