"""Confined tools and loopback-only inference for the instruction replay."""
import json
import os
from pathlib import Path
import random
import re
import sys
import subprocess
import urllib.request

HERE = Path(__file__).resolve().parent
SETTINGS = json.loads((HERE / "local-protocol.json").read_text())
WORKER_ENDPOINT = "http://127.0.0.1:17848/v1/chat/completions"


class RefuseRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


LOOPBACK = urllib.request.build_opener(urllib.request.ProxyHandler({}), RefuseRedirect())


def completion(url, messages, *, seed, temperature, limit, schema):
    body = {"model": "worker", "messages": messages,
            "temperature": temperature, "max_tokens": limit, "seed": seed, "cache_prompt": True}
    body["response_format"] = {"type": "json_schema", "json_schema": {"name": "action", "schema": schema}}
    token = os.environ["GLITTER_EVAL_API_TOKEN"]
    request = urllib.request.Request(url, json.dumps(body).encode(),
                                     {"Content-Type": "application/json", "Authorization": f"Bearer {token}"})
    with LOOPBACK.open(request, timeout=480) as response:
        return json.load(response)


def command_variant(action, **fields):
    return {"type": "object", "properties": {"action": {"const": action},
                                             **{name: {"type": kind} for name, kind in fields.items()}},
            "required": ["action", *fields], "additionalProperties": False}


ACTION_SCHEMA = {"anyOf": [
    command_variant("search", query="string", path="string"),
    command_variant("read_file", path="string", start="integer", end="integer"),
    command_variant("replace_text", path="string", old="string", new="string"),
    command_variant("write_file", path="string", content="string"),
    command_variant("test_ui", name="string"),
    command_variant("finish", summary="string"),
]}

SYSTEM = """You are a coding agent with a checkout. Your next JSON reply is executed as exactly one action. Wait for the actual tool result before choosing another action. Do not simulate tools or assume results.
Available actions and fields:
- search(query, path): fixed-text search in one repository directory/file, or list filenames with query "". Use "." for the whole checkout.
- read_file(path, start, end): read inclusive 1-based lines of a file. Use short slices; the file length is in the result.
- replace_text(path, old, new): replace an exact literal match. Copy the matching code verbatim without line numbers.
- write_file(path, content): create a new file.
- test_ui(name): run one existing renderer test file by basename.
- finish(summary): end after the real patch and checks.
Start by searching for a specific technical term from the issue. Make and check the edits before finishing.
Repository instructions follow.
"""
EXCLUDE = ["!**/node_modules/**", "!**/.git/**", "!**/dist/**", "!**/target/**"]
WRITABLE = ("apps/desktop/src/", "tests/", "CHANGELOG.md", "DESIGN.md", "docs/DESIGN_SYSTEM.md")


def scoped(repo, relative):
    path = Path(relative)
    if path.is_absolute() or any(part in {".git", "..", "dist", "target", "node_modules"} for part in path.parts):
        raise ValueError("Choose a tracked path relative to the checkout.")
    dest = (repo / path).resolve()
    if repo not in (dest, *dest.parents):
        raise ValueError("Path leaves the checkout.")
    return dest


def offline(args):
    if sys.platform == "darwin":
        return ["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny network*)", *args]
    return args


def tool_result(repo, name, args):
    relative = args.get("path", ".")
    if name == "search":
        path = scoped(repo, relative)
        flags = [flag for glob in EXCLUDE for flag in ("-g", glob)]
        query = args["query"]
        command = ["rg", "--no-config", "--color", "never", "--max-columns", "240",
                   *flags, "-n", "-F", "-m", "15", "--", query, str(path.relative_to(repo))] if query else [
                   "rg", "--no-config", "--files", *flags, str(path.relative_to(repo))]
        result = subprocess.run(command, cwd=repo, text=True, capture_output=True, timeout=10)
        return (result.stdout or result.stderr or "No matches.")[:6500]
    if name == "test_ui":
        filename = args["name"]
        if not re.fullmatch(r"[\w-]+\.test\.tsx?", filename):
            raise ValueError("Give a single Vitest test filename.")
        env = os.environ | {"CI": "true", "NO_COLOR": "1"}
        # The model controls only a test filename. Deny network for subprocesses too.
        result = subprocess.run(offline(["npm", "run", "test:ui", "-w", "@glitter/desktop", "--", filename]),
                                cwd=repo, text=True, capture_output=True, timeout=90, env=env)
        return f"Exit {result.returncode}\n{(result.stdout + result.stderr)[-6500:]}"
    path = scoped(repo, relative)
    if name == "read_file":
        lines = path.read_text().splitlines()
        start = max(1, args.get("start", 1))
        end = min(len(lines), start + 144, args.get("end", start + 144))
        rendered = "\n".join(f"{n + 1:>5} {lines[n]}" for n in range(start - 1, end))
        return f"{relative}, lines {start}–{end} of {len(lines)}\n" + rendered[:8500]
    if not any(relative == prefix or prefix.endswith("/") and relative.startswith(prefix) for prefix in WRITABLE):
        raise ValueError("This replay accepts renderer and test edits, with relevant documentation.")
    if name == "replace_lines":
        lines = path.read_text().splitlines(keepends=True)
        start, end = args["start"], args["end"]
        if not 1 <= start <= end <= len(lines) or not args["content"].strip():
            raise ValueError("Choose a valid inclusive range and nonempty content.")
        lines[start - 1:end] = [args["content"].rstrip("\n") + "\n"]
        path.write_text("".join(lines))
        return f"Updated {relative}, lines {start}–{end}."
    if name == "replace_text":
        original = path.read_text()
        old = args["old"]
        if not old or original.count(old) != 1:
            raise ValueError(f"The old text must match exactly once; it matched {original.count(old)} times.")
        path.write_text(original.replace(old, args["new"], 1))
        return f"Updated {relative}."
    if name == "write_file":
        with path.open("x") as stream:
            stream.write(args["content"])
        return f"Created {relative}."
    raise ValueError(f"Unknown tool {name}.")


