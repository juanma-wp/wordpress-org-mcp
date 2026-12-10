# Changelog

## Unreleased

### Added
- `search_plugin_code`: search a plugin's code for text or a regular expression and get `file:line: text` matches. Works on the extracted copy, the latest version or a specific version, with case, extension and result-limit options.
- `security_review`: heuristic security review of a plugin's PHP code. Between two releases it reports removed nonce/capability checks and sanitization, newly added risky calls (eval, unserialize, unprepared SQL, open REST routes, `wp_ajax_nopriv_`, …) and likely hardening; without `from_version` it scans the whole plugin.
- `find_repository_url`, `download_from_repository`, `compare_with_repository` and `compare_local_with_source`: find a plugin's source repository (GitHub, GitLab or Bitbucket) from its headers, readme, `composer.json` or `package.json`, download it with git or as a ZIP, and compare it with the WordPress.org build or a local copy. Repository URLs from plugin files are validated and git runs without a shell. New `WP_MCP_REPO_DIR` setting.
- `docs/LOCAL_TESTING.md`: how to run a local build in Claude Desktop and Claude Code.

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
