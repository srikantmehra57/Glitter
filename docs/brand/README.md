# Glitter — Frost & Ember identity

The identity is a matte grey canvas with frosted glass chrome, soft diffuse
elevation, and a warm ember accent (orange → amber → yellow). It is independent
of Meta. The user-supplied October 2026 references are visual style references
only; their copy is not product copy.

## Mark and wordmark

`glitter-mark.svg` is the editable vector source of the Glitter mark — the
**Machined Seam Chassis**, a non-alphabetical geometric emblem uniting the
desktop app's **Seam** visual language with its built-in **Harness** agent.
Geometry (viewBox 64):

- Twin Warm Obsidian Slabs: Symmetrical 45-degree chamfered monolith halves
  spanning `(7, 17.5)` to `(29.6, 56)` and `(34.4, 8)` to `(57, 46.5)` in warm
  matte obsidian gradients (`#4F4942 → #2F2C28 → #1A1816 → #0F0E0C`) with a
  restrained warm top chamfer highlight (`#FFF5E6`).
- Stepped Inner Harness Rails: Recessed inner shoulders flanking the central
  cleft that evoke a precision clamping chassis channeling the agent's live
  execution spine, catching subtle champagne-gold bounce light (`#D9B26A → #F3DEAE`).
- Central Molten Champagne-Gold Seam: A vertical hairline channel at `x = 32`
  in the brand's Ember gold ladder (`#B9772A → #D9B26A → #FFF8E6`) with a soft
  radial midpoint glow — matching `.agent-mark.harness` and `.boot-mark` without
  neon orange or decorative sparkles.

The vector mark reads cleanly at 15–44px in the interface beside “Glitter”
(17px, weight 600, -0.03em tracking) and as the browser favicon. Avoid
decorative glyph substitutes.

## Icon generation

Run `npm run icons` after editing the vector mark or master artwork.
`scripts/generate-icons.mjs`:

1. Copies `docs/brand/glitter-mark.svg` to `apps/desktop/public/spark.svg` and
   `apps/website/public/spark.svg`.
2. Writes matching vector tile previews (`glitter-icon-light.svg` on warm
   Travertine `#F8F6F1 → #E4DFD6`, `glitter-icon-dark.svg` on matte warm
   Obsidian `#1B1917 → #0A0908`) clipped to an Apple-style continuous squircle.
3. Composites the 1024px high-craft master renders
   `docs/brand/glitter-icon-dark-source.png` and
   `docs/brand/glitter-icon-light-source.png` with the continuous squircle alpha
   mask and a subtle top specular rim bevel to produce
   `apps/desktop/src-tauri/icons/glitter-dark.png` and `glitter-light.png`
   (loaded by `app_icon.rs` to follow macOS Dark and Light appearance).
4. Runs `tauri icon` on `apps/desktop/src-tauri/icons/glitter-dark.png` to
   regenerate `icon.icns`, `icon.ico`, and all native bundle PNG sizes.

## EmberTiles artwork

Welcome and onboarding art is `apps/desktop/src/components/EmberTiles.tsx`:
a DOM-rendered 4×3 grid of frosted rounded tiles over a blurred ember glow
layer (masked so no glow edge is visible), opacity falling off toward the far
tiles, plus one molded white link shape (goo-filtered rounded rects with a soft
drop shadow). It is static, decorative (`aria-hidden`), and falls back to solid
tile fills when `backdrop-filter` is unavailable or `prefers-reduced-transparency`
is set. The website implements the same recipe in its own markup
(`.hero-tiles`) since it is an independent app.

## Retired assets

`pixel-loop.png`, `pixel-field.png`, `glass-tiles.svg` and `glass-field.svg` in
`apps/desktop/public/brand/` are retired: they remain on disk but are no longer
referenced anywhere.

## UI system

`docs/DESIGN_SYSTEM.md` documents layout and behavior. The sole palette lives in
`apps/desktop/src/styles.css`; `settings.css` uses those same tokens. New installs
start with the `system` theme and the Ember accent; saved choices are preserved.
Semantic status colors are reserved for actionable states and diff direction.
