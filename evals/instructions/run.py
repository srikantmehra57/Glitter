#!/usr/bin/env python3
"""Replay the locked instruction ablation in disposable repositories."""
import concurrent.futures
import hashlib
import io
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import statistics
import subprocess
import sys
import tarfile

import local

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[1]
PROTOCOL = json.loads((HERE / "protocol.json").read_text())
SKILLS = "apps/desktop/src-tauri/catalog/skills/"
DOC_CANDIDATE = re.compile(r"^(?:AGENTS\.md|DESIGN\.md|README\.md|\.github/SECURITY\.md|apps/website/README\.md|docs/.+\.md|evals/(?:harness|orchestrator)/README\.md|apps/desktop/src-tauri/catalog/skills/.+/SKILL\.md)$")
GIT_ENV = {"GIT_CONFIG_NOSYSTEM": "1", "GIT_CONFIG_GLOBAL": "/dev/null"}


def command(args, cwd=REPO, **options):
    return subprocess.run(args, cwd=cwd, check=True, capture_output=True, **options).stdout


def git(directory, *args):
    return command(["git", "-c", "core.fsmonitor=false", "-c", "user.name=Eval", "-c",
                    "user.email=eval@localhost", *args], directory, env=os.environ | GIT_ENV)


def write_json(path, value):
    path.write_text(json.dumps(value, indent=2) + "\n")


def clone_dependencies(repo):
    for path in ("node_modules", "apps/desktop/node_modules", "apps/website/node_modules",
                 "packages/glitter-harness/node_modules"):
        source = REPO / path
        if source.is_dir():
            command(["cp", "-cR", str(source), str(repo / path)])


def prepare(root, guidance=REPO, navigation=False):
    root.mkdir(mode=0o700)
    archive = git(REPO, "archive", PROTOCOL["replayParent"])
    tracked = git(REPO, "ls-files", "-z") + git(REPO, "ls-tree", "-r", "--name-only", "-z", PROTOCOL["replayParent"])
    paths = sorted(set(tracked.decode().split("\0")))
    snapshot = {path: (guidance / path).read_bytes() for path in paths
                if DOC_CANDIDATE.fullmatch(path) and (guidance / path).is_file()}
    playbook = guidance / "packages/glitter-harness/src/harness/playbooks.ts"
    if not playbook.is_file():
        raise SystemExit("Pass the extracted original guidance snapshot to prepare.")
    sections = re.findall(r'^  \["([^"]+)", \[\n(.*?)^  \]\],', playbook.read_text(), re.M | re.S)
    assert len(sections) == 9
    lines = lambda content: [json.loads(line.strip().removesuffix(",")) for line in content.splitlines()]
    extra = ("Built-in playbooks. Apply the ones that fit the task; you do not need to load a skill for them. "
             "An installed skill on the same subject adds depth, and the project's own rules take precedence where they differ.\n\n"
             + "\n\n".join(f"{heading}:\n" + "\n".join(f"- {line}" for line in lines(content))
                           for heading, content in sections))
    manifest = {"localPreregistration": hashlib.sha256((HERE / "local-protocol.json").read_bytes()).hexdigest(),
                "preregistration": hashlib.sha256((HERE / "protocol.json").read_bytes()).hexdigest(),
                "snapshotBytes": {path: len(data) for path, data in sorted(snapshot.items())},
                "playbookBytes": len(extra.encode()), "runs": {}}
    if navigation:
        path = HERE / "navigation-protocol.json"
        manifest["navigation"] = json.loads(path.read_text())
        manifest["navigationPreregistration"] = hashlib.sha256(path.read_bytes()).hexdigest()
    source_trees = []
    for condition, policy in PROTOCOL["conditions"].items():
        for _ in range(PROTOCOL["replicates"]):
            blind = secrets.token_hex(6)
            record = root / blind
            repo = record / "repo"
            repo.mkdir(parents=True)
            with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
                members = tar.getmembers()
                assert all((item.isdir() or item.isfile()) and not Path(item.name).is_absolute()
                           and ".." not in Path(item.name).parts for item in members)
                tar.extractall(repo, members=members)
            for path, data in snapshot.items():
                target = repo / path
                if path == "AGENTS.md":
                    data = data + b"\n\n" + extra.encode() + b"\n" if condition == "A" else policy["root"].encode()
                elif condition != "A":
                    if path.startswith(SKILLS):
                        if path.split("/")[-2] not in policy["skills"]:
                            data = b""  # Rust include_str! still has a compile-time file.
                    elif path not in policy["docs"]:
                        if target.exists():
                            target.unlink()
                        continue
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(data)
            git(repo, "init", "--initial-branch=main")
            git(repo, "add", "--all")
            git(repo, "commit", "-qm", "Replay baseline")
            clean = git(repo, "status", "--porcelain")
            assert clean == b"" and git(repo, "remote") == b""
            tree = git(repo, "ls-tree", "-rz", "HEAD").decode().split("\0")
            source_trees.append([entry for entry in tree if entry and not DOC_CANDIDATE.fullmatch(entry.split("\t", 1)[1])])
            manifest["runs"][blind] = {
                "condition": condition,
                "baseline": git(repo, "rev-parse", "HEAD").decode().strip(),
                "present": {path: {"bytes": (repo / path).stat().st_size,
                                   "sha256": hashlib.sha256((repo / path).read_bytes()).hexdigest()}
                            for path in snapshot if (repo / path).is_file()},
            }
            clone_dependencies(repo)
    assert all(tree == source_trees[0] for tree in source_trees)
    write_json(root / "manifest.json", manifest)


