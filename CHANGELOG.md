# Changelog

## [0.1.6] - 2026-12-16

- Update Polish `resetRoot` button label to "Pokaż drzewo dla tej osoby"

## [0.1.5] - 2026-12-16

- Add Polish (`pl`) title and description to `manifest.locales`

## [0.1.4] - 2026-12-14

- Update `jspdf` dependency to `^4.2.0`

## [0.1.3] - 2026-12-14

- Show the remote-source partial-dataset notice only in All Relatives mode, clarify the EN/PL wording, and add a dismiss button to hide it

## [0.1.2] - 2026-12-13

- Load portrait thumbnails asynchronously in the background after initial chart render so switching visualizations is not blocked on portrait fetches

## [0.1.1] - 2026-12-13

- Fix missing ancestors on lazy remote sources (such as WikiTree) in Hourglass view by merging ancestor and descendant subgraphs without dropping parent links
- Prefer parent families with loaded parents when adapting merged subgraphs into Topola

## [0.1.0] - 2026-12-09

- Initial standalone OAKS v1 release powered by topola@4.0.0
- Supports Hourglass, Ancestors, Descendants, and All Relatives layouts in Detailed or Compact mode
- Includes collapsible branches, portrait avatars, EN/PL localization, and SVG/PNG/PDF/print exports