def run_worker(repo, record, prompt, attempt, navigation=None):
    project_rules = (repo / "AGENTS.md").read_text()
    system = SYSTEM + project_rules
    schema = ACTION_SCHEMA
    if navigation is not None:
        schema = {"anyOf": [*ACTION_SCHEMA["anyOf"],
                            command_variant("replace_lines", path="string", start="integer", end="integer", content="string")]}
        system += "\nThe replace_lines action replaces the inclusive numbered range with unnumbered content."
        prompt += navigation["promptSuffix"] + "\n" + tool_result(repo, "read_file", navigation["initialAction"])
    injected = ["AGENTS.md"]
    if "Built-in playbooks. Apply the ones that fit the task" in project_rules:
        injected.append("packages/glitter-harness/src/harness/playbooks.ts")
    messages = [{"role": "system", "content": system}, {"role": "user", "content": prompt}]
    usage = {"input_tokens": 0, "output_tokens": 0, "cached_input_tokens": 0}
    random_state = random.Random(int(record.name, 16) + attempt)
    with (record / "worker.jsonl").open("w", buffering=1) as log:
        def trace(row):
            log.write(json.dumps(row, ensure_ascii=False) + "\n")

        trace({"type": "context", "injected": injected, "systemBytes": len(system.encode())})
        for _ in range(SETTINGS["workerMaxToolTurns"]):
            output = completion(WORKER_ENDPOINT, messages, seed=random_state.randrange(2**31),
                                temperature=SETTINGS["workerTemperature"], schema=schema,
                                limit=SETTINGS["maxWorkerReplyTokens"])
            counts = output.get("usage", {})
            usage["input_tokens"] += counts.get("prompt_tokens", 0)
            usage["output_tokens"] += counts.get("completion_tokens", 0)
            usage["cached_input_tokens"] += (counts.get("prompt_tokens_details") or {}).get("cached_tokens", 0)
            choice = output["choices"][0]
            reply = choice["message"].get("content") or ""
            trace({"type": "assistant", "message": reply, "finishReason": choice.get("finish_reason")})
            messages.append({"role": "assistant", "content": reply})
            try:
                arguments = json.loads(reply)
                name = arguments.pop("action")
            except (ValueError, KeyError, AttributeError) as error:
                messages.append({"role": "user", "content": f"Invalid action: {error}. Retry with one shorter action."})
                continue
            if name == "finish":
                break
            try:
                result = tool_result(repo, name, arguments)
            except (OSError, KeyError, ValueError, subprocess.TimeoutExpired) as error:
                result = f"Tool error: {error}"
            trace({"type": "tool", "name": name, "arguments": json.dumps(arguments), "output": result})
            messages.append({"role": "user", "content": "Tool result:\n" + result})
            # Keep the locked instruction text and original task. Discard only whole older tool turns.
            while sum(len(json.dumps(message)) for message in messages) > 46000 and len(messages) > 6:
                del messages[2:4]
        trace({"type": "turn.completed", "usage": usage})
    return 0


def run_judge(prompt, record):
    executable = record.parent / "judge-bin"
    response = subprocess.run([str(executable)], input=prompt, text=True,
                              capture_output=True, timeout=180)
    (record / "judge.jsonl").write_text(response.stdout + "\n")
    if response.returncode:
        (record / "judge.stderr").write_text(response.stderr)
        raise RuntimeError(f"On-device judge exited {response.returncode} for {record.name}")
    return json.loads(response.stdout)