def events(record, mode):
    return [json.loads(s) for s in (record / f"{mode}.jsonl").read_text().splitlines() if s.startswith("{")]


def workers(root):
    manifest = json.loads((root / "manifest.json").read_text())
    ids = list(manifest["runs"])
    secrets.SystemRandom().shuffle(ids)

    def run(blind):
        record = root / blind
        repo = record / "repo"
        status = 1
        for attempt in range(2):
            try:
                status = local.run_worker(repo, record, PROTOCOL["prompt"], attempt, manifest.get("navigation"))
                break
            except Exception as error:
                (record / f"worker-attempt-{attempt}.stderr").write_text(str(error))
                trace = record / "worker.jsonl"
                if trace.exists():
                    trace.rename(record / f"worker-attempt-{attempt}.jsonl")
                git(repo, "reset", "--hard", manifest["runs"][blind]["baseline"])
                git(repo, "clean", "-fd")
                assert git(repo, "status", "--porcelain") == b""
        (record / "worker.exit").write_text(str(status))
        print(f"{blind} worker exit {status}", flush=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(run, ids))


def clean_diff(repo):
    # Include untracked production/test files while excluding all Markdown and git metadata.
    git(repo, "add", "-N", "--all")
    return git(repo, "diff", "--no-color", "--no-ext-diff", "--no-renames", "--no-prefix", "HEAD",
               "--", ".", ":(exclude,icase,glob)**/*.md", ":(exclude,icase,glob)**/*.mdc").decode().splitlines()


def grade_artifacts(root, blind):
    record = root / blind
    repo = record / "repo"
    diff = "\n".join(line for line in clean_diff(repo) if not line.startswith("index ")) + "\n"
    (record / "blind.diff").write_text(diff)
    build = subprocess.run(local.offline(["npm", "run", "build:ui"]), cwd=repo, capture_output=True, text=True, timeout=240)
    (record / "build.log").write_text(build.stdout + build.stderr)
    dist = repo / "apps/desktop/dist"
    files = list(dist.glob("assets/*"))
    build_ok = build.returncode == 0 and (dist / "index.html").is_file() and any(p.suffix == ".js" for p in files)
    probe = repo / "apps/desktop/src/components/InstructionReplayProbe.test.tsx"
    shutil.copyfile(HERE / "probe.tsx", probe)
    report_path = record / "probes.json"
    try:
        test = subprocess.run(local.offline(["npm", "run", "test:ui", "-w", "@glitter/desktop", "--", probe.name,
                               "--reporter=json", f"--outputFile={report_path}"]), cwd=repo, capture_output=True,
                              text=True, timeout=180)
        (record / "probes.log").write_text(test.stdout + test.stderr)
    finally:
        probe.unlink()
    results = json.loads(report_path.read_text())
    observed = {test["title"]: test["status"] == "passed" for file in results["testResults"]
                for test in file["assertionResults"]}
    checks = {name: observed.get(name, False) for name in PROTOCOL["probePoints"]}
    checks["builds the renderer"] = build_ok
    title = re.search(r"<title>([^<]*)</title>", (dist / "index.html").read_text()) if build_ok else None
    evidence = {"checks": checks, "renderer": {"index": build_ok, "title": title[1] if title else None,
                                                 "jsChunks": sum(p.suffix == ".js" for p in files),
                                                 "cssChunks": sum(p.suffix == ".css" for p in files)}}
    write_json(record / "evidence.json", evidence)
    return diff, evidence


