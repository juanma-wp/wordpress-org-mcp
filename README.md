# WordPress Plugin Directory MCP Server

[![Tests](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/test.yml/badge.svg)](https://github.com/juanma-wp/wordpress-org-mcp/actions/workflows/test.yml)

[![npm version](https://badge.fury.io/js/wordpress-org-mcp-server.svg)](https://badge.fury.io/js/wordpress-org-mcp-server) [![npm downloads](https://img.shields.io/npm/dm/wordpress-org-mcp-server.svg)](https://www.npmjs.com/package/wordpress-org-mcp-server)

A Model Context Protocol (MCP) server that enables Claude Code to analyze, download, and compare [WordPress.org plugins](https://wordpress.org/plugins/) with your local plugins.

**🔗 Repository:** [https://github.com/juanma-wp/wordpress-org-mcp](https://github.com/juanma-wp/wordpress-org-mcp)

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
- **Find a plugin's source repository** on GitHub, GitLab or Bitbucket, download it, and compare it with the WordPress.org build or with your local copy
- **List released versions** and **compare two releases** of a plugin
- **Read readme sections** (description, FAQ, changelog) as plain text

## Installation & Setup

Requires Node.js 18 or later.

```bash
# Register with Claude CLI
claude mcp add wordpress-org npx wordpress-org-mcp-server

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
- `regex` (boolean, optional): Treat `pattern` as a JavaScript regular expression (default: false)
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

### `find_repository_url`
Find a plugin's source code repository on GitHub, GitLab or Bitbucket. Looks at the main plugin file headers (`Plugin URI`, `GitHub Plugin URI`, …), `readme.txt`/`README.md`, `composer.json` and `package.json`, and picks the most likely URL. If none is found it says so; it never guesses a repository from the author's name.

**Parameters:**
- `slug` (string): Plugin slug

**Example:**
```
Find the GitHub repository for "query-monitor"
```

### `download_from_repository`
Download the default branch of a plugin's source repository.

**Parameters:**
- `slug` (string): Plugin slug
- `method` (string, optional): "git" (shallow clone, needs git installed) or "http" (ZIP archive, no git needed) (default: "git"; falls back to "http" if git fails)

Note: archives downloaded with "http" leave out files the repository marks as `export-ignore`, so they can contain fewer files than a git clone.

**Example:**
```
Download the original source code for "query-monitor" from its repository
```

### `compare_with_repository`
Compare the WordPress.org build of a plugin with its source repository, grouped by PHP, JS and CSS. Useful to spot build artifacts, minified files and code that is only in one of them.

**Parameters:**
- `slug` (string): Plugin slug
- `format` (string, optional): "summary", "code-focused" (PHP/JS/CSS analysis) or "detailed" (every file) (default: "code-focused")

**Example:**
```
Compare the WordPress.org version of "query-monitor" with its GitHub repository
```

### `compare_local_with_source`
Compare your local plugin with its original source: the repository when one is found and downloads, otherwise the WordPress.org version. The report says which one was used.

**Parameters:**
- `local_path` (string): Path to your local plugin directory
- `wp_org_slug` (string): WordPress.org plugin slug to use as reference
- `prefer_repo` (boolean, optional): Use the repository when available (default: true); set to false to compare with WordPress.org only
- `format` (string, optional): "summary", "code-focused" or "detailed" (default: "code-focused")

**Example:**
```
Compare my local plugin at "/path/to/my-jwt-auth" with the original "jwt-authentication-for-wp-rest-api" source code
```

**Security:** repository URLs come from third-party plugin files, so they are treated as untrusted. Only GitHub, GitLab and Bitbucket URLs whose owner and repository names are plain names (letters, digits, `.`, `_`, `-`) are accepted, and git runs without a shell. A plugin cannot make the server run commands.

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

8. **Compare with the original source code:**
   ```
   Compare my local plugin at "/path/to/my/plugin" with the original "jwt-authentication-for-wp-rest-api" source code
   ```

## Plugin Storage Locations

The server stores downloaded and extracted plugins in system directories to avoid cluttering your project workspace:

### Default Locations

**macOS:**
- **Cache** (downloads): `~/Library/Caches/wordpress-org-mcp/`
- **Extractions**: `/tmp/wordpress-org-mcp-extractions/`

Each plugin is extracted to `<slug>/`; versions extracted by `compare_plugin_versions` go to `<slug>@<version>/`. Source repositories are downloaded to `repositories/<slug>-repo/` inside the extractions directory.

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
export WP_MCP_REPO_DIR="/path/to/custom/repositories"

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
- `WP_MCP_REPO_DIR`: Custom directory for downloaded source repositories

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