import { useShallow } from "zustand/react/shallow";
import { ClipboardCopy, FolderOpen, KeyRound, LockKeyhole, ShieldCheck, Terminal } from "lucide-react";
import { diagnosticsSnapshot, openLogFolder } from "../lib/bridge";
import { describeError } from "../lib/errors";
import { isTauri } from "../lib/format";
import { currentThread, currentWorkspace, useAppStore } from "../lib/store";
import { AGENT_LABELS } from "../lib/types";
import { APP_VERSION } from "../lib/version";
import { Group, Row } from "./SettingsSection";
import { UpdatesCard } from "./UpdateCard";
import type { SettingsPageProps } from "./SettingsModal";

/** Settings → About: who made this, where data goes, and what to send when something is wrong. */
export function AboutPage({ notify, edit }: SettingsPageProps) {
  const s = useAppStore(useShallow((state) => ({
    preview: state.preview,
    hostInfo: state.hostInfo,
    agents: state.agents,
    threads: state.threads,
    thread: currentThread(state),
    workspace: currentWorkspace(state),
  })));
  const isolation = s.hostInfo?.isolation;

  const copyDiagnostics = async () => {
    let snapshot: Awaited<ReturnType<typeof diagnosticsSnapshot>> | null = null;
    let snapshotError: string | null = null;
    try {
      snapshot = await diagnosticsSnapshot();
    } catch (error) {
      snapshotError = error instanceof Error ? error.message : String(error);
    }
    const lines = [
      `Glitter ${APP_VERSION}`,
      snapshot ? `OS: ${snapshot.os} ${snapshot.arch}` : "OS: unknown",
      `Agent: ${AGENT_LABELS.harness}`,
      `Provider keys: ${s.agents.some((agent) => agent.authenticated) ? "configured" : "none"}`,
      `Workspace: ${s.workspace?.path ?? "none"}`,
      `Session: ${s.thread?.sessionId ?? "none"}`,
      `Thread state: ${s.thread?.status ?? "none"}`,
      `Threads in memory: ${s.threads.length}`,
      `Agent running: ${s.hostInfo ? "yes" : "no"}`,
      `Child environment: ${isolation?.env ?? "minimal"}`,
      `OS sandbox: ${isolation ? isolation.osSandbox : "unknown — not verifiable on this platform"}`,
    ];
    if (snapshot) lines.push("", `Recent log (last ${snapshot.logTail.length} lines, redacted):`, ...snapshot.logTail);
    else lines.push("", `Recent log: unavailable (${snapshotError ?? "unknown error"})`);
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      notify("Diagnostics copied, including recent redacted log lines. Credentials are removed; review before sharing.");
    } catch (error) {
      notify(describeError("Could not copy the diagnostics", error));
    }
  };

  return <>
    <div className="about-card" data-setting="version">
      <span className="about-mark"><img src="/spark.svg" alt="" /></span>
      <div>
        <strong>Glitter</strong>
        <span>Version {APP_VERSION}{s.preview ? " · preview" : ""}</span>
      </div>
      <p>An agent harness that runs on this Mac and calls the providers you connect: your ChatGPT plan, an API key, or a local server. The same agent runs in the terminal as <code>glitter</code>.</p>
    </div>

    <Group title="Status">
      <Row icon={<Terminal size={16} />} label="Agent" help={s.hostInfo ? "Running" : "Not started yet"} />
      <Row setting="sandbox" icon={<ShieldCheck size={16} />} label="Command sandbox" help={isolation ? `${isolation.osSandbox} on ${isolation.platform}, ${isolation.env} environment` : "Known once the agent starts"} />
    </Group>

    <UpdatesCard edit={edit} notify={notify} />

    <Group title="Help" footer="Diagnostics include the app version, your platform and recent log lines, with credentials removed. Review them before you share.">
      <Row setting="copy-diagnostics" icon={<ClipboardCopy size={16} />} label="Diagnostics">
        <button type="button" className="ghost-btn small" onClick={() => void copyDiagnostics()}>Copy diagnostics</button>
      </Row>
      {isTauri() ? <Row setting="logs" icon={<FolderOpen size={16} />} label="Logs">
        <button type="button" className="ghost-btn small" onClick={() => void openLogFolder().then((path) => notify(`Opened logs. Current file: ${path}`)).catch((error) => notify(describeError("Could not open the log folder", error)))}>Open logs</button>
      </Row> : null}
    </Group>

    <Group title="Privacy">
      <Row setting="privacy" icon={<LockKeyhole size={16} />} label="Your prompts and code" help="Go only to the provider a thread uses, under that provider’s data policy." />
      <Row icon={<KeyRound size={16} />} label="Keys and history" help="Keys stay in your Mac’s Keychain. Threads, usage and logs stay on this Mac." />
    </Group>
  </>;
}
