# TODO

Deferred work, roughly in priority order. Items link to the code that owns them.

## Skill / plugin efficiency (follow-ups to the Dec 2026 audit)

The lean fixes shipped: playbooks restored as a static cached prefix, mtime-fingerprinted
skill discovery cache, bounded skill catalog (6,000 chars), ranked `tool_search`, and a
24-tool cap on MCP activation. Remaining:

- [ ] **`skill_search` tool for large catalogs.** Past the 6,000-char catalog bound,
  overflow skills degrade to bare names, then a count — they are not searchable by the
  model. Add a deferred search tool mirroring MCP's `tool_search` (ranked, capped
  results with bodies loadable via the existing `skill` tool) so big catalogs stay
  usable without raising the per-turn token cost. `packages/glitter-harness/src/harness/skills.ts`
  (`catalogPrompt`, `skillsExtension`), `mcp.ts` (`searchTool`) as the pattern.
- [ ] **Enable/disable toggles for installed skills and MCP servers.** Today the
  Extension Store is install/remove only
  (`apps/desktop/src/components/ExtensionsStore.tsx`, `apps/desktop/src-tauri/src/catalog.rs`),
  so an installed skill always occupies catalog space and an installed server always
  connects. A disabled state (marker flag honored by skill discovery and MCP sync)
  lets users keep extensions installed without paying their per-turn cost.
- [ ] **Lazy-connect MCP servers.** Generations currently connect eagerly and in
  parallel (`McpManager.ensure` in `packages/glitter-harness/src/harness/mcp.ts`);
  tools stay deferred, but startup latency and process count scale with configured
  servers. Connect on first `tool_search` hit or tool call instead, keeping the
  two-phase atomic-generation guarantee.
- [ ] **Prompt-aware memory summary.** `MemoryStore.promptSummary`
  (`packages/glitter-harness/src/harness/memory.ts`) is bounded at 4,000 chars but
  takes the first entries in stored order. Rank entries against the turn's prompt
  (same cheap keyword scoring as `tool_search`) so the most relevant memories make
  the cut; needs the prompt threaded into the snapshot or a turn-scoped override.
