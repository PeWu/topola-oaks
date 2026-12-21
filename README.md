# Topola Tree Chart (`topola-oaks`)

Interactive genealogy tree chart plugin for [OAKS v1](https://github.com/PeWu/oaks), powered by [Topola](https://github.com/PeWu/topola).

![Topola Tree Chart screenshot](assets/screenshot.png)

## Plugin Manifest

Load this plugin in any OAKS v1 shell using its versioned manifest URL:

- **Latest release (v0.1.13) manifest:** https://pewu.github.io/topola-oaks/v0.1.13/manifest.json

## Features

- **Chart types:** Hourglass, Ancestors, Descendants, and All relatives
- **Card layouts & orientation:** Detailed or Compact cards, Horizontal or Vertical layout
- **Interactive navigation:** Click to select a person, double-click (or use the selection bar) to smoothly re-root the chart on them; collapsible branch expanders persisted via `pluginState`; portrait avatars fetched through the OAKS media proxy
- **Exports:** Standalone SVG, PNG, PDF, and print HTML
- **Zero-egress offline bundle:** Runs inside `<iframe sandbox="allow-scripts">` with zero external network requests

## Development

```bash
pnpm install
pnpm dev          # Launch OAKS Dev Shell at http://127.0.0.1:4173/
pnpm typecheck    # Strict TypeScript check
pnpm build        # Bundle dist/plugin.js & emit assembled dist/manifest.json
pnpm validate     # Validate dist/manifest.json schema, SHA-256 & 3 MB size budget
```

## Releases

Pushing a version tag matching `package.json#version` (for example `v0.1.0`) triggers `.github/workflows/release.yml`, which:

1. Typechecks, bundles (`oaks pack --manifest-out dist/manifest.json --bundle-url ...`), and validates `dist/plugin.js` and `dist/manifest.json`.
2. Attaches a GitHub Artifact Attestation (SLSA Build Provenance) via `actions/attest-build-provenance`.
3. Publishes an immutable versioned copy of `plugin.js` and `manifest.json` to GitHub Pages (`https://pewu.github.io/topola-oaks/<tag>/plugin.js`).

## License

Apache-2.0
