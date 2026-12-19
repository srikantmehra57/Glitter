import { useCallback, useEffect, useRef, useState } from "react";
import { Download, RefreshCw, RotateCw } from "lucide-react";
import { describeError } from "../lib/errors";
import { useAppStore } from "../lib/store";
import { checkForUpdate, describePhase, formatBytes, installUpdate, listenToUpdates, normalizeUpdateChannel, progressPercent, relaunchApp, UPDATE_CHANNEL_LABELS, UPDATE_CHANNELS, updatesSupported, type UpdateInfo, type UpdatePhase } from "../lib/updates";
import { APP_VERSION } from "../lib/version";
import { Group, Row, Segmented } from "./SettingsSection";
import type { SettingsPageProps } from "./SettingsModal";

/** Which phase the card is in; `idle` also means "not checked yet". */
type CardPhase = "idle" | "checking" | "current" | "available" | UpdatePhase;

/**
 * Settings → About → Updates. The check and the install both go through the
 * native side; this card only names a channel and reports what came back.
 */
export function UpdatesCard({ edit, notify }: Pick<SettingsPageProps, "edit" | "notify">) {
  const channel = useAppStore((state) => normalizeUpdateChannel(state.updateChannel));
  const supported = updatesSupported();
  const [phase, setPhase] = useState<CardPhase>("idle");
  const [release, setRelease] = useState<UpdateInfo | null>(null);
  const [progress, setProgress] = useState<{ downloaded: number; total?: number | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    let stop = () => {};
    void listenToUpdates({
      onProgress: (event) => { if (alive.current) setProgress(event); },
      onState: (event) => {
        if (!alive.current) return;
        // A failure carries the only description the user gets, so keep it.
        if (event.phase === "failed") setError(event.message ?? "The update failed.");
        setPhase(event.phase);
        if (event.phase === "ready" && event.version) setRelease((current) => current ?? { version: event.version!, currentVersion: APP_VERSION });
      },
    }).then((off) => { if (alive.current) stop = off; else off(); });
    return () => { alive.current = false; stop(); };
  }, []);

  const check = useCallback(async () => {
    setError(null);
    setRelease(null);
    setProgress(null);
    setPhase("checking");
    try {
      const result = await checkForUpdate(channel);
      if (!alive.current) return;
      if (result.available && result.update) {
        setRelease(result.update);
        setPhase("available");
      } else {
        setPhase("current");
      }
    } catch (failure) {
      if (!alive.current) return;
      setPhase("idle");
      setError(describeError("Could not check for updates", failure));
    }
  }, [channel]);

  const startInstall = useCallback(async () => {
    setError(null);
    setProgress(null);
    try {
      await installUpdate(channel);
      if (alive.current) setPhase("downloading");
    } catch (failure) {
      if (!alive.current) return;
      setPhase("available");
      setError(describeError("Could not start the update", failure));
    }
  }, [channel]);

  const restart = useCallback(async () => {
    try {
      await relaunchApp();
    } catch (failure) {
      notify(describeError("Could not restart", failure));
    }
  }, [notify]);

  const percent = progress ? progressPercent(progress.downloaded, progress.total) : null;
  const busy = phase === "checking" || phase === "downloading" || phase === "installing";
  const size = progress ? (progress.total ? `${formatBytes(progress.downloaded)} of ${formatBytes(progress.total)}` : formatBytes(progress.downloaded)) : "";
  const status = (() => {
    if (error) return <span className="settings-error" role="alert">{error}</span>;
    if (phase === "checking") return <span className="settings-hint">Checking…</span>;
    if (phase === "current") return <span className="settings-hint">You are up to date.</span>;
    if (phase === "available" && release) return <span className="settings-hint">{`Version ${release.version} is available.`}</span>;
    if (phase === "downloading") return <span className="settings-hint">{`${describePhase("downloading", { percent })}${size ? ` ${size}` : ""}`}</span>;
    if (phase === "installing" || phase === "ready" || phase === "failed") return <span className="settings-hint">{describePhase(phase, { version: release?.version, percent, message: error ?? undefined })}</span>;
    return <span className="settings-hint">Not checked yet.</span>;
  })();

  return (
    <Group
      title="Updates"
      footer={supported
        ? "Glitter checks the feed you choose, downloads the new build and verifies its signature before installing. Nothing is installed until you ask, and nothing restarts until you say so."
        : "Updates need the desktop app. This preview cannot install one."}
    >
      <Row setting="update-channel" label="Channel" help="Stable follows released builds. Beta also takes prereleases, which can break.">
        <Segmented
          ariaLabel="Update channel"
          value={channel}
          onChange={(next) => edit({ updateChannel: next })}
          options={UPDATE_CHANNELS.map((id) => ({ value: id, label: UPDATE_CHANNEL_LABELS[id] }))}
        />
      </Row>
      <Row setting="update-check" icon={<RefreshCw size={16} />} label="Check for updates">
        <button type="button" className="ghost-btn small" disabled={!supported || busy} onClick={() => void check()}>
          {phase === "checking" ? "Checking…" : "Check now"}
        </button>
      </Row>
      <Row setting="update-status" icon={<Download size={16} />} label="Status">{status}</Row>
      {phase === "available" || phase === "downloading" || phase === "installing" ? (
        <Row setting="update-install" icon={<Download size={16} />} label={release ? `Install ${release.version}` : "Install"}>
          <button type="button" className="ghost-btn small" disabled={!supported || busy} onClick={() => void startInstall()}>Install now</button>
        </Row>
      ) : null}
      {release?.notes ? <Row setting="update-notes" label="Release notes"><span className="settings-hint">{release.notes}</span></Row> : null}
      {phase === "ready" ? (
        <Row setting="update-restart" icon={<RotateCw size={16} />} label="Restart to finish">
          <button type="button" className="ghost-btn small" onClick={() => void restart()}>Restart Glitter</button>
        </Row>
      ) : null}
    </Group>
  );
}
