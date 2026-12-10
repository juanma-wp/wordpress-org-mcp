import fetch from 'node-fetch';
import * as fs from 'fs/promises';
import * as path from 'path';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { SystemPaths } from './system-paths.js';
import { assertValidSlug, assertValidVersion } from './validation.js';

/**
 * WordPress plugin information structure as returned by the WordPress.org API.
 * Contains essential metadata about a plugin including version, download link, and requirements.
 */
export interface PluginInfo {
  /** Display name of the plugin */
  name: string;
  /** URL-friendly slug identifier */
  slug: string;
  /** Current version number */
  version: string;
  /** Direct download URL for the plugin ZIP file */
  download_link: string;
  /** Brief description of the plugin's functionality */
  short_description: string;
  /** Plugin author name or organization */
  author: string;
  /** Plugin's official homepage URL */
  homepage: string;
  /** Minimum required WordPress version */
  requires: string;
  /** Latest WordPress version tested with this plugin */
  tested: string;
  /** Minimum required PHP version */
  requires_php: string;
}

/**
 * WordPress.org API client for plugin operations.
 * Provides methods to search, fetch info, and download plugins from the WordPress.org repository.
 * Includes local caching to avoid redundant downloads and API calls.
 */
export class WordPressOrgAPI {
  /** Base URL for WordPress.org plugin API */
  private readonly baseUrl = 'https://api.wordpress.org/plugins/info/1.0/';
  /** URL for the plugin search API (query_plugins is only served by info/1.2) */
  private readonly searchUrl = 'https://api.wordpress.org/plugins/info/1.2/';
  /** Base URL for plugin downloads */
  private readonly downloadBaseUrl = 'https://downloads.wordpress.org/plugin/';
  /** Directory path where downloaded plugin files are cached */
  public readonly cacheDir: string;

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
    try {
      await fs.mkdir(this.cacheDir, { recursive: true });
    } catch (error) {
      // Directory might already exist
    }
  }

  /**
   * Fetch detailed information about a specific plugin from WordPress.org.
   * @param slug - The plugin slug (URL-friendly identifier)
   * @returns Plugin information object or null if plugin not found
   * @throws Error if the slug is not a valid WordPress.org slug
   */
  async getPluginInfo(slug: string): Promise<PluginInfo | null> {
    assertValidSlug(slug);

    try {
      const response = await fetch(`${this.baseUrl}${slug}.json`);
      if (!response.ok) {
        return null;
      }

      const data = await response.json() as any;
      return {
        name: data.name,
        slug: data.slug,
        version: data.version,
        download_link: data.download_link,
        short_description: data.short_description,
        author: data.author,
        homepage: data.homepage,
        requires: data.requires,
        tested: data.tested,
        requires_php: data.requires_php
      };
    } catch (error) {
      console.error(`Error fetching plugin info for ${slug}:`, error);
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
      const info = await this.getPluginInfo(slug);
      // If the version can't be resolved (offline, API error), fall back to the unversioned ZIP
      if (info?.version) {
        assertValidVersion(info.version);
        fileName = `${slug}.${info.version}.zip`;
        downloadUrl = info.download_link || `${this.downloadBaseUrl}${fileName}`;
      }
    }

    const filePath = path.join(this.cacheDir, fileName);

    // Check if already cached
    try {
      await fs.access(filePath);
      return filePath;
    } catch {
      // File doesn't exist, download it
    }

    // Write to a temporary file and rename it when complete, so an interrupted
    // download never leaves a truncated ZIP in the cache
    const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;

    try {
      const response = await fetch(downloadUrl);
      if (!response.ok) {
        return null;
      }

      if (!response.body) {
        throw new Error('No response body');
      }

      const fileStream = createWriteStream(tempPath);
      await pipeline(response.body, fileStream);
      await fs.rename(tempPath, filePath);

      return filePath;
    } catch (error) {
      await fs.rm(tempPath, { force: true });
      console.error(`Error downloading plugin ${slug}:`, error);
      return null;
    }
  }

  /**
   * Search for plugins on WordPress.org by keyword.
   * @param query - Search query string to match against plugin names and descriptions
   * @param limit - Maximum number of results to return (default: 10)
   * @returns Array of plugin information objects matching the search query
   */
  async searchPlugins(query: string, limit = 10): Promise<PluginInfo[]> {
    try {
      const params = new URLSearchParams({
        action: 'query_plugins',
        'request[search]': query,
        'request[per_page]': String(limit)
      });
      const response = await fetch(`${this.searchUrl}?${params}`);

      if (!response.ok) {
        return [];
      }

      const data = await response.json() as any;
      return data.plugins?.map((plugin: any) => ({
        name: plugin.name,
        slug: plugin.slug,
        version: plugin.version,
        download_link: plugin.download_link,
        short_description: plugin.short_description,
        author: plugin.author,
        homepage: plugin.homepage,
        requires: plugin.requires,
        tested: plugin.tested,
        requires_php: plugin.requires_php
      })) || [];
    } catch (error) {
      console.error(`Error searching plugins for "${query}":`, error);
      return [];
    }
  }
}