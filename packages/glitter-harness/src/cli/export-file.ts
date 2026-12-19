import { randomUUID } from "node:crypto";
import { lstat, open, rename, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * Write an export where the user asked for it: a file only its owner can read,
 * written whole or not at all. An existing file is replaced only with `--force`,
 * and a symbolic link is refused rather than followed, so the path can never
 * reach a file the user did not name.
 */
export async function writeExportFile(path: string, body: string, force: boolean): Promise<void> {
  let existing: Awaited<ReturnType<typeof lstat>> | undefined;
  try {
    existing = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  if (existing?.isSymbolicLink()) throw new Error(`${path} is a symbolic link; refusing to write through it.`);
  if (existing?.isDirectory()) throw new Error(`${path} is a folder.`);
  if (existing && !force) throw new Error(`${path} already exists. Pass --force to replace it.`);
  // The temporary file shares the target's folder, so the rename is atomic.
  const temporary = join(dirname(path), `.glitter-export-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    await handle.writeFile(body);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}
