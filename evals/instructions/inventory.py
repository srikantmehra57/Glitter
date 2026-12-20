#!/usr/bin/env python3
"""Export a file manifest and a source-anchored classification of text claims."""
import argparse
from collections import Counter
import csv
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[2]
DOC = re.compile(r"\.(md|mdc|mdx|rst|adoc|txt|instructions)$|(?:^|/)(LICENSE|\.cursorrules|\.windsurfrules)$", re.I)
RULE = re.compile(r"(?:^|/)(?:\.cursor|\.agents|\.codex|\.claude|\.github/instructions|skills)/.*\.(md|mdc|rules|instructions)$", re.I)
PROMPTS = {
    "packages/glitter-harness/src/harness/playbooks.ts": (r'^    "', r"^export const PLAYBOOKS_PROMPT"),
    "packages/glitter-harness/src/harness/host.ts": (r"systemPrompt|systemText|systemParts|You are |Your role |prompt:",),
    "packages/glitter-harness/src/harness/context-engine.ts": (r"systemPrompt|systemText|systemParts|You are |Your role |prompt:",),
    "packages/glitter-harness/src/harness/turn-router.ts": (r"systemPrompt|systemText|systemParts|You are |Your role |prompt:",),
    "packages/glitter-harness/src/harness/orchestrator/prompts.ts": (r".+",),
    "packages/glitter-harness/src/harness/checklist.ts": (r'note from the harness|The user chose|Resume the remaining|Continue with the next',),
    "packages/glitter-harness/src/harness/compaction.ts": (r'You are |Summary prompt|COMPACTION_PROMPT',),
    "packages/glitter-harness/src/harness/skills.ts": (r'To use a skill|load_skill|skill guidance|Available skills',),
    "packages/glitter-harness/src/protocol.ts": (r'CONTINUE_PROMPT',),
}
RESTATE = "restates code or types"
ENFORCE = "mechanically enforceable"
JUDGE = "irreducible judgment call"


def tracked_files():
    output = subprocess.check_output(["git", "-c", "core.fsmonitor=false", "ls-files", "-co",
                                      "--exclude-standard", "-z"], cwd=ROOT)
    return set(output.decode().strip("\0").split("\0"))


def candidates():
    for path in sorted(tracked_files() | PROMPTS.keys()):
        if path in PROMPTS or DOC.search(path) or RULE.search(path):
            yield path, True
    # Local documents are counted separately. Tool receipts and IDE worktrees
    # are generated output, not project instructions.
    for directory in (".superdesign", ".zcode/plans", ".cursor", ".agents", ".codex", ".claude"):
        if (ROOT / directory).is_dir():
            for path in sorted((ROOT / directory).rglob("*")):
                relative = path.relative_to(ROOT).as_posix()
                if path.is_file() and "worktrees" not in path.parts and relative not in tracked_files() and (DOC.search(relative) or RULE.search(relative)):
                    yield relative, False


def blocks(text):
    """Keep source locations for list items, table rows, sentences and examples."""
    section = ""
    pending = []
    start = 0
    fence = None

    def emit():
        if pending:
            joined = " ".join(pending).strip()
            for claim in re.split(r"(?<=[.!?])\s+(?=[A-Z][a-z])|;\s+(?=[A-Za-z])", joined):
                yield start, section, claim
        pending.clear()

    for line_no, raw in enumerate(text.splitlines(), 1):
        line = raw.strip()
        if line.startswith(("```", "~~~")):
            yield from emit()
            fence = None if fence else line[:3]
            continue
        if fence:
            if line:
                yield line_no, section, line
            continue
        if line.startswith("#"):
            yield from emit()
            section = line.lstrip("# ")
            continue
        if re.fullmatch(r"[-|:\s]+", line or "-"):
            yield from emit()
            continue
        if re.match(r"^(?:\||[-*+]\s|\d+\.\s|>\s|name:|description:)", line):
            yield from emit()
        if not pending:
            start = line_no
        pending.append(line)
        if line.startswith(("|", "name:", "description:")):
            yield from emit()
    yield from emit()


