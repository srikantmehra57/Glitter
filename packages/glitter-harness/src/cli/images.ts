import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { extname, resolve } from "node:path";
import { MAX_IMAGE_BYTES, MAX_IMAGE_COUNT } from "../harness/images.js";
import { UsageError } from "./args.js";

const MEDIA_TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
};

/** The paths are explicitly supplied by the user; read only bounded regular files. */
export async function readImages(paths: readonly string[], workspaceRoot: string): Promise<Array<{ mediaType: string; base64Data: string }>> {
  if (paths.length > MAX_IMAGE_COUNT) throw new UsageError(`A request can include at most ${MAX_IMAGE_COUNT} images.`);
  const images: Array<{ mediaType: string; base64Data: string }> = [];
  for (const path of paths) {
    const mediaType = MEDIA_TYPES[extname(path).toLowerCase()];
    if (!mediaType) throw new UsageError("Images must be PNG, JPEG, GIF, or WebP files.");
    let handle;
    try {
      handle = await open(resolve(workspaceRoot, path), constants.O_RDONLY | constants.O_NONBLOCK);
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > MAX_IMAGE_BYTES) throw new UsageError("Each image must be a regular file no larger than 10 MB.");
      const bytes = Buffer.alloc(stat.size + 1);
      let length = 0;
      while (length < bytes.length) {
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length);
        if (!bytesRead) break;
        length += bytesRead;
      }
      if (length > stat.size) throw new UsageError("Image file changed while being read; try again.");
      images.push({ mediaType, base64Data: bytes.subarray(0, length).toString("base64") });
    } catch (error) {
      if (error instanceof UsageError) throw error;
      throw new UsageError("Could not read an image file.");
    } finally {
      await handle?.close();
    }
  }
  return images;
}
