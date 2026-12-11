# WordPress Plugin Directory MCP Server

[![Tests](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/test.yml) [![Semgrep](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/semgrep.yml/badge.svg)](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/semgrep.yml) [![Glama score](https://glama.ai/mcp/servers/juanma-wp/wordpress-org-mcp/badges/score.svg)](https://glama.ai/mcp/servers/juanma-wp/wordpress-org-mcp)
[![npm version](https://img.shields.io/npm/v/wordpress-org-mcp-server.svg)](https://www.npmjs.com/package/wordpress-org-mcp-server) [![npm downloads](https://img.shields.io/npm/dm/wordpress-org-mcp-server.svg)](https://www.npmjs.com/package/wordpress-org-mcp-server)

A Model Context Protocol (MCP) server that enables Claude Code to analyze, download, and compare [WordPress.org plugins](https://wordpress.org/plugins/) with your local plugins.

The project began with a practical question: how does a JWT plugin in development compare with existing alternatives? Ask your coding agent to summarize feature overlap from plugin readmes, inspect how each project implements a feature, and compare the relevant source files. Feature assessments are synthesized by the agent from available documentation and code; they are not a built-in scoring system. [Read the original case study](https://juanma.codes/2025/09/25/my-first-mcp-server-wordpress-plugin-directory-for-llms/).

**Project site:** [Use cases, setup guides, and examples](https://juanma-wp.github.io/wordpress-org-mcp/)

**🔗 Repository:** [https://github.com/juanma-wp/wordpress-org-mcp](https://github.com/juanma-wp/wordpress-org-mcp)

## What's new in 1.2

- **Search plugin source:** `search_plugin_code` finds text or regular expressions and returns file and line numbers.
- **Review security-sensitive changes:** `security_review` highlights potentially important changes between releases. Findings are heuristic and need manual review.

See the [project site and setup guide](https://juanma-wp.github.io/wordpress-org-mcp/) for client instructions and practical examples.

## What's new in 1.1

- **New tools:** `list_plugin_versions`, `get_plugin_readme` and `compare_plugin_versions`.
- **Fixed:** `search_plugins` always returned an empty list, and `compare_plugins` / `get_file_diff` never matched any file.
- **Security:** plugin slugs, versions and file paths can no longer reach outside the plugin folders, including from a malicious ZIP.
- **Downloads:** "latest" is now cached per version (`hello-dolly.1.7.2.zip`), so new releases are picked up.

See [CHANGELOG.md](https://github.com/juanma-wp/wordpress-org-mcp/blob/main/CHANGELOG.md) for the full list.

## Features

- **Search plugins** on WordPress.org by keyword
- **Download plugins** directly from WordPress.org
- **Extract and analyze** plugin files
- **Compare local plugins** with WordPress.org versions
- **Generate detailed diffs** between plugin versions
- **Browse plugin file structures**
- **Search plugin code** for text or regular expressions (hooks, functions, risky calls)
- **Security review** of a release: removed nonce/capability checks, newly added risky calls, likely hardening
- **List released versions** and **compare two releases** of a plugin
- **Read readme sections** (description, FAQ, changelog) as plain text

## Installation & Setup

Requires Node.js 18 or later.

```bash
# Register with Claude Code
claude mcp add wordpress-org -- npx -y wordpress-org-mcp-server

# Verify registration
claude mcp list
```

## Available Tools

### `search_plugins`
Search for WordPress.org plugins by keyword.

**Parameters:**
- `query` (string): Search query
- `limit` (number, optional): Maximum results (default: 10)

**Example:**
```
Search for "jwt authentication" plugins
```

### `get_plugin_info`
Get detailed information about a specific plugin.

**Parameters:**
- `slug` (string): Plugin slug

**Example:**
```
Get info for plugin "jwt-authentication-for-wp-rest-api"
```

### `download_plugin`
Download a plugin from WordPress.org.

**Parameters:**
- `slug` (string): Plugin slug
- `version` (string, optional): Version (default: "latest")

Returns the path of the ZIP in the cache. Files are named `<slug>.<version>.zip` (e.g. `hello-dolly.1.7.2.zip`); "latest" is resolved to the current version first, so a new release is downloaded instead of reusing an older ZIP.

### `extract_plugin`
Extract a downloaded plugin ZIP file.

**Parameters:**
- `slug` (string): Plugin slug
- `zip_path` (string, optional): Path to ZIP file

### `list_plugin_files`
List files in an extracted plugin.

**Parameters:**
- `slug` (string): Plugin slug
- `extension` (string, optional): Filter by extension (.php, .js, etc.)

### `read_plugin_file`
Read contents of a specific plugin file.

**Parameters:**
- `slug` (string): Plugin slug
- `file_path` (string): Relative path to file

### `search_plugin_code`
Search a plugin's code for text or a regular expression. Downloads and extracts the latest version first if the plugin isn't extracted yet. Skips `.git`, `.svn`, `node_modules`, binary files and files over 1 MB.

**Parameters:**
- `slug` (string): Plugin slug
- `pattern` (string): Text to search for, or a regular expression when `regex` is true
- `version` (string, optional): Search a specific released version (extracted to `<slug>@<version>/`)
- `regex` (boolean, optional): Treat `pattern` as an RE2 regular expression (default: false). RE2 avoids catastrophic backtracking; lookahead and backreferences are unsupported.
- `case_sensitive` (boolean, optional): Match case exactly (default: false)
- `extension` (string, optional): Only search files with this extension (.php, .js, etc.)
- `max_results` (number, optional): Maximum matching lines to return (default: 100, max: 1000)

Returns one `file:line: text` entry per matching line, after a summary of how many matches and files were found.

**Example:**
```
Where does "contact-form-7" register AJAX handlers?
- slug: "contact-form-7"
- pattern: "wp_ajax_"
- extension: ".php"
```

### `compare_plugins`
Compare local plugin with WordPress.org version.

**Parameters:**
- `local_path` (string): Path to local plugin directory
- `wp_org_slug` (string): WordPress.org plugin slug
- `format` (string, optional): "summary" or "detailed" (default: "summary")

`.git`, `.svn` and `node_modules` folders are skipped.

**Example:**
```
Compare my local plugin with WordPress.org version:
- local_path: "/absolute/path/to/rest-auth-jwt"
- wp_org_slug: "jwt-authentication-for-wp-rest-api"
```

### `get_file_diff`
Get detailed diff for a specific file.

**Parameters:**
- `local_path` (string): Path to local plugin
- `wp_org_slug` (string): WordPress.org plugin slug
- `file_path` (string): Relative path to file

### `list_plugin_versions`
List the released versions of a plugin, newest first.

**Parameters:**
- `slug` (string): Plugin slug

### `get_plugin_readme`
Get the plugin readme as plain text.

**Parameters:**
- `slug` (string): Plugin slug
- `section` (string, optional): Only return this section, e.g. "changelog" or "faq"

### `compare_plugin_versions`
Compare two released versions of a plugin from WordPress.org.

**Parameters:**
- `slug` (string): Plugin slug
- `from_version` (string): Older version
- `to_version` (string, optional): Newer version (default: "latest")
- `format` (string, optional): "summary" or "detailed" (default: "summary")

**Example:**
```
What changed in hello-dolly since 1.6?
- slug: "hello-dolly"
- from_version: "1.6"
```

### `security_review`
Heuristic security review of a plugin's PHP code. With `from_version`, only the lines changed between two releases are checked, so you can see what an update does before installing it. Without it, the whole plugin is scanned. Findings are lines worth checking by hand, not confirmed vulnerabilities.

**Parameters:**
- `slug` (string): Plugin slug
- `from_version` (string, optional): Older version to compare from; omit to scan the whole plugin
- `to_version` (string, optional): Version to review (default: "latest")
- `format` (string, optional): "summary" (readable report) or "detailed" (every finding as JSON) (default: "summary")

**What it looks for:**
- **Protections:** nonce checks (`wp_verify_nonce`, `check_ajax_referer`, `check_admin_referer`), capability checks (`current_user_can`, …), sanitization and escaping (`sanitize_*`, `esc_*`, `absint`, `wp_kses*`, `$wpdb->prepare`)
- **High risk:** code execution (`eval`, `exec`, `system`, …), `unserialize`, `$wpdb` queries without `prepare()` on the same line, REST routes with `'permission_callback' => '__return_true'`, `wp_ajax_nopriv_` actions, request data printed directly, login or role changes
- **Other sensitive code:** AJAX/REST endpoints, request data (`$_GET`, `$_POST`, …), file writes and uploads, remote requests, includes of variable paths, `maybe_unserialize`, `call_user_func` on variables, `base64_decode` and similar, settings writes

When comparing versions, the report lists, in this order: protections removed, high-risk code added, sanitization removed, other sensitive code added, and likely hardening (protections added or risky code removed). A call that was only moved, or whose line changed around it, is not reported.

**Example:**
```
Is it safe to update contact-form-7 from 6.2.4? Review what changed.
- slug: "contact-form-7"
- from_version: "6.2.4"
```

## Example Workflow

1. **Search for similar plugins:**
   ```
   Search for JWT authentication plugins to see what's available
   ```

2. **Get plugin details:**
   ```
   Get detailed info for "jwt-authentication-for-wp-rest-api"
   ```

3. **Compare with your local plugin:**
   ```
   Compare my local plugin at "/path/to/my/plugin" with "jwt-authentication-for-wp-rest-api"
   ```

4. **Examine specific differences:**
   ```
   Show me the diff for "includes/class-auth.php" between my plugin and "jwt-authentication-for-wp-rest-api"
   ```

5. **See what changed upstream:**
   ```
   List the versions of "jwt-authentication-for-wp-rest-api", show its changelog, and compare the last two releases
   ```

6. **Find how a plugin does something:**
   ```
   Search "jwt-authentication-for-wp-rest-api" for where it registers REST routes
   ```

7. **Check an update before installing it:**
   ```
   Run a security review of "jwt-authentication-for-wp-rest-api" from the version I have installed to the latest
   ```

## Plugin Storage Locations

The server stores downloaded and extracted plugins in system directories to avoid cluttering your project workspace:

### Default Locations

**macOS:**
- **Cache** (downloads): `~/Library/Caches/wordpress-org-mcp/`
- **Extractions**: `/tmp/wordpress-org-mcp-extractions/`

Each plugin is extracted to `<slug>/`; versions extracted by `compare_plugin_versions` go to `<slug>@<version>/`.

**Linux:**
- **Cache** (downloads): `~/.cache/wordpress-org-mcp/` (or `$XDG_CACHE_HOME/wordpress-org-mcp/`)
- **Extractions**: `/tmp/wordpress-org-mcp-extractions/`

**Windows:**
- **Cache** (downloads): `%LOCALAPPDATA%\wordpress-org-mcp\Cache\`
- **Extractions**: `%TEMP%\wordpress-org-mcp-extractions\`

### Customizing Storage Locations

Set these environment variables before registering the MCP server:

```bash
# Set custom paths
export WP_MCP_CACHE_DIR="/path/to/custom/cache"
export WP_MCP_EXTRACT_DIR="/path/to/custom/extractions"

# Register the MCP server (will use custom paths)
claude mcp add wordpress-org npx wordpress-org-mcp-server
```

**Persistent Setup:**
Add the environment variables to your shell profile (`.bashrc`, `.zshrc`, `.bash_profile`, etc.):

```bash
echo 'export WP_MCP_CACHE_DIR="/path/to/custom/cache"' >> ~/.zshrc
echo 'export WP_MCP_EXTRACT_DIR="/path/to/custom/extractions"' >> ~/.zshrc
source ~/.zshrc
```

**Environment Variables:**
- `WP_MCP_CACHE_DIR`: Custom directory for downloaded ZIP files
- `WP_MCP_EXTRACT_DIR`: Custom directory for extracted plugin files

### Why System Directories?

- **No Git conflicts**: Downloaded plugins won't appear in your project's version control
- **Cross-platform compatibility**: Uses appropriate directories for each operating system
- **Easy cleanup**: Temporary extractions are automatically cleaned up on system restart

## Development

```bash
# Watch mode for development
npm run dev

# Build for production
npm run build

# Start the server
npm start

# Unit tests
npm test

# Integration tests (build the server and call the real WordPress.org API)
npm run test:integration
```

## Troubleshooting

1. **"Plugin not found" errors**: Verify the plugin slug is correct on WordPress.org
2. **Download failures**: Check internet connection and WordPress.org availability
3. **Extraction errors**: Ensure sufficient disk space and file permissions

## Supported File Types

- PHP files (.php)
- JavaScript files (.js)
- CSS files (.css)
- Text files (.txt, .md)
- Configuration files (.json, .xml, .yml)

Binary files are compared byte by byte and reported as identical or different, without a text diff.
