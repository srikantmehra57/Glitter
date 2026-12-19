import { useState, type ReactNode } from "react";
import { Camera, RefreshCw, Send } from "lucide-react";
import { visualDiffHeadline } from "../../../../packages/glitter-harness/src/browser-visual-format";
import type { BrowserVisualDiff, ComposerImage } from "../lib/types";

type VisualViewMode = "slider" | "split" | "diff";

type VisualDiffPanelProps = {
  diff: BrowserVisualDiff | null;
  busy: boolean;
  backButton: ReactNode;
  onCaptureDiff: () => void;
  onResetBaseline: () => void;
  onSendToAgent: (diff: BrowserVisualDiff) => void;
  onOpenImages: (images: ComposerImage[], index?: number) => void;
};

/** Side-by-side slider, split, and pixel-diff inspection for browser regressions inside Changes. */
export function VisualDiffPanel({
  diff,
  busy,
  backButton,
  onCaptureDiff,
  onResetBaseline,
  onSendToAgent,
  onOpenImages,
}: VisualDiffPanelProps) {
  const [viewMode, setViewMode] = useState<VisualViewMode>("slider");
  const [split, setSplit] = useState(50);

  const openComparison = (focusIndex: number) => {
    if (!diff) return;
    const viewerImages: ComposerImage[] = [
      { mediaType: diff.beforeImage.mediaType, base64Data: diff.beforeImage.data, name: "Before screenshot" },
      { mediaType: diff.afterImage.mediaType, base64Data: diff.afterImage.data, name: "After screenshot" },
    ];
    if (diff.diffImage) {
      viewerImages.push({ mediaType: diff.diffImage.mediaType, base64Data: diff.diffImage.data, name: "Pixel diff heatmap" });
    }
    onOpenImages(viewerImages, Math.min(focusIndex, viewerImages.length - 1));
  };

  return (
    <div className="visual-diff-panel">
      <div className="review-controls">
        {backButton}
        <span className="review-controls-title">Visual diff</span>
        <div className="segmented diff-mode" role="group" aria-label="Visual comparison mode">
          <button type="button" className={viewMode === "slider" ? "active" : ""} aria-pressed={viewMode === "slider"} onClick={() => setViewMode("slider")}>Slider</button>
          <button type="button" className={viewMode === "split" ? "active" : ""} aria-pressed={viewMode === "split"} onClick={() => setViewMode("split")}>Split</button>
          <button type="button" className={viewMode === "diff" ? "active" : ""} aria-pressed={viewMode === "diff"} onClick={() => setViewMode("diff")}>Diff</button>
        </div>
        <span className="grow" />
        <button type="button" className="icon-btn small" aria-label="Reset visual baseline" data-tooltip="Reset baseline" disabled={busy} onClick={onResetBaseline}>
          <Camera size={13} aria-hidden="true" />
        </button>
        <button type="button" className="icon-btn small" aria-label="Re-capture visual diff" data-tooltip-align="end" data-tooltip="Re-capture" disabled={busy} onClick={onCaptureDiff}>
          <RefreshCw size={13} className={busy ? "spin" : ""} aria-hidden="true" />
        </button>
      </div>

      {!diff ? (
        <p className="review-note">No visual diff captured yet. Capture a baseline in Browser or click Re-capture to compare after edits.</p>
      ) : (
        <>
          <div className="scroll visual-diff-body">
            <div className="visual-diff-meta">
              <div className="visual-diff-badges">
                <span className={`visual-diff-badge${diff.hasRegression ? " regression" : diff.changedPixels > 0 ? " changed" : ""}`}>
                  {diff.hasRegression ? "Regression detected" : diff.changedPixels > 0 ? "Visual change" : "No changes"}
                </span>
                {diff.dimensionsChanged ? (
                  <span className="visual-diff-badge resized">
                    Resized {diff.beforeViewport.width}×{diff.beforeViewport.height} → {diff.viewport.width}×{diff.viewport.height}
                  </span>
                ) : null}
              </div>
              <div className="visual-diff-stats">
                <span>{visualDiffHeadline(diff)}</span>
                <span>{diff.changedPixels.toLocaleString()} / {diff.totalPixels.toLocaleString()} px · {diff.width}×{diff.height}</span>
              </div>
              <div className="visual-diff-url" title={diff.url}>{diff.url}</div>
            </div>

            <div className="visual-diff-stage">
              {viewMode === "slider" ? (
                <>
                  <div className="visual-diff-slider">
                    <img
                      className="visual-diff-img after"
                      src={`data:${diff.afterImage.mediaType};base64,${diff.afterImage.data}`}
                      alt="After browser screenshot"
                      draggable={false}
                    />
                    <img
                      className="visual-diff-img before"
                      src={`data:${diff.beforeImage.mediaType};base64,${diff.beforeImage.data}`}
                      alt="Before browser screenshot"
                      style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }}
                      draggable={false}
                    />
                    <div className="visual-diff-divider" aria-hidden="true" style={{ left: `${split}%` }}>
                      <span className="visual-diff-handle" />
                    </div>
                    <span className="visual-diff-tag left">Before</span>
                    <span className="visual-diff-tag right">After</span>
                  </div>
                  <label className="visual-diff-range-row">
                    <span>Before</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={split}
                      aria-label="Before and after split position"
                      onChange={(event) => setSplit(Number(event.target.value))}
                    />
                    <span>After</span>
                  </label>
                </>
              ) : viewMode === "split" ? (
                <div className="visual-diff-split">
                  <figure className="visual-diff-card">
                    <figcaption>Before</figcaption>
                    <button type="button" className="visual-diff-thumb-btn" aria-label="Expand before screenshot" onClick={() => openComparison(0)}>
                      <img src={`data:${diff.beforeImage.mediaType};base64,${diff.beforeImage.data}`} alt="Before browser screenshot" />
                    </button>
                  </figure>
                  <figure className="visual-diff-card">
                    <figcaption>After</figcaption>
                    <button type="button" className="visual-diff-thumb-btn" aria-label="Expand after screenshot" onClick={() => openComparison(1)}>
                      <img src={`data:${diff.afterImage.mediaType};base64,${diff.afterImage.data}`} alt="After browser screenshot" />
                    </button>
                  </figure>
                </div>
              ) : diff.diffImage ? (
                <button type="button" className="visual-diff-thumb-btn" aria-label="Expand pixel diff heatmap" onClick={() => openComparison(2)}>
                  <img
                    className="visual-diff-img"
                    src={`data:${diff.diffImage.mediaType};base64,${diff.diffImage.data}`}
                    alt="Visual pixel diff heatmap"
                  />
                </button>
              ) : (
                <p className="review-note">No pixel differences to highlight.</p>
              )}
            </div>

            {diff.changedRegions.length ? (
              <>
                <h3 className="dock-group">Changed regions ({diff.changedRegions.length})</h3>
                <ul className="visual-diff-list">
                  {diff.changedRegions.map((region, index) => (
                    <li key={`${region.x}-${region.y}-${index}`}>
                      <span>({region.x}, {region.y}) · {region.width}×{region.height}px</span>
                      <span>{region.changedPixels.toLocaleString()} px</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            {diff.newConsoleErrors.length || diff.newNetworkErrors.length ? (
              <>
                <h3 className="dock-group">New runtime errors ({diff.newConsoleErrors.length + diff.newNetworkErrors.length})</h3>
                <ul className="visual-diff-errors">
                  {diff.newConsoleErrors.map((err, index) => (
                    <li key={`c-${index}`}>
                      <span className="visual-error-kind">[{err.level}]</span>
                      <span className="visual-error-msg">{err.text}</span>
                      {err.location ? <span className="visual-error-loc">{err.location}</span> : null}
                    </li>
                  ))}
                  {diff.newNetworkErrors.map((err, index) => (
                    <li key={`n-${index}`}>
                      <span className="visual-error-kind">{err.method} {err.status || "ERR"}</span>
                      <span className="visual-error-msg">{err.url}</span>
                      <span className="visual-error-loc">{err.detail}</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            {diff.editedFiles.length ? (
              <>
                <h3 className="dock-group">Edited UI files</h3>
                <ul className="visual-diff-files">
                  {diff.editedFiles.map((path) => <li key={path}>{path}</li>)}
                </ul>
              </>
            ) : null}
          </div>

          <div className="dock-foot">
            <span className="dock-foot-summary">
              <span className="dock-foot-files">{visualDiffHeadline(diff)}</span>
            </span>
            <button type="button" className="primary commit-submit" onClick={() => onSendToAgent(diff)}>
              <Send size={12} aria-hidden="true" />
              {diff.hasRegression ? "Send regressions to agent" : "Send to agent"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}
