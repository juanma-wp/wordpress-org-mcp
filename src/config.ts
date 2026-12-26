/** Hosts this server may contact. Redirects to any other host are rejected. */
export const ALLOWED_DOWNLOAD_HOSTS = ['api.wordpress.org', 'downloads.wordpress.org'] as const;

/** Maximum JSON body accepted from the WordPress.org API. */
export const MAX_API_BYTES = 8 * 1024 * 1024;

/** Maximum plugin ZIP download size. */
export const MAX_DOWNLOAD_BYTES = 50 * 1024 * 1024;

/** Maximum uncompressed size of one ZIP entry. */
export const MAX_ZIP_ENTRY_BYTES = 20 * 1024 * 1024;

/** Maximum total uncompressed size of one plugin ZIP. */
export const MAX_ZIP_TOTAL_BYTES = 100 * 1024 * 1024;

/** Maximum number of entries extracted from one plugin ZIP. */
export const MAX_ZIP_ENTRIES = 10_000;

/** Maximum bytes returned by read_plugin_file. */
export const MAX_READ_BYTES = 2 * 1024 * 1024;

/** Default timeout for WordPress.org HTTP requests. */
export const DEFAULT_HTTP_TIMEOUT_MS = 15_000;

/** Default timeout for plugin ZIP downloads. */
export const DEFAULT_DOWNLOAD_TIMEOUT_MS = 60_000;

/** Default timeout applied to every tool handler. */
export const DEFAULT_TOOL_TIMEOUT_MS = 60_000;

/** Upper bound for WP_MCP_TOOL_TIMEOUT_MS. */
export const MAX_TOOL_TIMEOUT_MS = 180_000;

function parsePositiveInt(raw: string | undefined, fallback: number, max: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

export function getHttpTimeoutMs(): number {
  return parsePositiveInt(process.env.WP_MCP_HTTP_TIMEOUT_MS, DEFAULT_HTTP_TIMEOUT_MS, 60_000);
}

export function getDownloadTimeoutMs(): number {
  return parsePositiveInt(process.env.WP_MCP_DOWNLOAD_TIMEOUT_MS, DEFAULT_DOWNLOAD_TIMEOUT_MS, 120_000);
}

export function getToolTimeoutMs(): number {
  return parsePositiveInt(process.env.WP_MCP_TOOL_TIMEOUT_MS, DEFAULT_TOOL_TIMEOUT_MS, MAX_TOOL_TIMEOUT_MS);
}

/**
 * Directory compare_plugins and get_file_diff may read.
 * Defaults to the process working directory.
 */
export function getAllowedRoot(): string {
  const configured = process.env.WP_MCP_ALLOWED_ROOT?.trim();
  return configured && configured.length > 0 ? configured : process.cwd();
}
