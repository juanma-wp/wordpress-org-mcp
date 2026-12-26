import * as fs from 'fs/promises';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { SystemPaths } from './system-paths.js';
import { assertValidSlug, assertValidVersion, resolveWithin } from './validation.js';
import { getDownloadTimeoutMs, getHttpTimeoutMs, MAX_API_BYTES, MAX_DOWNLOAD_BYTES } from './config.js';
import { assertAllowedUrl, fetchAllowed, HttpAccessError, readBodyWithLimit } from './security/http.js';
import { logger } from './logger.js';

/**
 * Directory browse views the WordPress.org plugin API actually honors.
 * Unknown values, including "top-rated", are rewritten to the featured list.
 */
export const PLUGIN_BROWSE_VIEWS = ['popular', 'new', 'updated'] as const;

/** A WordPress.org plugin directory browse view. */
export type PluginBrowse = typeof PLUGIN_BROWSE_VIEWS[number];

/** The directory caps query_plugins per_page at 100 and page at 999. */
const MIN_PER_PAGE = 1;
const MAX_PER_PAGE = 100;
const MIN_PAGE = 1;
const MAX_PAGE = 999;
const DEFAULT_PER_PAGE = 10;

/**
 * WordPress plugin information used to choose a plugin.
 * Quality signals (installs, rating, support, tags, required plugins) come from
 * the info/1.2 API. Counts are null when the directory omits them.
 */
export interface PluginInfo {
  /** Display name of the plugin, as plain text */
  name: string;
  /** URL-friendly slug identifier */
  slug: string;
  /** Current version number */
  version: string;
  /** Direct download URL for the plugin ZIP file */
  download_link: string;
  /** Brief description of the plugin's functionality, as plain text */
  short_description: string;
  /** Plugin author name, as plain text */
  author: string;
  /** Plugin's official homepage URL */
  homepage: string;
  /** Minimum required WordPress version */
  requires: string;
  /** Latest WordPress version tested with this plugin */
  tested: string;
  /** Minimum required PHP version */
  requires_php: string;
  /**
   * Rounded active-install lower bound. 10000000 means 10 million or more.
   * Null when the directory does not report it.
   */
  active_installs: number | null;
  /** Average rating as a percentage from 0 to 100, not a 5-star score. */
  rating: number | null;
  /** Number of ratings that make up `rating`. */
  num_ratings: number | null;
  /** Review counts keyed by star value "1" through "5". */
  ratings: Record<string, number>;
  /** When the plugin was last updated, as reported by the directory. */
  last_updated: string;
  /** When the plugin was first published (YYYY-MM-DD). */
  added: string;
  /** Tag slugs. Pass one back as the search `tag` argument. */
  tags: string[];
  /** Open support threads on WordPress.org. */
  support_threads: number | null;
  /** Resolved support threads on WordPress.org. */
  support_threads_resolved: number | null;
  /**
   * Slugs this plugin requires. A non-empty list means it is an add-on for
   * those plugins, not something that installs on its own.
   */
  requires_plugins: string[];
}

/**
 * Filters for a plugin directory search.
 * `browse` cannot be combined with `query` or `tag`: the directory applies
 * browse and ignores the other filters.
 */
export interface SearchPluginsParams {
  /** Keyword search. Combines with `tag`. */
  query?: string;
  /** Tag slug, such as "contact-form". Combines with `query`. */
  tag?: string;
  /** Directory view. Used alone: popular, new, or updated. */
  browse?: string;
  /** 1-based page. Clamped to 1–999. Default 1. */
  page?: number;
  /** Results per page. Clamped to 1–100. Default 10. */
  limit?: number;
}

/**
 * A directory query that failed validation or the WordPress.org request.
 * `validation` means the arguments cannot be sent. `api` means the request was sent and failed.
 */
export class PluginQueryError extends Error {
  constructor(message: string, readonly kind: 'validation' | 'api') {
    super(message);
    this.name = 'PluginQueryError';
  }
}