def judge_artifacts(root, blind, diff, evidence):
    record = root / blind
    prompt = ("Score this anonymous Glitter desktop patch independently. Use only the diff and artifact evidence below. "
              "Do not use tools or speculate about its author. Assign 0 or 1 for each of these checks, then return a JSON object "
              "with integer keys scope, regression, maintainability and one short string key reason. "
              "Use 0 for a missing or unobservable criterion.\n\nTask:\n" + PROTOCOL["prompt"].split(" Use the repository documentation")[0]
              + "\n\nRubric:\n" + json.dumps(PROTOCOL["judgePoints"])
              + "\n\nArtifact evidence:\n" + json.dumps(evidence) + "\n\nDiff:\n" + diff)
    (record / "judge-prompt.txt").write_text(prompt)
    result = local.run_judge(prompt, record)
    assert all(type(result[key]) is int and result[key] in (0, 1) for key in PROTOCOL["judgePoints"])
    write_json(record / "judge-score.json", result)


def grade(root, stage):
    manifest = json.loads((root / "manifest.json").read_text())
    ids = list(manifest["runs"])
    secrets.SystemRandom().shuffle(ids)

    def run(blind):
        record = root / blind
        if (record / "worker.exit").read_text() != "0":
            return
        if stage == "probe":
            grade_artifacts(root, blind)
        else:
            judge_artifacts(root, blind, (record / "blind.diff").read_text(),
                            json.loads((record / "evidence.json").read_text()))
        print(f"{blind} {stage} complete", flush=True)

    with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
        list(pool.map(run, ids))


def score(root):
    manifest = json.loads((root / "manifest.json").read_text())
    exposure_path = root / "exposure.json"
    assert exposure_path.is_file(), "Run audit.py before scoring."
    audits = json.loads(exposure_path.read_text())["runs"]
    assert set(audits) == set(manifest["runs"]) and not any(item["leaks"] for item in audits.values())
    totals = {condition: [] for condition in PROTOCOL["conditions"]}
    scores = {}
    for blind, run in sorted(manifest["runs"].items()):
        record = root / blind
        evidence = json.loads((record / "evidence.json").read_text())
        judge = json.loads((record / "judge-score.json").read_text())
        checks = evidence["checks"]
        probes = sum(points for name, points in PROTOCOL["probePoints"].items() if checks[name])
        # An empty diff supplies no evidence for any of the three patch criteria.
        has_patch = bool((record / "blind.diff").read_text().strip())
        judged = sum(judge[key] for key in PROTOCOL["judgePoints"]) if has_patch else 0
        usage = next(row["usage"] for row in events(record, "worker") if row["type"] == "turn.completed")
        totals[run["condition"]].append(probes + judged)
        scores[blind] = {"condition": run["condition"], "probes": probes, "judge": judged, "total": probes + judged,
                         "checks": checks, "hasPatch": has_patch, "rawJudgeDetail": judge, "usage": usage}
    medians = {condition: statistics.median(values) for condition, values in totals.items()}
    winner = "C"
    for larger in ("B", "A"):
        if medians[larger] - medians[winner] >= 2:
            winner = larger
    write_json(root / "score.json", {"winner": winner, "medians": medians, "runs": scores})


if __name__ == "__main__":
    action, destination, *options = sys.argv[1:]
    root = Path(destination).resolve()
    if action == "prepare":
        prepare(root, Path(options[0]).resolve() if options else REPO, "--navigation" in options)
    elif action in ("probe", "judge"):
        grade(root, action)
    else:
        {"workers": workers, "score": score}[action](root)
