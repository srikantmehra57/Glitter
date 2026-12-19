import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { channelAccepts, changelogNotes, checkedVersion, manifest, releaseUrl, sha256File } from "../scripts/release-manifest.mjs";

/**
 * D3.1: the feed an updater trusts is generated, not hand-written. These tests
 * pin the two properties that make it safe to publish: a URL on the one known
 * repository, and a signature that cannot be empty.
 */
const exec = promisify(execFile);
const script = resolve("scripts/release-manifest.mjs");

test("release URLs stay on the known repository and refuse traversal", () => {
  assert.equal(releaseUrl("v0.2.0", "Glitter.app.tar.gz"), "https://github.com/srikantmehra57/Glitter/releases/download/v0.2.0/Glitter.app.tar.gz");
  for (const tag of ["../evil", "v1/../../x", "v1 2", ""]) {
    assert.throws(() => releaseUrl(tag, "Glitter.app.tar.gz"), /Invalid release tag/);
  }
  for (const file of ["../Glitter.app.tar.gz", "a/b", ""]) {
    assert.throws(() => releaseUrl("v0.2.0", file), /Invalid artifact name/);
  }
});

test("versions are compared the way the updater compares them", () => {
  assert.equal(checkedVersion("v0.2.0"), "0.2.0");
  assert.equal(checkedVersion(" 1.0.0-beta.2 "), "1.0.0-beta.2");
  for (const bad of ["", "0.2", "v", "1.0.0+build", "latest"]) assert.throws(() => checkedVersion(bad), /Not a release version/);
});

test("a prerelease never reaches the stable feed", () => {
  assert.equal(channelAccepts("stable", "0.2.0"), true);
  assert.equal(channelAccepts("stable", "0.2.0-beta.1"), false);
  assert.equal(channelAccepts("beta", "0.2.0-beta.1"), true);
  assert.equal(channelAccepts("beta", "0.2.0"), true);
  assert.throws(() => channelAccepts("nightly", "0.2.0"), /Unknown channel/);
});

test("a manifest always carries a signature and a supported target", () => {
  const feed = manifest({ version: "0.2.0", tag: "v0.2.0", target: "darwin-aarch64", artifact: "Glitter.app.tar.gz", signature: "sig==", notes: "notes", pubDate: "2026-12-15T00:00:00Z" });
  assert.deepEqual(feed, {
    version: "0.2.0",
    pub_date: "2026-12-15T00:00:00Z",
    notes: "notes",
    platforms: {
      "darwin-aarch64": {
        signature: "sig==",
        url: "https://github.com/srikantmehra57/Glitter/releases/download/v0.2.0/Glitter.app.tar.gz",
      },
    },
  });
  assert.throws(() => manifest({ version: "0.2.0", tag: "v0.2.0", target: "darwin-aarch64", artifact: "a.app.tar.gz", signature: "  " }), /without a signature/);
  assert.throws(() => manifest({ version: "0.2.0", tag: "v0.2.0", target: "linux-x86_64", artifact: "a.app.tar.gz", signature: "s" }), /Unsupported target/);
  // Notes are bounded so a whole changelog cannot land in the update sheet.
  const long = manifest({ version: "0.2.0", tag: "v0.2.0", target: "darwin-aarch64", artifact: "a.app.tar.gz", signature: "s", notes: "x".repeat(9_000) });
  assert.equal(long.notes.length, 4_000);
});

test("changelog notes come from the matching version section only", () => {
  const text = ["# Changelog", "", "## [Unreleased]", "", "- next", "", "## [0.2.0] — 2026-12-15", "", "### Added", "", "- **Shipped.** Yes.", "", "## [0.1.0] — 2026-12-01", "", "- old"].join("\n");
  assert.equal(changelogNotes(text, "0.2.0"), "### Added\n\n- **Shipped.** Yes.");
  assert.equal(changelogNotes(text, "9.9.9"), "");
});

test("the CLI writes a feed and checksums, and refuses an unsigned artifact", async () => {
  const directory = await mkdtemp(join(tmpdir(), "glitter-release-manifest-"));
  try {
    await writeFile(join(directory, "Glitter.app.tar.gz"), "tarball-bytes");
    await writeFile(join(directory, "Glitter.dmg"), "dmg-bytes");
    // No .sig yet: publishing must fail rather than fall back to "no signature".
    await assert.rejects(exec("node", [script, "--dir", directory, "--version", "0.2.0", "--tag", "v0.2.0"]), (error) => {
      assert.match(String(error.stderr), /Missing Glitter\.app\.tar\.gz\.sig/);
      return true;
    });

    await writeFile(join(directory, "Glitter.app.tar.gz.sig"), "signature-value\n");
    const { stdout } = await exec("node", [script, "--dir", directory, "--version", "0.2.0", "--tag", "v0.2.0", "--target", "darwin-aarch64"]);
    assert.match(stdout, /latest\.json/);

    const feed = JSON.parse(await readFile(join(directory, "latest.json"), "utf8"));
    assert.equal(feed.version, "0.2.0");
    assert.equal(feed.platforms["darwin-aarch64"].signature, "signature-value");
    assert.match(feed.platforms["darwin-aarch64"].url, /releases\/download\/v0\.2\.0\/Glitter\.app\.tar\.gz$/);

    const sums = await readFile(join(directory, "SHA256SUMS.txt"), "utf8");
    const tarball = await sha256File(join(directory, "Glitter.app.tar.gz"));
    assert.match(sums, new RegExp(`^${tarball}  Glitter\\.app\\.tar\\.gz$`, "m"));
    assert.match(sums, /  Glitter\.dmg$/m);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
