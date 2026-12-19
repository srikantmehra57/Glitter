/**
 * What kind of file a path names, from its name alone, so lists can show a
 * file's type at a glance (code, data, an image…) instead of one generic page.
 * Pure: the icon and tint for each kind are chosen by `FileIcon`.
 */
export type FileKind =
  | "code" | "markup" | "style" | "data" | "config" | "doc" | "text" | "image" | "video" | "audio"
  | "archive" | "shell" | "lock" | "key" | "sheet" | "test";

const BY_NAME: Record<string, FileKind> = {
  "package.json": "config", "tsconfig.json": "config", "cargo.toml": "config", "dockerfile": "config", "makefile": "shell",
  ".gitignore": "config", ".gitattributes": "config", ".editorconfig": "config", ".npmrc": "config", ".nvmrc": "config", ".env": "key",
  "license": "doc", "licence": "doc", "readme": "doc", "changelog": "doc",
};

const BY_EXT: Record<string, FileKind> = {
  ts: "code", tsx: "code", js: "code", jsx: "code", mjs: "code", cjs: "code", rs: "code", py: "code", go: "code", rb: "code", java: "code",
  kt: "code", swift: "code", c: "code", h: "code", cpp: "code", cc: "code", hpp: "code", cs: "code", php: "code", lua: "code", dart: "code",
  scala: "code", zig: "code", vue: "code", svelte: "code", ex: "code", exs: "code", elm: "code", hs: "code", sql: "code",
  html: "markup", htm: "markup", xml: "markup", svg: "image",
  css: "style", scss: "style", sass: "style", less: "style",
  json: "data", jsonc: "data", json5: "data", ndjson: "data", jsonl: "data", yaml: "data", yml: "data", toml: "config", ini: "config", conf: "config", cfg: "config", plist: "config",
  md: "doc", mdx: "doc", rst: "doc", adoc: "doc", pdf: "doc", docx: "doc", doc: "doc", rtf: "doc",
  txt: "text", log: "text",
  png: "image", jpg: "image", jpeg: "image", gif: "image", webp: "image", avif: "image", ico: "image", icns: "image", bmp: "image", heic: "image",
  mp4: "video", mov: "video", webm: "video", mkv: "video", avi: "video",
  mp3: "audio", wav: "audio", flac: "audio", ogg: "audio", m4a: "audio", aac: "audio",
  zip: "archive", tar: "archive", gz: "archive", tgz: "archive", bz2: "archive", xz: "archive", "7z": "archive", rar: "archive", dmg: "archive",
  sh: "shell", bash: "shell", zsh: "shell", fish: "shell", ps1: "shell", bat: "shell", cmd: "shell",
  lock: "lock", pem: "key", key: "key", crt: "key", p12: "key",
  csv: "sheet", tsv: "sheet", xlsx: "sheet", xls: "sheet", numbers: "sheet",
};

export function fileKind(path: string): FileKind {
  const name = (path.split(/[\\/]/).filter(Boolean).pop() ?? path).toLowerCase();
  if (BY_NAME[name]) return BY_NAME[name];
  if (/\.(test|spec)\.[a-z0-9]+$/.test(name)) return "test";
  if (name.startsWith(".env")) return "key";
  if (/-lock\.|\.lock$/.test(name)) return "lock";
  const base = name.replace(/\.[^.]+$/, "");
  if (BY_NAME[base]) return BY_NAME[base];
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1) : "";
  return BY_EXT[ext] ?? "text";
}
