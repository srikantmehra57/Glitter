import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const directory = await mkdtemp(join(tmpdir(), "glitter-shell-retention-"));
const output = join(directory, "shells.mjs");
await build({
  entryPoints: [resolve("packages/glitter-harness/src/harness/shells.ts")],
  bundle: true, platform: "node", format: "esm", outfile: output, logLevel: "silent",
});
const { startShell, readShell, killShell, listShells, stopSessionShells, stopAllShells } = await import(pathToFileURL(output).href);
test.after(async () => { await stopAllShells(); await rm(directory, { recursive: true, force: true }); });

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = { end() {} };
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.exitCode = null;
  child.signalCode = null;
  child.kill = () => { child.emit("exit", null, "SIGTERM"); return true; };
  return child;
}

function fakeTimers(t) {
  const pending = new Map();
  t.mock.method(globalThis, "setTimeout", (callback) => {
    const timer = { unref() {} };
    pending.set(timer, callback);
    return timer;
  });
  t.mock.method(globalThis, "clearTimeout", (timer) => { pending.delete(timer); });
  return pending;
}

test("pruning exited shells cancels their expiry timers instead of retaining old output", async (t) => {
  const timers = fakeTimers(t);
  const session = "retention-prune";
  for (let index = 0; index < 100; index += 1) {
    const child = fakeChild();
    startShell(session, "fixture", () => child);
    child.stdout.emit("data", Buffer.alloc(64 * 1024, 97));
    child.emit("close", 0);
    assert.ok(listShells(session).length <= 8);
    assert.ok(timers.size <= 8, `expiry timers retained after ${index + 1} exits: ${timers.size}`);
  }
  assert.equal(timers.size, 8);
  await stopSessionShells(session);
  assert.equal(timers.size, 0, "closing the session clears retained expiry timers");
});

test("explicit removal and a late close do not retain expiry timers", async (t) => {
  const timers = fakeTimers(t);
  const child = fakeChild();
  const shell = startShell("retention-kill", "fixture", () => child);
  child.emit("close", 0);
  assert.equal(timers.size, 1);
  assert.equal(readShell(shell.id, "retention-kill").running, false);
  await killShell(shell.id, "retention-kill");
  assert.equal(timers.size, 0);

  const running = fakeChild();
  startShell("retention-close", "fixture", () => running);
  await stopSessionShells("retention-close");
  running.emit("close", 0);
  assert.equal(timers.size, 0, "a close received after session teardown cannot create an orphan timer");
});

test("expiry and host shutdown release only their own retained timers", async (t) => {
  const timers = fakeTimers(t);
  const first = fakeChild();
  const second = fakeChild();
  const firstShell = startShell("retention-expiry", "first", () => first);
  const secondShell = startShell("retention-other", "second", () => second);
  first.emit("close", 0);
  second.emit("close", 0);
  assert.equal(timers.size, 2);
  const [timer, expire] = timers.entries().next().value;
  timers.delete(timer);
  expire();
  assert.throws(() => readShell(firstShell.id, "retention-expiry"), /No background shell/);
  assert.equal(readShell(secondShell.id, "retention-other").running, false);
  assert.equal(timers.size, 1);
  await stopAllShells();
  assert.equal(timers.size, 0);
});

test("running shell limits apply per session before spawning and teardown clears all shells", async () => {
  const session = "retention-running";
  let spawns = 0;
  for (let index = 0; index < 8; index += 1) {
    startShell(session, "fixture", () => { spawns += 1; return fakeChild(); });
  }
  assert.throws(() => startShell(session, "ninth", () => { spawns += 1; return fakeChild(); }), /8 background shells/);
  assert.equal(spawns, 8, "a rejected call does not spawn a process");
  startShell("retention-separate", "fixture", fakeChild);
  assert.equal(listShells(session).length, 8);
  assert.equal(listShells("retention-separate").length, 1);
  await stopSessionShells(session);
  assert.equal(listShells(session).length, 0);
  assert.equal(listShells("retention-separate").length, 1);
  await stopAllShells();
  assert.equal(listShells("retention-separate").length, 0);
});

test("long shell output remains bounded and reports dropped unread characters", async () => {
  const session = "retention-output";
  const child = fakeChild();
  const shell = startShell(session, "fixture", () => child);
  const chunk = Buffer.alloc(128 * 1024, 120);
  for (let index = 0; index < 32; index += 1) {
    (index % 2 ? child.stderr : child.stdout).emit("data", chunk);
    assert.ok(shell.output.length <= 2 * 1024 * 1024);
  }
  const first = readShell(shell.id, session);
  assert.equal(first.output.length, 2 * 1024 * 1024);
  assert.equal(first.missed, 2 * 1024 * 1024);
  assert.equal(readShell(shell.id, session).output, "");
  child.stdout.emit("data", Buffer.from("new"));
  const next = readShell(shell.id, session);
  assert.equal(next.output, "new");
  assert.equal(next.missed, 0);
  await stopSessionShells(session);
});
