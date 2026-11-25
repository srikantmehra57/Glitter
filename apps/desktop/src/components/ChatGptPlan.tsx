import { useShallow } from "zustand/react/shallow";
import { CHATGPT_PROVIDER_ID, CHATGPT_USAGE_URL } from "../../../../packages/glitter-harness/src/chatgpt-plan";
import { openUrl } from "../lib/bridge";
import { describeError } from "../lib/errors";
import { useAppStore } from "../lib/store";
import { ProviderMark } from "./AgentPicker";
import { SettingRow } from "./SettingsSection";

export function ChatGptSignInButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return <button type="button" className="primary" data-oai-siwc-button="" onClick={onClick} disabled={disabled}>
    <ProviderMark id={CHATGPT_PROVIDER_ID} size={16} />Continue with ChatGPT
  </button>;
}

export function ChatGptUsageLink({ primary = false }: { primary?: boolean }) {
  return <button type="button" className={primary ? "primary small" : "text-btn"} onClick={() => void openUrl(CHATGPT_USAGE_URL).catch((error) => useAppStore.setState({ error: describeError("Could not open ChatGPT usage settings", error) }))}>Manage usage</button>;
}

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
  return <section className="settings-card" aria-label="ChatGPT accounts">
    <SettingRow label={<strong>Use your ChatGPT plan</strong>} help="Use your plan’s included model access for eligible requests in Glitter.">
      {pending ? <button type="button" className="secondary small" disabled={busy} onClick={() => void cancel()}>Cancel sign-in</button>
        : accounts.length ? <button type="button" className="secondary small" data-oai-siwc-button="" disabled={busy} onClick={() => void signIn()}>Add another account</button>
          : <ChatGptSignInButton disabled={busy} onClick={() => void signIn()} />}
    </SettingRow>
    {accounts.map((account) => {
      const active = status?.activeId === account.id;
      return <SettingRow key={account.id} label={account.label} help={active ? account.planEnabled ? "Using ChatGPT plan" : "ChatGPT plan access is off" : account.signedIn ? "Saved account" : "Signed out"}>
        {active && account.planEnabled ? <ChatGptUsageLink /> : null}
        <button type="button" className="secondary small" data-oai-siwc-button="" disabled={busy || pending}
          aria-label={`${active ? account.planEnabled ? "Reconnect" : "Enable plan for" : "Continue with"} ${account.label}`}
          onClick={() => void signIn(account.id, active && !account.planEnabled)}>
          {active ? account.planEnabled ? "Reconnect" : "Enable plan" : "Continue"}
        </button>
        {account.signedIn ? <button type="button" className="ghost-btn small" disabled={busy || pending} aria-label={`Sign out of ${account.label}`} onClick={() => void signOut(account.id)}>Sign out</button> : null}
      </SettingRow>;
    })}
    {pending ? <SettingRow label={<span role="status">Finish signing in in your browser, then return to Glitter.</span>} /> : null}
    {error || status?.error ? <SettingRow label={<span role="alert">{error || status?.error}</span>} /> : null}
  </section>;
}
