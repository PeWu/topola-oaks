# Changelog

## [0.1.19] - 2026-12-27

- Add translations for Bulgarian, Czech, German, Spanish, Finnish, French, Hungarian, Italian, Dutch, Portuguese, Russian, Swedish, and Ukrainian across the chart interface, print exports, manifest metadata, and plugin descriptions.

## [0.1.18] - 2026-12-23

- Keep the current zoom level and pan position when toggling card style, person IDs, sex badges, or occupations by rebuilding the chart in place without re-fetching data, and load portraits when switching from compact to detailed cards.

## [0.1.17] - 2026-12-23

- Keep the current zoom level and pan position when switching the color scheme by updating Topola style schemes in place without re-fetching or re-laying out the chart.

## [0.1.16] - 2026-12-23

- Switch the selected person card border from blue to a neutral high-contrast border with a soft halo using the shared OAKS selection theme tokens.
- Remove the default browser focus border on mouse clicks while keeping keyboard focus outlines visible.
- Upgrade to topola 4.4.0 and @oaksjs/plugin 0.1.10.

## [0.1.15] - 2026-12-22

- Upgrade to topola 4.3.1, @oaksjs/plugin 0.1.9, and @oaksjs/devtools 0.3.4.
- Retry requested root on settings change after failed lookup, export static completed charts, decouple init readiness from data fetches, surface layout-limit warnings, preserve portrait branches, and standardize Space/Enter keys.

## [0.1.14] - 2026-12-21

- Upgrade to `@oaksjs/plugin` 0.1.8 to restore person card single-click selection and double-click re-rooting in real browsers

## [0.1.13] - 2026-12-21

- Add full dark-mode card styling, dark generation and sex color palettes, and legible light-paper exports for SVG, PNG, PDF, and printing
- Fit the full hourglass or tree cleanly inside the viewport on initial load and mobile resize without cropping top ancestors, and cap card widths so long place names stay compact
- Smooth out card selection highlights without extra re-layouts, allow keyboard Enter on the root card to recenter, and keep generation colors stable when re-rooting from the selection bar
- Prevent failed online lookups from corrupting the active root person, localize off-graph selections and error banners cleanly on language switch, and show partial-dataset notices across all chart modes

## [0.1.12] - 2026-12-20

- Upgrade to `topola@^4.2.0`, `@oaksjs/plugin@^0.1.6`, and `@oaksjs/devtools@^0.3.2`
- Recover gracefully from non-`CANCELLED` query errors with an in-pane notice/error state instead of crashing the chart
- Localize Topola expander and person `aria-label`s, cap `maxNodes` at 20,000, fix `.frame` selection highlight and dark-mode expander theme tokens
- Reject unknown export formats, validate export `scale` and canvas context, prioritize `primaryMediaId`, merge occupations/titles/notes/alternateNames, and expand unit tests

## [0.1.11] - 2026-12-20

- Adopt `@oaksjs/plugin@^0.1.5` (`createSvgViewport`, `inlineSvgBlobImages`, `mergeSettings`) and `@oaksjs/devtools@^0.3.1`
- Use CSP-safe portrait inlining, honor `onExport` `scale` option, and add `:focus-visible` outlines for cards and expanders
- Merge `All relatives` data on lazy sources without discarding `rootPersonId`, index people in a `Map`, rebuild graph on locale change, recenter on keyboard Enter, and add protocol tests

## [0.1.10] - 2026-12-20

- Adopt `@oaksjs/plugin@^0.1.4` shared theme, chrome, media cache, and `createRenderController()` cancellation helpers
- Dispose Topola chart instances cleanly on destroy/empty state, add `N.N.` unnamed fallback, and fix >4096px PNG/PDF export aspect ratio
- Fix right-click drag, dark-mode pill hover contrast, narrow-pane pill layout, and add Vitest unit test suite

## [0.1.9] - 2026-12-20

- Reliably center the clicked person on double-click in large trees
- Require double-click (or Enter / bottom-left pill) to re-root so single clicks always select only

## [0.1.8] - 2026-12-19

- Support light and dark themes via `onThemeChange` and `--oaks-*` CSS tokens.
- Highlight the selected person card on `onSelectedPersonChange` and add a bottom-left selection & re-root pill.
- Standardize the bottom-right zoom/fit toolbar, viewport-centered button zoom, ResizeObserver auto-fit, and centered empty state.

## [0.1.7] - 2026-12-17

- Polish English and Polish UI copy, docs, and manifest

## [0.1.6] - 2026-12-16

- Update Polish re-root button label to "Pokaż drzewo dla tej osoby"

## [0.1.5] - 2026-12-16

- Add Polish title and description to the plugin manifest

## [0.1.4] - 2026-12-14

- Update PDF export library (jsPDF) to 4.2.0

## [0.1.3] - 2026-12-14

- Show the remote-source partial-dataset notice only in All relatives mode, clarify the EN/PL wording, and add a dismiss button to hide it

## [0.1.2] - 2026-12-13

- Load portrait thumbnails asynchronously in the background after initial chart render so switching visualizations is not blocked on portrait fetches

## [0.1.1] - 2026-12-13

- Fix missing ancestors on lazy remote sources (such as WikiTree) in Hourglass view by merging ancestor and descendant subgraphs without dropping parent links
- Prefer parent families with loaded parents when adapting merged subgraphs into Topola

## [0.1.0] - 2026-12-09

- Initial standalone OAKS v1 release powered by Topola 4.0
- Supports Hourglass, Ancestors, Descendants, and All relatives layouts in Detailed or Compact mode
- Includes collapsible branches, portrait avatars, EN/PL localization, and SVG/PNG/PDF/print exports