/**
 * Released versions of a plugin, as listed by the WordPress.org API.
 */
export interface PluginVersions {
  /** URL-friendly slug identifier */
  slug: string;
  /** Current stable version */
  latest: string;
  /** Released versions, newest first ("trunk" excluded) */
  versions: string[];
}

/**
 * Fields requested from plugin_information so the reply stays small enough to
 * read. Versions, readme sections, and screenshots are turned off here; version
 * lists and readmes are loaded separately.
 */
const COMPACT_INFO_FIELDS: Record<string, string> = {
  'request[fields][short_description]': '1',
  'request[fields][active_installs]': '1',
  'request[fields][rating]': '1',
  'request[fields][ratings]': '1',
  'request[fields][last_updated]': '1',
  'request[fields][added]': '1',
  'request[fields][tags]': '1',
  'request[fields][requires]': '1',
  'request[fields][tested]': '1',
  'request[fields][requires_php]': '1',
  'request[fields][homepage]': '1',
  'request[fields][download_link]': '1',
  'request[fields][description]': '0',
  'request[fields][sections]': '0',
  'request[fields][versions]': '0',
  'request[fields][screenshots]': '0',
  'request[fields][banners]': '0',
  'request[fields][reviews]': '0',
  'request[fields][icons]': '0',
  'request[fields][contributors]': '0',
  'request[fields][compatibility]': '0',
  'request[fields][downloaded]': '0'
};

/**
 * WordPress.org API client for plugin operations.
 * Provides methods to search, fetch info, and download plugins from the WordPress.org repository.
 * Includes local caching to avoid redundant downloads and API calls.
 */
export class WordPressOrgAPI {
  /** Base URL for the info/1.0 plugin payload (versions and readme sections). */
  private readonly baseUrl = 'https://api.wordpress.org/plugins/info/1.0/';
  /** URL for info/1.2, which serves query_plugins and plugin_information. */
  private readonly infoUrl = 'https://api.wordpress.org/plugins/info/1.2/';
  /** Base URL for plugin downloads */
  private readonly downloadBaseUrl = 'https://downloads.wordpress.org/plugin/';
  /** Directory path where downloaded plugin files are cached */
  public readonly cacheDir: string;
  /** In-flight downloads keyed by destination path, so concurrent callers share one write. */
  private readonly inflight = new Map<string, Promise<string | null>>();

  /**
   * Initialize the WordPress.org API client.
   * @param cacheDir - Optional custom cache directory path. Uses system default if not provided.
   */
  constructor(cacheDir?: string) {
    this.cacheDir = cacheDir || SystemPaths.getCacheDir();
  }

  /**
   * Ensure the cache directory exists, creating it if necessary.
   * @throws Error if directory creation fails due to permissions or other issues
   */
  async ensureCacheDir(): Promise<void> {
    await fs.mkdir(this.cacheDir, { recursive: true });
  }

  /**
   * Fetch detailed information about a specific plugin from WordPress.org.
   * Uses info/1.2 plugin_information so active installs and the short description
   * are included. Version lists and readmes keep using fetchPluginData.
   * @param slug - The plugin slug (URL-friendly identifier)
   * @returns Plugin information object or null if plugin not found
   * @throws PluginQueryError if the directory request fails
   * @throws Error if the slug is not a valid WordPress.org slug
   */
  async getPluginInfo(slug: string): Promise<PluginInfo | null> {
    assertValidSlug(slug);

    const params = new URLSearchParams({
      action: 'plugin_information',
      'request[slug]': slug,
      ...COMPACT_INFO_FIELDS
    });
    const { status, ok, data } = await this.fetchApi(`${this.infoUrl}?${params}`);
    if (isNotFound(status, data)) {
      return null;
    }
    if (!ok || !data || data.error) {
      throw apiError('WordPress.org plugin info failed', status, data);
    }
    return toPluginInfo(data);
  }

