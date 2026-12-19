#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
  printf '%s\n' "Usage: replay-local.sh RUN_DIR LLAMA_SERVER WORKER_GGUF" >&2
  exit 2
fi
directory=$1
engine=$2
worker=$3
driver=$(cd "$(dirname "$0")" && pwd)
pid=
stop() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
    pid=
  fi
}
cleanup() {
  stop
  rm -f "$directory/api-key"
}
trap cleanup EXIT

[[ -f "$directory/manifest.json" && -x "$engine" && -r "$worker" ]]
export GLITTER_EVAL_API_TOKEN
GLITTER_EVAL_API_TOKEN=$(python3 -c 'from secrets import token_urlsafe; print(token_urlsafe(32))')
printf '%s\n' "$GLITTER_EVAL_API_TOKEN" > "$directory/api-key"
chmod 600 "$directory/api-key"

serve() {
  local role=$1 port=$2 weights=$3 context=$4 slots=$5
  "$engine" --host 127.0.0.1 --port "$port" --model "$weights" --alias "$role" \
    --api-key-file "$directory/api-key" --no-ui --no-webui-mcp-proxy --ctx-size "$context" \
    --parallel "$slots" --no-context-shift > "$directory/$role-server.log" 2>&1 &
  pid=$!
  for ((attempt = 0; attempt < 120; attempt++)); do
    if curl -H "Authorization: Bearer $GLITTER_EVAL_API_TOKEN" --noproxy '*' --silent --fail --max-time 2 "http://127.0.0.1:$port/health" >/dev/null; then
      return
    fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 1
  done
  tail -n 12 "$directory/$role-server.log" >&2
  return 1
}

serve worker 17848 "$worker" 49152 3
python3 -B "$driver/run.py" workers "$directory"
stop
python3 -B "$driver/audit.py" "$directory"
python3 -B "$driver/run.py" probe "$directory"
/usr/bin/swiftc -module-cache-path "$directory/swift-cache" "$driver/Judge.swift" -o "$directory/judge-bin"
python3 -B "$driver/run.py" judge "$directory"
stop
python3 -B "$driver/run.py" score "$directory"
