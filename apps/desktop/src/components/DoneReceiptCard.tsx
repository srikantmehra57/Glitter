import { memo, useState } from "react";
import { Check, ChevronRight, CircleHelp, Copy, X } from "lucide-react";
import type { DoneReceiptView } from "../lib/doneReceipt";
import { copyText, formatDuration, humanizeModelLabel } from "../lib/format";
import { Collapse } from "./Presence";

/**
 * The end of a turn the workspace's Done contract checked (Differentiation 4.2):
 * Done or Not done, each gate with its proof, the Blind reviewer's verdict for
 * each acceptance criterion when one audited the turn, and the files the turn
 * changed. Copy as Markdown gives the same summary for a pull request.
 */
const VERDICT_LABEL = { met: "Met", unmet: "Not met", unverified: "Not verified" } as const;

function DoneReceiptCardView({ receipt }: { receipt: DoneReceiptView }) {
  const [open, setOpen] = useState(!receipt.ok);
  const [copied, setCopied] = useState(false);
  const failed = receipt.gates.filter((gate) => !gate.ok).length;
  const added = receipt.files.reduce((sum, file) => sum + file.added, 0);
  const removed = receipt.files.reduce((sum, file) => sum + file.removed, 0);
  const title = receipt.ok ? "Done contract met" : `Not done: ${failed} of ${receipt.gates.length} ${receipt.gates.length === 1 ? "check" : "checks"} failed`;
  return (
    <section className={`done-receipt${receipt.ok ? " ok" : " failed"}`} aria-label={title}>
      <div className="done-receipt-head">
        <span className="done-receipt-kicker">{receipt.ok ? <Check size={11} strokeWidth={2.6} aria-hidden="true" /> : <X size={11} strokeWidth={2.6} aria-hidden="true" />}{receipt.ok ? "Done" : "Not done"}</span>
        <h3 className="done-receipt-title">{title}</h3>
        <p className="done-receipt-meta">
          {receipt.files.length} {receipt.files.length === 1 ? "file" : "files"} changed <span className="done-receipt-delta">+{added} −{removed}</span>
          {receipt.rounds ? <> · {receipt.rounds} extra {receipt.rounds === 1 ? "round" : "rounds"}</> : null}
        </p>
      </div>
      <Collapse open={open}>{() => (
        <div className="done-receipt-body">
          <ul className="done-receipt-gates" aria-label="Gates">
            {receipt.gates.map((gate, index) => (
              <li key={`${gate.gate}:${gate.label}:${index}`} className={gate.ok ? "ok" : "failed"}>
                <span className="done-receipt-mark" aria-label={gate.ok ? "Passed" : "Failed"}>{gate.ok ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : <X size={12} strokeWidth={2.6} aria-hidden="true" />}</span>
                <span className="done-receipt-gate">
                  {gate.gate === "check" ? <code>{gate.label}</code> : gate.label}
                  <span className="done-receipt-detail">{gate.detail}{gate.durationMs !== undefined ? ` · ${formatDuration(gate.durationMs)}` : ""}</span>
                  {!gate.ok && gate.output ? <pre className="done-receipt-output">{gate.output}</pre> : null}
                </span>
              </li>
            ))}
          </ul>
          {receipt.audit ? (
            <div className="done-receipt-audit">
              <p className="done-receipt-audit-head">Acceptance criteria · judged by {humanizeModelLabel(receipt.audit.modelId)}, not a check</p>
              <ul className="done-receipt-gates" aria-label="Acceptance criteria">
                {receipt.audit.criteria.map((entry, index) => (
                  <li key={`${index}:${entry.criterion}`} className={entry.verdict === "met" ? "ok" : entry.verdict === "unmet" ? "failed" : "unverified"}>
                    <span className="done-receipt-mark" aria-label={VERDICT_LABEL[entry.verdict]}>
                      {entry.verdict === "met" ? <Check size={12} strokeWidth={2.6} aria-hidden="true" /> : entry.verdict === "unmet" ? <X size={12} strokeWidth={2.6} aria-hidden="true" /> : <CircleHelp size={12} aria-hidden="true" />}
                    </span>
                    <span className="done-receipt-gate">
                      {entry.criterion}
                      <span className="done-receipt-detail">{VERDICT_LABEL[entry.verdict]} · {entry.evidence}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {receipt.files.length ? (
            <ul className="done-receipt-files" aria-label="Changed files">
              {receipt.files.map((file) => <li key={file.path}><code>{file.path}</code><span className="done-receipt-delta">+{file.added} −{file.removed}</span></li>)}
            </ul>
          ) : null}
        </div>
      )}</Collapse>
      <div className="done-receipt-foot">
        <button type="button" className="suggestion-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          <ChevronRight size={12} className="suggestion-chevron" aria-hidden="true" />
          {open ? "Hide details" : "Show details"}
        </button>
        <span className="grow" />
        <button type="button" className="ghost-btn small" onClick={() => { void copyText(receipt.markdown).then((ok) => { if (ok) { setCopied(true); window.setTimeout(() => setCopied(false), 1_500); } }); }}>
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}{copied ? "Copied" : "Copy as Markdown"}
        </button>
      </div>
    </section>
  );
}

export const DoneReceiptCard = memo(DoneReceiptCardView);