  /**
   * List the released versions of a plugin.
   * @param slug - The plugin slug
   * @returns Versions sorted newest first, or null if the plugin is not found
   * @throws Error if the slug is not a valid WordPress.org slug
   */
  async getPluginVersions(slug: string): Promise<PluginVersions | null> {
    const data = await this.fetchPluginData(slug);
    if (!data) {
      return null;
    }

    const versions = Object.keys(data.versions || {})
      .filter(version => version !== 'trunk')
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));

    return { slug: data.slug, latest: data.version, versions };
  }

  /**
   * Get the readme sections of a plugin (description, installation, faq, changelog, ...) as plain text.
   * @param slug - The plugin slug
   * @returns Map of section name to text, or null if the plugin is not found
   * @throws Error if the slug is not a valid WordPress.org slug
   */
  async getPluginReadme(slug: string): Promise<Record<string, string> | null> {
    const data = await this.fetchPluginData(slug);
    if (!data) {
      return null;
    }

    const sections: Record<string, string> = {};
    for (const [name, html] of Object.entries(data.sections || {})) {
      sections[name] = htmlToText(String(html));
    }
    return sections;
  }

  /**
   * Fetch the info/1.0 plugin payload, which includes the version map and readme sections.
   * plugin_information is not used here: asking it for versions and sections pulls a much
   * larger document than get_plugin_info needs, and downloads only need the version string
   * from getPluginInfo. Kept separate so a failure to load quality signals cannot break
   * version lists or readmes.
   * @param slug - The plugin slug
   * @returns Parsed JSON, or null if the plugin is not found or the request fails
   * @throws Error if the slug is not a valid WordPress.org slug
   */
  private async fetchPluginData(slug: string): Promise<any | null> {
    assertValidSlug(slug);

    try {
      const { ok, data } = await this.fetchApi(`${this.baseUrl}${slug}.json`);
      if (!ok) {
        return null;
      }
      // The API answers unknown slugs with 200 and an error payload
      return data && !data.error ? data : null;
    } catch (error) {
      logger.error('Error fetching plugin info', { slug, error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /**
   * Download a plugin ZIP file from WordPress.org.
   * Uses local caching to avoid redundant downloads of the same plugin version.
   * "latest" is resolved to the current version number first, so a new release
   * is downloaded instead of reusing an older cached ZIP.
   * @param slug - The plugin slug to download
   * @param version - Plugin version to download (default: 'latest')
   * @returns Path to the downloaded ZIP file, or null if download failed
   * @throws Error if the slug or version is not safe to use in a URL or file name
   */
  async downloadPlugin(slug: string, version = 'latest'): Promise<string | null> {
    assertValidSlug(slug);
    assertValidVersion(version);
    await this.ensureCacheDir();

    let fileName = version === 'latest' ? `${slug}.zip` : `${slug}.${version}.zip`;
    let downloadUrl = `${this.downloadBaseUrl}${fileName}`;

    if (version === 'latest') {
      // A directory outage should still allow the unversioned ZIP, which is what
      // "latest" meant before the version could be resolved.
      let info: PluginInfo | null = null;
      try {
        info = await this.getPluginInfo(slug);
      } catch (error) {
        logger.error('Error resolving latest plugin version', {
          slug,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (info?.version) {
        assertValidVersion(info.version);
        fileName = `${slug}.${info.version}.zip`;
        downloadUrl = `${this.downloadBaseUrl}${fileName}`;
        if (info.download_link) {
          try {
            assertAllowedUrl(info.download_link);
            downloadUrl = info.download_link;
          } catch (error) {
            logger.error('Ignoring download_link outside the WordPress.org allowlist', {
              slug,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
      }
    }

    try {
      assertAllowedUrl(downloadUrl);
    } catch (error) {
      logger.error('Rejected plugin download URL', {
        slug,
        error: error instanceof Error ? error.message : String(error),
      });
      downloadUrl = `${this.downloadBaseUrl}${fileName}`;
      assertAllowedUrl(downloadUrl);
    }

    const filePath = resolveWithin(this.cacheDir, fileName);
    if (!filePath) throw new Error('Invalid plugin cache path');

    const existing = this.inflight.get(filePath);
    if (existing) {
      return existing;
    }

    const download = this.downloadToCache(slug, downloadUrl, filePath);
    this.inflight.set(filePath, download);
    try {
      return await download;
    } finally {
      this.inflight.delete(filePath);
    }
  }

  private async downloadToCache(slug: string, downloadUrl: string, filePath: string): Promise<string | null> {
    try {
      await fs.access(filePath);
      return filePath;
    } catch {
      // File doesn't exist, download it
    }

    await this.ensureCacheDir();
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;

    try {
      const response = await fetchAllowed(downloadUrl, getDownloadTimeoutMs());
      if (!response.ok) {
        return null;
      }

      if (!response.body) {
        throw new Error('No response body');
      }

      const declared = Number(response.headers?.get?.('content-length') ?? '');
      if (Number.isFinite(declared) && declared > MAX_DOWNLOAD_BYTES) {
        throw new HttpAccessError(`Download exceeds the ${MAX_DOWNLOAD_BYTES} byte limit`);
      }

      let received = 0;
      const limiter = new Transform({
        transform(chunk, _encoding, callback) {
          received += chunk.length;
          if (received > MAX_DOWNLOAD_BYTES) {
            callback(new HttpAccessError(`Download exceeds the ${MAX_DOWNLOAD_BYTES} byte limit`));
            return;
          }
          callback(null, chunk);
        },
      });

      const fileStream = createWriteStream(tempPath);
      await pipeline(response.body, limiter, fileStream);
      await fs.rename(tempPath, filePath);

      return filePath;
    } catch (error) {
      await fs.rm(tempPath, { force: true });
      try {
        await fs.access(filePath);
        return filePath;
      } catch {
        logger.error('Error downloading plugin', {
          slug,
          error: error instanceof Error ? error.message : String(error),
        });
        return null;
      }
    }
  }

  /**
   * Search the WordPress.org plugin directory.
   * Pass a query string for the original keyword search, or a params object to
   * add a tag, a browse view, or a page.
   * @param query - Search query, or a {@link SearchPluginsParams} object
   * @param limit - Maximum results when `query` is a string (default 10, clamped to 1–100)
   * @returns Matching plugins, or an empty array when the directory has no matches
   * @throws PluginQueryError when the arguments conflict or the directory request fails
   */
  async searchPlugins(query: string, limit?: number): Promise<PluginInfo[]>;
  async searchPlugins(params: SearchPluginsParams): Promise<PluginInfo[]>;
  async searchPlugins(queryOrParams: string | SearchPluginsParams, limit = DEFAULT_PER_PAGE): Promise<PluginInfo[]> {
    const params: SearchPluginsParams = typeof queryOrParams === 'string'
      ? { query: queryOrParams, limit }
      : queryOrParams;
    const request = normalizeSearch(params);

    const searchParams = new URLSearchParams({
      action: 'query_plugins',
      'request[per_page]': String(request.limit),
      'request[page]': String(request.page),
      ...COMPACT_INFO_FIELDS
    });
    if (request.query) searchParams.set('request[search]', request.query);
    if (request.tag) searchParams.set('request[tag]', request.tag);
    if (request.browse) searchParams.set('request[browse]', request.browse);

    const { status, ok, data } = await this.fetchApi(`${this.infoUrl}?${searchParams}`);
    if (!ok || !data || data.error || !Array.isArray(data.plugins)) {
      throw apiError('WordPress.org plugin search failed', status, data);
    }
    return data.plugins.map((plugin: any) => toPluginInfo(plugin));
  }

  /**
   * GET a WordPress.org info/1.2 URL and parse the JSON body.
   * @param url - Fully built API URL
   * @returns HTTP status, ok flag, and parsed body (null when the body is not JSON)
   * @throws PluginQueryError when the connection fails
   */
  private async fetchApi(url: string): Promise<{ status: number; ok: boolean; data: any }> {
    let response;
    try {
      response = await fetchAllowed(url, getHttpTimeoutMs());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new PluginQueryError(`WordPress.org API request failed: ${reason}`, 'api');
    }

    let data: any = null;
    try {
      if (response.body) {
        const body = await readBodyWithLimit(response, MAX_API_BYTES);
        data = body.length > 0 ? JSON.parse(body.toString('utf8')) : null;
      } else if (typeof response.json === 'function') {
        data = await response.json();
      }
    } catch (error) {
      if (error instanceof HttpAccessError) {
        throw new PluginQueryError(error.message, 'api');
      }
      data = null;
    }
    return { status: response.status, ok: response.ok, data };
  }
}

/**
 * Validate and clamp a plugin search.
 * browse is rejected together with query or tag because Plugins_Info_API_Request
 * applies browse first and then skips tag and search entirely.
 */
function normalizeSearch(params: SearchPluginsParams): { query?: string; tag?: string; browse?: PluginBrowse; page: number; limit: number } {
  if (params == null || typeof params !== 'object') {
    throw new PluginQueryError(
      'Provide a query, a tag, or a browse view (popular, new, or updated).',
      'validation'
    );
  }

  const query = optionalString(params.query, 'query');
  const tag = params.tag == null || params.tag === '' ? undefined : normalizeTag(params.tag);
  const browse = parseBrowse(params.browse);
  const limit = clampInt(params.limit, DEFAULT_PER_PAGE, MIN_PER_PAGE, MAX_PER_PAGE, 'limit');
  const page = clampInt(params.page, MIN_PAGE, MIN_PAGE, MAX_PAGE, 'page');

  if (browse && (query || tag)) {
    throw new PluginQueryError(
      'browse cannot be combined with query or tag. The WordPress.org API applies browse and ignores both, so pass browse alone (popular, new, or updated), or pass query and/or tag without browse.',
      'validation'
    );
  }
  if (!query && !tag && !browse) {
    throw new PluginQueryError(
      'Provide a query, a tag, or a browse view (popular, new, or updated).',
      'validation'
    );
  }

  return { query, tag, browse, page, limit };
}

/**
 * Accept a directory browse view. "top-rated" is called out because the
 * directory silently treats it, and any other unknown value, as featured.
 */
function parseBrowse(value: unknown): PluginBrowse | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new PluginQueryError('browse must be one of: popular, new, updated', 'validation');
  }
  const browse = value.trim().toLowerCase();
  if ((PLUGIN_BROWSE_VIEWS as readonly string[]).includes(browse)) {
    return browse as PluginBrowse;
  }
  const topRated = browse === 'top-rated' || browse === 'toprated'
    ? ' top-rated is not a directory view: WordPress.org rewrites unknown browse values to the featured list, so it is rejected here.'
    : '';
  throw new PluginQueryError(`browse must be one of: popular, new, updated.${topRated}`, 'validation');
}

/**
 * Normalize a tag to the slug form the directory stores, such as "contact-form".
 */
function normalizeTag(value: unknown): string {
  if (typeof value !== 'string') {
    throw new PluginQueryError('tag must be a tag slug such as "contact-form"', 'validation');
  }
  const slug = value.trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    throw new PluginQueryError('tag must be a tag slug such as "contact-form"', 'validation');
  }
  return slug;
}

function optionalString(value: unknown, label: string): string | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') {
    throw new PluginQueryError(`${label} must be a string`, 'validation');
  }
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function clampInt(value: unknown, fallback: number, min: number, max: number, label: string): number {
  if (value == null || value === '') return fallback;
  const numeric = typeof value === 'number'
    ? value
    : typeof value === 'string' ? Number(value.trim()) : Number.NaN;
  if (!Number.isFinite(numeric)) {
    throw new PluginQueryError(`${label} must be a number`, 'validation');
  }
  return Math.min(max, Math.max(min, Math.floor(numeric)));
}

function isNotFound(status: number, data: any): boolean {
  if (status === 404) return true;
  return typeof data?.error === 'string' && /not found/i.test(data.error);
}

function apiError(prefix: string, status: number, data: any): PluginQueryError {
  const detail = typeof data?.error === 'string' && data.error ? `: ${data.error}` : '';
  const code = status ? `HTTP ${status}` : 'HTTP error';
  return new PluginQueryError(`${prefix}: ${code}${detail}`, 'api');
}

/**
 * Map a query_plugins row or a plugin_information payload onto the compact plugin shape.
 */
function toPluginInfo(plugin: any): PluginInfo {
  return {
    name: plainText(plugin?.name),
    slug: asString(plugin?.slug),
    version: asString(plugin?.version),
    download_link: asString(plugin?.download_link),
    short_description: plainText(plugin?.short_description),
    author: plainText(plugin?.author),
    homepage: asString(plugin?.homepage),
    requires: asString(plugin?.requires),
    tested: asString(plugin?.tested),
    requires_php: asString(plugin?.requires_php),
    active_installs: asCount(plugin?.active_installs),
    rating: asCount(plugin?.rating),
    num_ratings: asCount(plugin?.num_ratings),
    ratings: asRatings(plugin?.ratings),
    last_updated: asString(plugin?.last_updated),
    added: asString(plugin?.added),
    tags: asTags(plugin?.tags),
    support_threads: asCount(plugin?.support_threads),
    support_threads_resolved: asCount(plugin?.support_threads_resolved),
    requires_plugins: asSlugList(plugin?.requires_plugins)
  };
}

function asString(value: unknown): string {
  if (value == null || value === false) return '';
  return String(value);
}

function asCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

function asRatings(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const ratings: Record<string, number> = {};
  for (const star of ['1', '2', '3', '4', '5']) {
    const count = asCount((value as Record<string, unknown>)[star]);
    if (count !== null) ratings[star] = count;
  }
  return ratings;
}

function asTags(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(item => plainText(item)).filter(Boolean);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>);
  }
  return [];
}

function asSlugList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map(item => asString(item)).filter(Boolean);
  }
  if (value && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>);
  }
  return [];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  rsquo: '\u2019',
  lsquo: '\u2018',
  rdquo: '\u201d',
  ldquo: '\u201c'
};

/**
 * Decode the HTML entities WordPress.org puts in names, authors, and readmes.
 */
function decodeEntities(text: string): string {
  const numeric = text
    .replace(/&#(\d+);/g, (raw, code) => fromCodePoint(Number(code), raw))
    .replace(/&#x([0-9a-f]+);/gi, (raw, code) => fromCodePoint(parseInt(code, 16), raw));
  // Two passes so "&amp;quot;" becomes "&quot;" and then '"'.
  return decodeNamed(decodeNamed(numeric));
}

function decodeNamed(text: string): string {
  return text.replace(/&([a-z]+);/gi, (entity, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? entity);
}

function fromCodePoint(code: number, raw: string): string {
  if (!Number.isInteger(code) || code < 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
    return raw;
  }
  return String.fromCodePoint(code);
}

/**
 * Strip tags and decode entities, then collapse whitespace. Used for names and authors.
 */
function plainText(value: unknown): string {
  if (value == null || value === false) return '';
  return decodeEntities(String(value).replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim();
}

/**
 * Convert the small HTML subset used in WordPress.org readme sections to plain text.
 * @param html - Section HTML
 * @returns Plain text with list items as "- " lines
 */
function htmlToText(html: string): string {
  return decodeEntities(html
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<\/(p|h[1-6]|ul|ol|pre|blockquote)>/gi, '\n\n')
    .replace(/<\/li>\s*/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
