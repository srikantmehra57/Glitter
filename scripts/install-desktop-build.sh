#!/usr/bin/env bash
set -euo pipefail

root=$(cd "$(dirname "$0")/.." && pwd)
target="$root/apps/desktop/src-tauri/target"
built="$target/release/bundle/macos/Glitter.app"
installed="/Applications/Glitter.app"
legacy="/Applications/Muse Code.app"

if [[ $(uname -s) != Darwin || ! -d "$built" ]]; then
  printf '%s\n' "Build the macOS app before installing it." >&2
  exit 1
fi

identifier=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$built/Contents/Info.plist")
if [[ "$identifier" != com.glitter.desktop || ! -x "$built/Contents/MacOS/glitter" ]]; then
  printf '%s\n' "The release bundle is not a runnable Glitter app." >&2
  exit 1
fi

# Finish the full copy before asking either running app to quit. Keeping
# the staged directory extensionless prevents a second Launch Services entry.
stage=$(mktemp -d /Applications/.glitter-install.XXXXXXXX)
trap 'if [[ -e "$stage/bundle" ]]; then /usr/bin/trash "$stage/bundle"; fi; rmdir "$stage"' EXIT
/usr/bin/ditto "$built" "$stage/bundle"
/usr/bin/codesign --verify --deep --strict "$stage/bundle"

/usr/bin/osascript -l JavaScript <<'JXA'
ObjC.import("AppKit");

function instances() {
  return ["com.glitter.desktop", "com.musecode.desktop"].flatMap(
    (id) => $.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).js,
  );
}

for (const app of instances()) app.terminate;
for (let attempt = 0; attempt < 50; attempt += 1) {
  if (instances().length === 0) break;
  $.NSThread.sleepForTimeInterval(0.2);
}
if (instances().length) throw Error("Quit Glitter and Muse Code before replacing the app.");
JXA

to_trash() {
  if [[ -e "$1" || -L "$1" ]]; then
    /usr/bin/trash "$1"
  fi
}

to_trash "$installed"
to_trash "$legacy"
/bin/mv "$stage/bundle" "$installed"
to_trash "$built"
to_trash "$target/release/bundle/macos/Muse Code.app"

if [[ -d "$target/debug/bundle" ]]; then
  while IFS= read -r -d '' duplicate; do
    to_trash "$duplicate"
  done < <(/usr/bin/find "$target/debug/bundle" -type d \( -name 'Glitter.app' -o -name 'Muse Code.app' \) -prune -print0)
fi
/usr/bin/open "$installed"