def classify(path, section, claim):
    value = claim.lower()
    title = section.lower()
    if re.search(r"^(?:\|\s*)?(?:token|use|process|suite|script|file)\s*\|", value):
        return RESTATE, "Table headings"
    if path.endswith("SKILL.md") and value.startswith(("name:", "description:")):
        return RESTATE, "Catalog/skill discovery metadata"
    if re.search(r"node --test.*cargo test|npm run verify|run every gate|heavy gates|package.*must agree", value):
        return ENFORCE, "package.json verify order and .github/workflows/ci.yml"
    if re.search(r"16px.*(?:composer|buffer)|(?:composer|buffer).*16px|beneath the composer|composer is the final", value):
        return ENFORCE, "tests/composer-layout.test.mjs and ThreadView.test.tsx"
    if re.search(r"aria-label|accessible name|colour contrast|color contrast|wcag aa|4\.5:1", value):
        return ENFORCE, "scripts/check-a11y.mjs and scripts/check-contrast.mjs"
    if re.search(r"preview mock|mock answer|allowlist entry|strict dto|typed dto|deny_unknown_fields", value):
        return ENFORCE, "tests/bridge-parity.test.mjs and apps/desktop/src-tauri/src/dto.rs"
    if re.search(r"version.manifest|six manifests|check:versions", value):
        return ENFORCE, "scripts/check-versions.mjs"
    if re.search(r"third_party_notices|check:notices", value):
        return ENFORCE, "scripts/generate-third-party-notices.mjs"
    if re.search(r"(?:/applications/|\bditto\b|move (?:copies|the bundle) to the trash|quit the running glitter)", value) and path == "AGENTS.md":
        return ENFORCE, "npm run build:install"
    if path.endswith("AGENT_GUIDE.md") and title == "where things live":
        return RESTATE, "Module and symbol paths named in the source row"
    if path == "docs/ARCHITECTURE.md" and (title in {"module map", "processes", "request and event flow", "state and persistence", "browser preview mode", "controlled browser"}
                                           or title.startswith(("`apps/", "`packages/"))):
        return RESTATE, "Runtime entry points, manifest and types described in the source"
    if (path == "DESIGN.md" and re.search(r"token ladders|ladder \(|tonal token|reference implementations|completed baseline", title)
            or re.search(r"\b(?:border-radius|background|font-size|box-shadow|grid-row|margin):", value)):
        return RESTATE, "apps/desktop/src/styles.css and apps/desktop/src/settings.css"
    if re.search(r"do not.*(?:hardcod|disable (?:lint|tests)|@ts-ignore)|no (?:explicit any|@ts-ignore)|always use .*timeout|^\s*- \*\*(?:shell|requires|returns|format)", value):
        return ENFORCE, "Static or targeted test candidate"
    if path == "docs/REMEDIATION_PLAN.md" and title == "findings register":
        return ENFORCE, "Diagnostic claim should have a focused regression; evidence state is in the source row"
    if path == "docs/DEVELOPMENT.md" and title in {"commands", "tests", "prerequisites", "environment variables"} and value.startswith(("|", "`npm", "npm ")):
        return RESTATE, "package.json, CI and runtime configuration"
    if path == "docs/TOOL_AUTHORING.md" and re.search(r"the host|registry|toolproduced|hook|concurrencysafe|workspaceTrusted", claim, flags=re.I):
        return RESTATE, "harness/host.ts, registry.ts and tools.ts; authority choices remain contextual"
    if path.endswith("SKILL.md") and re.search(r"^(?:[0-9]+\. )?(?:run|measure|rerun|test|do not use|use (?:getby|page\.route)|subject length)|\b(?:\d+px|\d+ms|\d+ characters|locator|compile|unit test)\b", value):
        return ENFORCE, "Task or product-specific check candidate; generic thresholds require a defined target"
    if re.search(r"\b(?:release history|verification date|prior art|decision|trade.off|future|defer|roadmap|rationale|when needed)\b", value) or path == "docs/DECISIONS.md":
        return JUDGE, "Decision, provenance or prioritization"
    return JUDGE, "Qualitative guidance, human context or needs individual confirmation"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("destination", type=Path)
    parser.add_argument("--snapshot", type=Path)
    args = parser.parse_args()
    args.destination.mkdir(parents=True, exist_ok=True)
    with (args.destination / "files.csv").open("w", newline="") as files, (args.destination / "claims.csv").open("w", newline="") as claims:
        manifest = csv.writer(files)
        manifest.writerow(["file", "origin", "bytes", RESTATE, ENFORCE, JUDGE, "scope"])
        ledger = csv.writer(claims)
        ledger.writerow(["file", "origin", "source_line", "section", "claim_index", "classification", "basis"])
        for path, tracked in candidates():
            original = ROOT / path
            snapshot = args.snapshot / path if args.snapshot else original
            source = snapshot if snapshot.is_file() and path != "AGENTS.md" else original
            if not source.is_file():
                continue
            data = source.read_bytes()
            text = data.decode("utf-8", errors="replace")
            if path in PROMPTS:
                rows = ((number, "Embedded prompt", line) for number, line in enumerate(text.splitlines(), 1)
                        if any(re.search(pattern, line, re.I) for pattern in PROMPTS[path]))
                scope = "embedded prompt, bytes include surrounding code"
            elif path in {"LICENSE", "THIRD_PARTY_NOTICES.md", "apps/desktop/src-tauri/resources/THIRD_PARTY_LICENSES.txt"}:
                rows = []
                scope = "legal or generated record"
            else:
                rows = blocks(text)
                scope = "repository document" if tracked else "ignored local document"
            counts = Counter()
            origin = "tracked/input" if tracked else "local ignored"
            for index, (line, section, claim) in enumerate(rows, 1):
                classification, basis = classify(path, section, claim)
                counts[classification] += 1
                ledger.writerow([path, origin, line, section, index, classification, basis])
            manifest.writerow([path, origin, len(data), counts[RESTATE], counts[ENFORCE], counts[JUDGE], scope])


if __name__ == "__main__":
    main()
