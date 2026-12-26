# Changelog

## 1.3.0 — 2026-12-26

### Added
- `search_plugins` and `get_plugin_info` include directory quality signals: `active_installs` (rounded lower bound), `rating` (0–100, not stars), `num_ratings`, `ratings`, `last_updated`, `added`, `tags`, `support_threads`, `support_threads_resolved`, and `requires_plugins`, along with `requires`, `tested`, and `requires_php`. A non-empty `requires_plugins` list means the plugin is an add-on.
- `search_plugins` accepts `tag`, `browse` (`popular`, `new`, or `updated`), and `page`. `query` is optional when `tag` or `browse` is set. `limit` is clamped to 1–100 and `page` to 1–999.
- Plugin names and authors are plain text. HTML tags and character entities such as `&#8211;` are removed.
- Zod `.strict()` input schemas for every tool, with invalid-input tests.
- Untrusted-content wrapping with a per-response nonce for third-party plugin text, readmes, diffs, search hits, and directory payloads.
- Download allowlisting for `api.wordpress.org` and `downloads.wordpress.org`, including redirect checks.
- HTTP timeouts, download and ZIP size caps, ZIP entry limits, and decompression-bomb guards.
- `WP_MCP_ALLOWED_ROOT` confinement for `local_path`, cache confinement for `zip_path`, and symlink/hard-link rejection.
- Real ESLint with typescript-eslint, gitleaks with checksum verification, and `npm audit --audit-level=high` in CI.
- `LICENSE` (MIT), `SECURITY.md`, `AGENTS.md`, and `CLAUDE.md`.

### Documentation
- The README, setup guide, and project site describe choosing a plugin for a task. The contact form example uses active installs, rating, last update, and `requires_plugins` to skip add-ons.

### Changed
- `get_plugin_info` reads the info/1.2 `plugin_information` action so `active_installs` and `short_description` are available. `list_plugin_versions`, `get_plugin_readme`, and downloads still use the info/1.0 payload for the version map and readme sections.
- `search_plugins` reports WordPress.org API failures instead of returning an empty list. An empty list still means the directory had no matches.
- `browse` cannot be combined with `query` or `tag`. The directory applies `browse` and ignores the other filters, so the tool returns an error instead of a misleading list. `top-rated` is not a directory browse (unknown values come back as the featured list) and is rejected.
- Integration tests run in CI and use per-suite cache directories so parallel downloads of `hello-dolly` no longer race.
- The npm package no longer ships source maps or declaration maps. Maps are unused at runtime and would only enlarge the published tarball.

### Security
- Added a Semgrep CI scan and pinned GitHub Actions to immutable commit SHAs.
- Enforced plugin-root path containment while walking and comparing files, and skip symlinks.
- Use RE2 for user-supplied code-search regexes to prevent catastrophic backtracking. Lookahead and backreferences are unsupported.
- Third-party plugin content is labeled as data so a file cannot close a static wrapper and inject instructions.

## 1.2.1 — 2026-12-10

- Added the official MCP Registry package verification name and updated the package homepage to the documentation site.

## 1.2.0 — 2026-12-10

### Added
- `search_plugin_code`: search a plugin's code for text or a regular expression and get `file:line: text` matches. Works on the extracted copy, the latest version or a specific version, with case, extension and result-limit options.
- `security_review`: heuristic security review of a plugin's PHP code. Between two releases it reports removed nonce/capability checks and sanitization, newly added risky calls (eval, unserialize, unprepared SQL, open REST routes, `wp_ajax_nopriv_`, …) and likely hardening; without `from_version` it scans the whole plugin.

## 1.1.1 — 2026-12-10

- README updated for 1.1 (what's new, download file names, binary comparison, version folders, tests) and this changelog added to the package.
- `engines.node` set to `>=18`.

## 1.1.0 — 2026-12-10

### Added
- `list_plugin_versions`: released versions of a plugin, newest first.
- `get_plugin_readme`: readme sections (description, FAQ, changelog, …) as plain text, optionally a single section.
- `compare_plugin_versions`: compare two released versions; `summary` lists changed, added and removed files, `detailed` includes diffs labelled with both versions.

### Fixed
- `search_plugins` always returned an empty list (it used an endpoint that no longer exists).
- `compare_plugins` and `get_file_diff` never matched files, because WordPress.org ZIPs nest everything in a `<slug>/` folder.
- The server started twice when run from the CLI.
- "latest" downloads were cached forever as `<slug>.zip`; they are now cached as `<slug>.<version>.zip`.
- An interrupted download could leave a truncated ZIP in the cache.
- The server reported version 1.0.0 instead of the package version.
- Binary files of the same size were reported as identical even when their contents differed.

### Security
- Plugin slugs, versions and file paths are validated so they cannot reach outside the cache or plugin folders.
- ZIP entries that would be written outside the extraction folder are rejected.

### Changed
- `get_file_diff` reads only the requested file instead of comparing the whole plugin.
- `.git`, `.svn` and `node_modules` are skipped when comparing.
- `@modelcontextprotocol/sdk` updated to 1.32.2.
- `download_plugin` without a version returns a path ending in `<slug>.<version>.zip`; use the returned path rather than assuming the file name.

## 1.0.5 and earlier

Initial releases.
