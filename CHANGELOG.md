# Changelog

## 3.0.6 — 2026-12-15

* Cleared the open Dependabot advisories in the web dev toolchain: `cross-spawn` 7.1.2 (critical and high Windows command/argument injection, via ESLint), `minimatch` 11.0.13 (glob-expansion DoS and `escape()` mismatch, via typescript-eslint, now ^8.75) and `ws` 8.23.2 (pong-flood memory DoS, via jsdom). Dev and test tooling only; nothing shipped to the browser or the server changed.
* **Security:** Fixed a path traversal in the server's SPA fallback: a request such as `GET //etc/passwd` or `/%2e%2e/...` could read any file the service user can read. Only files inside the bundled frontend are served now.
* **Security (behavior change):** `GET /api/obo/fetch` now refuses URLs whose host is, or resolves to, a loopback, private, link-local or other non-public address, and checks every redirect hop the same way, so the proxy can no longer reach the server's LAN or cloud metadata. The download is streamed and stops at the 150 MB cap instead of buffering the whole body first, a whole download is limited to 5 minutes, parsing no longer blocks other requests, and upstream errors return a generic message instead of internal host details. OBO files hosted on a private network must now be uploaded instead of fetched by URL.
* **Security:** Node colors are now escaped in SVG, overview and standalone HTML exports. A crafted value in a TSV color column or a shared session could otherwise inject markup and script into the export preview and into exported files.
* The data table's color swatch now shows a focus ring when reached by keyboard, and screen readers announce which node's color it edits and its current value.
* Fixed the Docker image: it failed to build (the logo symlinks pointed outside the build context), installed without the pnpm overrides that pin patched dependencies, and ran 4 workers although shared-session links only work with one.

## 3.0.5 — 2026-10-27

* **Breaking (deploy):** Replaced `install-service.sh` and `update-service.sh` with `just deploy`, which pulls `main`, builds the SPA and wheel on the host, installs the versioned unit `deploy/ontoloviz.service` and runs the healthcheck. The host now needs `just`, Node ≥ 22.13 (pnpm 11, pinned via `packageManager` in `web/package.json`) and uv; installing a prebuilt wheel is no longer supported (roll back by deploying an older commit). Server config stays in `/etc/ontoloviz.env`, see `docs/RUNBOOK.md`.
* **Breaking:** Dropped Python 3.10, which reached end of life on 2026-10-01; OntoloViz now requires Python ≥ 3.11 and is tested on 3.11–3.15.
* Upgraded server dependencies past known advisories: `anyio` (TLS host-name spoofing), `starlette` (form-limit DoS), `urllib3` (unbounded chunk buffering, ignored HTTPS-proxy TLS config) and `certifi`.
* Moved the web test runner to Vitest 4 and bumped Vite to 6.4.5 and PostCSS to 8.5.31, clearing the critical `tinypool` RCE advisories plus the Vitest mocker, Vite `launch-editor`/`server.fs.allow` and transitive build-tool advisories. Dev and build tooling only; nothing shipped to the browser changed.
* Node colors picked by hand in the data table now override the count-based color scale instead of being recolored straight away. They are cleared when a new ontology is loaded or the app is reset.
* Fixed the data table's color picker raising the loading overlay and recomputing the tree on every drag tick. The swatch now previews live, and the color is applied once when the picker closes.

## 3.0.4 — 2026-07-09

* Removed the unused `xlsx` (SheetJS) web dependency, eliminating its prototype-pollution and ReDoS advisories. `.xlsx`/`.tsv` uploads are parsed by the existing TSV reader and were never routed through this package.
* Upgraded the web build toolchain — Vite 5 → 6.4.3, Vitest 2 → 3.2 — clearing the Vite path-traversal / `server.fs.deny` bypass advisories, the critical Vitest UI-server RCE, and the transitive esbuild dev-server advisory.
* Pinned patched transitive dev dependencies via pnpm `overrides` (in `pnpm-workspace.yaml`): `form-data` ≥4.0.6 (CRLF injection), `ws` ≥8.21.0, and `js-yaml` ≥4.2.0 (quadratic-complexity DoS).
