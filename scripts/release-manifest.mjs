#!/usr/bin/env node
/**
 * Release manifest for D3.1. Turns the bundle Tauri signed into the two files
 * the release workflow publishes:
 *
 *   latest.json     the update feed (`version`, `pub_date`, `notes`, `platforms`)
 *   SHA256SUMS.txt  one line per artifact, for the release page and mirror checks
 *
 * The signature is read from the `.sig` file the CLI wrote next to the
 * artifact, never from anything the caller supplies: an unsigned artifact
 * cannot produce a feed entry.
 *
 * Usage:
 *   node scripts/release-manifest.mjs \
 *     --dir apps/desktop/src-tauri/target/release/bundle/macos \
 *     --version 0.2.0 --tag v0.2.0 --target darwin-aarch64 \
 *     [--notes-file notes.md] [--channel beta] [--out-dir <path>]
 */
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/** The updater's own platform keys (`tauri_plugin_updater::target`). */
export const TARGETS = ["darwin-aarch64", "darwin-x86_64"];
const REPOSITORY = "srikantmehra57/Glitter";
const NOTES_MAX = 4_000;

export function releaseUrl(tag, file) {
  if (!/^[A-Za-z0-9._-]+$/.test(tag)) throw new Error(`Invalid release tag: ${tag}`);
  if (!/^[A-Za-z0-9._-]+$/.test(file)) throw new Error(`Invalid artifact name: ${file}`);
  return `https://github.com/${REPOSITORY}/releases/download/${tag}/${file}`;
}

/** A semantic version with no build metadata that the updater can compare. */
export function checkedVersion(version) {
  const clean = String(version ?? "").trim().replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(clean)) {
    throw new Error(`Not a release version: ${JSON.stringify(version)}`);
  }
  return clean;
}

/** Beta tags carry a prerelease suffix so a beta can never outrank stable. */
export function channelAccepts(channel, version) {
  const prerelease = version.includes("-");
  if (channel === "beta") return true;
  if (channel === "stable") return !prerelease;
  throw new Error(`Unknown channel: ${channel}`);
}

export function manifest({ version, tag, target, artifact, signature, notes, pubDate }) {
  if (!TARGETS.includes(target)) throw new Error(`Unsupported target: ${target}`);
  const trimmed = typeof signature === "string" ? signature.trim() : "";
  if (!trimmed) throw new Error("Refusing to publish an update without a signature.");
  return {
    version,
    pub_date: pubDate,
    notes: typeof notes === "string" ? notes.slice(0, NOTES_MAX) : "",
    platforms: {
      [target]: { signature: trimmed, url: releaseUrl(tag, artifact) },
    },
  };
}

export async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash("sha256").update(bytes).digest("hex");
}

/** Pick the signed updater artifact for a target, failing closed when any half is missing. */
export async function findArtifact(directory) {
  const entries = await readdir(directory);
  const artifacts = entries.filter((name) => name.endsWith(".app.tar.gz")).sort();
  if (artifacts.length !== 1) {
    throw new Error(`Expected exactly one .app.tar.gz in ${directory}, found ${artifacts.length}.`);
  }
  const artifact = artifacts[0];
  const signatureFile = `${artifact}.sig`;
  if (!entries.includes(signatureFile)) {
    throw new Error(`Missing ${signatureFile}: the bundle was not signed, so it cannot be published.`);
  }
  const signature = (await readFile(join(directory, signatureFile), "utf8")).trim();
  if (!signature) throw new Error(`Empty ${signatureFile}.`);
  return { artifact, signature };
}

function argument(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

/**
 * The `## [version]` body from CHANGELOG.md, without its heading. Empty when
 * the version has no entry yet, so a release never invents notes.
 */
export function changelogNotes(text, version) {
  const lines = String(text ?? "").split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim().startsWith(`## [${version}]`));
  if (start === -1) return "";
  const body = [];
  for (const line of lines.slice(start + 1)) {
    if (line.startsWith("## ")) break;
    if (line.trim() === "" && body.length === 0) continue;
    if (line.trim() === "" && body[body.length - 1] === "") continue;
    body.push(line);
  }
  return body.join("\n").trim();
}

async function main() {
  const directory = resolve(argument("dir", "apps/desktop/src-tauri/target/release/bundle/macos"));
  const version = checkedVersion(argument("version", process.env.GLITTER_VERSION));
  const tag = argument("tag", `v${version}`);
  const target = argument("target", "darwin-aarch64");
  const channel = argument("channel", "stable");
  if (!channelAccepts(channel, version)) {
    throw new Error(`${version} is a prerelease, so it cannot be published to the stable feed.`);
  }
  const outDir = resolve(argument("out-dir", directory));
  const notesPath = argument("notes-file", null);
  const notes = notesPath
    ? await readFile(resolve(notesPath), "utf8")
    : changelogNotes(await readFile(resolve("CHANGELOG.md"), "utf8"), version);
  const notesOut = argument("notes-out", null);
  if (notesOut) await writeFile(resolve(notesOut), `${notes || `Glitter ${version}.`}\n`);
  const { artifact, signature } = await findArtifact(directory);
  const feed = manifest({ version, tag, target, artifact, signature, notes, pubDate: new Date().toISOString() });
  const json = `${JSON.stringify(feed, null, 2)}\n`;
  await writeFile(join(outDir, "latest.json"), json);
  // Every file the release carries, including the signed updater artifact, so a
  // mirror can verify what it downloaded.
  const sums = [];
  for (const name of (await readdir(directory)).sort()) {
    if (!/\.(app\.tar\.gz|dmg)$/.test(name)) continue;
    sums.push(`${await sha256File(join(directory, name))}  ${name}`);
  }
  if (!sums.length) throw new Error(`No release artifacts found in ${directory}.`);
  await writeFile(join(outDir, "SHA256SUMS.txt"), `${sums.join("\n")}\n`);
  console.log(`latest.json  ${tag} ${channel} ${target} ${artifact}`);
  console.log(`SHA256SUMS   ${sums.length} artifact(s)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`release-manifest: ${error.message}`);
    process.exit(1);
  });
}
