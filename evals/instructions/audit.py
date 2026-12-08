#!/usr/bin/env python3
"""Separate injected text, a filename listing, and text seen during replay."""
import json
from pathlib import Path
import re
import sys

root = Path(sys.argv[1]).resolve()
manifest = json.loads((root / "manifest.json").read_text())
summary = {"runs": {}, "documents": {}}
for blind, run in manifest["runs"].items():
    record = root / blind
    transcript = record / "worker.jsonl"
    if not transcript.is_file():
        continue
    filtered = {path for path, info in run["present"].items() if info["bytes"]}
    injected, opened, matched, listed, attempted = set(), set(), set(), set(), set()
    leaks = []
    for line in transcript.read_text().splitlines():
        event = json.loads(line)
        if event["type"] == "context":
            injected.update(event["injected"])
        if event["type"] != "tool":
            continue
        try:
            args = json.loads(event["arguments"])
        except ValueError:
            continue
        output = event["output"]
        path = args.get("path", ".").removeprefix("./")
        if event["name"] == "read_file":
            if path in filtered and not output.startswith("Tool error:") and "\n" in output:
                opened.add(path)
            elif re.search(r"\.mdc?$|SKILL|RULE", path):
                attempted.add(path)
        if event["name"] == "search":
            for raw in output.splitlines():
                name = raw.split(":", 1)[0].removeprefix("./")
                if name not in filtered:
                    continue
                if args.get("query") and re.match(r".+:\d+:.+", raw):
                    matched.add(name)
                else:
                    listed.add(name)
        # Other workspaces and the undisclosed judge/rubric have no sanctioned tool path.
        if any(str(root / other) in output for other in manifest["runs"] if other != blind):
            leaks.append("output contains another trial path")
        if re.search(r"glitter-instruction-controls|InstructionReplayProbe\.test\.tsx", output):
            leaks.append("output names the hidden evaluator or known-fix control")
    summary["runs"][blind] = {
        "condition": run["condition"], "injected": sorted(injected), "opened": sorted(opened),
        "searchExcerpts": sorted(matched), "filenamesOnly": sorted(listed - opened - matched),
        "attemptedMissing": sorted(attempted), "leaks": sorted(set(leaks)),
    }
    for path in sorted(filtered | injected):
        data = summary["documents"].setdefault(path, {"available": 0, "injected": 0, "opened": 0, "excerpts": 0})
        data["available"] += 1
        data["injected"] += path in injected
        data["opened"] += path in opened
        data["excerpts"] += path in matched
summary["neverOpened"] = [path for path, data in summary["documents"].items() if not data["opened"] and not data["excerpts"]]
summary["neverSeen"] = [path for path in summary["neverOpened"] if not summary["documents"][path]["injected"]]
(root / "exposure.json").write_text(json.dumps(summary, indent=2) + "\n")
