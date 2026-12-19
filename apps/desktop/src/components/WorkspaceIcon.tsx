import { BookOpen, Bot, Boxes, Cloud, CodeXml, Database, FlaskConical, Folder, FolderOpen, Gamepad2, Globe, Music, Palette, Rocket, Smartphone, Star, Terminal } from "lucide-react";
import { FolderGlyph } from "./Glyph";

export const WORKSPACE_ICONS = [
  { id: "folder", label: "Folder", Icon: FolderGlyph },
  { id: "code", label: "Code", Icon: CodeXml },
  { id: "terminal", label: "Terminal", Icon: Terminal },
  { id: "globe", label: "Globe", Icon: Globe },
  { id: "mobile", label: "Mobile", Icon: Smartphone },
  { id: "database", label: "Database", Icon: Database },
  { id: "cloud", label: "Cloud", Icon: Cloud },
  { id: "boxes", label: "Boxes", Icon: Boxes },
  { id: "rocket", label: "Rocket", Icon: Rocket },
  { id: "bot", label: "Robot", Icon: Bot },
  { id: "gamepad", label: "Gamepad", Icon: Gamepad2 },
  { id: "palette", label: "Palette", Icon: Palette },
  { id: "music", label: "Music", Icon: Music },
  { id: "book", label: "Book", Icon: BookOpen },
  { id: "flask", label: "Flask", Icon: FlaskConical },
  { id: "star", label: "Star", Icon: Star },
] as const;

/** Only the sidebar's default folder changes shape when its group expands. */
export function WorkspaceIcon({ icon, size, open, className }: { icon?: string; size: number; open?: boolean; className?: string }) {
  const choice = WORKSPACE_ICONS.find((item) => item.id === icon);
  const Icon = choice && choice.id !== "folder" ? choice.Icon : open == null ? FolderGlyph : open ? FolderOpen : Folder;
  return <Icon size={size} className={className} aria-hidden="true" />;
}
