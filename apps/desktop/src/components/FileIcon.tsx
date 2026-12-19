import { FileArchive, FileBraces, FileCode, FileHeadphone, FileImage, FileKey, FileLock, FileSliders, FileSpreadsheet, FileTerminal, FileText, FileType, FileVideoCamera, FlaskConical, Folder, FolderOpen, type LucideIcon } from "lucide-react";
import { fileKind, type FileKind } from "../lib/fileKind";

const ICONS: Record<FileKind, LucideIcon> = {
  code: FileCode,
  markup: FileCode,
  style: FileType,
  data: FileBraces,
  config: FileSliders,
  doc: FileText,
  text: FileText,
  image: FileImage,
  video: FileVideoCamera,
  audio: FileHeadphone,
  archive: FileArchive,
  shell: FileTerminal,
  lock: FileLock,
  key: FileKey,
  sheet: FileSpreadsheet,
  test: FlaskConical,
};

/**
 * A file's type as its icon: code, data, an image, a test… Each kind keeps a
 * quiet tint of its own so a tree or list reads at a glance; text stays plain.
 */
export function FileIcon({ path, size = 14 }: { path: string; size?: number }) {
  const kind = fileKind(path);
  const Icon = ICONS[kind];
  return <Icon size={size} className={`file-icon kind-${kind}`} aria-hidden="true" />;
}

/** A folder, open while its contents show. */
export function FolderIcon({ open, size = 14 }: { open?: boolean; size?: number }) {
  const Icon = open ? FolderOpen : Folder;
  return <Icon size={size} className="file-icon kind-folder" aria-hidden="true" />;
}
