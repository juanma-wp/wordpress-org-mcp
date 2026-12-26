import * as yauzl from 'yauzl';
import * as fs from 'fs/promises';
import * as path from 'path';
import { createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { SystemPaths } from './system-paths.js';
import { assertValidSlug, assertValidVersion, resolveWithin } from './validation.js';
import { RE2 } from 're2-wasm';
import {
  MAX_DOWNLOAD_BYTES,
  MAX_READ_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
} from './config.js';
import { openRegularFile, PathAccessError, resolvePathWithinRoot } from './security/paths.js';
import { logger } from './logger.js';

/** Directories that never hold plugin source worth searching. */
const SEARCH_IGNORED_DIRS = new Set(['.git', '.svn', 'node_modules']);
/** Files larger than this are skipped when searching (usually bundled or minified assets). */
const SEARCH_MAX_FILE_BYTES = 1024 * 1024;
/** Bytes inspected for a NUL byte to decide whether a file is binary. */
const BINARY_SNIFF_BYTES = 8000;
/** Matched lines longer than this are cut in search results. */
const SEARCH_MAX_LINE_CHARS = 300;

/** Options for searching the code of an extracted plugin. */
export interface CodeSearchOptions {
  /** Text or regular expression to look for */
  pattern: string;
  /** Treat pattern as a regular expression (default: plain text) */
  regex?: boolean;
  /** Match case exactly (default: false) */
  caseSensitive?: boolean;
  /** Only search files with this extension, e.g. ".php" */
  extension?: string;
  /** Stop after this many matching lines (default: 100) */
  maxResults?: number;
}

/** A single line that matched a code search. */
export interface CodeSearchMatch {
  file: string;
  line: number;
  text: string;
}

/** Result of searching the code of an extracted plugin. */
export interface CodeSearchResult {
  matches: CodeSearchMatch[];
  filesSearched: number;
  /** True when maxResults was reached and more matches may exist */
  truncated: boolean;
}

/**
 * Represents a plugin that has been extracted from a ZIP file.
 * Contains metadata about the extraction location and included files.
 */
export interface ExtractedPlugin {
  /** The plugin slug identifier */
  slug: string;
  /** Absolute path to the directory where the plugin was extracted */
  extractPath: string;
  /** Array of relative file paths within the extracted plugin */
  files: string[];
}

/**
 * Utility class for extracting WordPress plugin ZIP files and analyzing their contents.
 * Handles ZIP file extraction, file listing, content reading, and directory structure analysis.
 */
export class PluginExtractor {
  /** Directory path where plugins are extracted */
  public readonly extractDir: string;

  /**
   * Initialize the plugin extractor.
   * @param extractDir - Optional custom extraction directory path. Uses system temp directory if not provided.
   */
  constructor(extractDir?: string) {
    this.extractDir = extractDir || SystemPaths.getTempDir();
  }

  /**
   * Ensure the extraction directory exists, creating it if necessary.
   * @throws Error if directory creation fails due to permissions or other issues
   */
  async ensureExtractDir(): Promise<void> {
    try {
      await fs.mkdir(this.extractDir, { recursive: true });
    } catch {
      // Directory might already exist
    }
  }

  /**
   * Extract a plugin ZIP file to the extraction directory.
   * Cleans up any existing extraction before extracting the new version.
   * @param zipPath - Absolute path to the ZIP file to extract
   * @param slug - Plugin slug identifier for naming the extraction directory
   * @param version - Optional version; when given, extracts to "<slug>@<version>" so several
   *                  versions of the same plugin can be extracted side by side
   * @returns ExtractedPlugin object with extraction details, or null if extraction fails
   * @throws Error if the slug is invalid, the ZIP cannot be opened, an entry escapes the
   *         extraction directory, or extraction fails
   */
  async extractPlugin(zipPath: string, slug: string, version?: string): Promise<ExtractedPlugin | null> {
    assertValidSlug(slug);
    if (version !== undefined) {
      assertValidVersion(version);
    }
    await this.ensureExtractDir();

    const extractPath = resolveWithin(this.extractDir, version ? `${slug}@${version}` : slug);
    if (!extractPath) throw new Error('Unsafe extraction path');

    // Clean up existing extraction
    try {
      await fs.rm(extractPath, { recursive: true, force: true });
    } catch {
      // Directory might not exist
    }

    await fs.mkdir(extractPath, { recursive: true });

    const zipStats = await fs.stat(zipPath);
    if (!zipStats.isFile()) {
      throw new Error('ZIP path is not a regular file');
    }
    if (zipStats.size > MAX_DOWNLOAD_BYTES) {
      throw new Error(`ZIP exceeds the ${MAX_DOWNLOAD_BYTES} byte limit`);
    }

    return new Promise((resolve, reject) => {
      yauzl.open(zipPath, { lazyEntries: true }, (err, zipfile) => {
        if (err) {
          reject(err);
          return;
        }

        if (!zipfile) {
          reject(new Error('Failed to open zip file'));
          return;
        }

        const files: string[] = [];
        let entryCount = 0;
        let totalUncompressed = 0;

        zipfile.readEntry();

        zipfile.on('entry', (entry) => {
          entryCount += 1;
          if (entryCount > MAX_ZIP_ENTRIES) {
            zipfile.close();
            reject(new Error(`ZIP exceeds the ${MAX_ZIP_ENTRIES} entry limit`));
            return;
          }

          if (entry.uncompressedSize > MAX_ZIP_ENTRY_BYTES) {
            zipfile.close();
            reject(new Error(`ZIP entry exceeds the ${MAX_ZIP_ENTRY_BYTES} byte limit: ${entry.fileName}`));
            return;
          }

          totalUncompressed += entry.uncompressedSize;
          if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) {
            zipfile.close();
            reject(new Error(`ZIP exceeds the ${MAX_ZIP_TOTAL_BYTES} byte uncompressed limit`));
            return;
          }

          // Refuse entries like "../../evil.php" that would land outside extractPath
          const targetPath = resolveWithin(extractPath, entry.fileName);
          if (!targetPath) {
            zipfile.close();
            reject(new Error(`Unsafe path in ZIP file: ${entry.fileName}`));
            return;
          }

          if (/\/$/.test(entry.fileName)) {
            // Directory entry
            const dirPath = targetPath;
            fs.mkdir(dirPath, { recursive: true }).then(() => {
              zipfile.readEntry();
            }).catch(reject);
          } else {
            // File entry
            zipfile.openReadStream(entry, (streamErr, readStream) => {
              if (streamErr) {
                reject(streamErr);
                return;
              }

              if (!readStream) {
                reject(new Error('Failed to open read stream'));
                return;
              }

              const filePath = targetPath;
              const dir = path.dirname(filePath);
              let written = 0;
              const limiter = new Transform({
                transform(chunk, _encoding, callback) {
                  written += chunk.length;
                  if (written > MAX_ZIP_ENTRY_BYTES) {
                    callback(new Error(`ZIP entry exceeds the ${MAX_ZIP_ENTRY_BYTES} byte limit: ${entry.fileName}`));
                    return;
                  }
                  callback(null, chunk);
                },
              });

              fs.mkdir(dir, { recursive: true }).then(() => {
                const writeStream = createWriteStream(filePath);

                pipeline(readStream, limiter, writeStream).then(() => {
                  files.push(entry.fileName);
                  zipfile.readEntry();
                }).catch(reject);
              }).catch(reject);
            });
          }
        });

        zipfile.on('end', () => {
          resolve({
            slug,
            extractPath,
            files
          });
        });

        zipfile.on('error', reject);
      });
    });
  }

  /**
   * Get a list of all files in an extracted plugin directory.
   * @param extractedPlugin - The extracted plugin to analyze
   * @param extension - Optional file extension filter (e.g., '.php', '.js')
   * @returns Array of relative file paths, optionally filtered by extension
   */
  async getPluginFiles(extractedPlugin: ExtractedPlugin, extension?: string): Promise<string[]> {
    const files: string[] = [];

    async function walkDir(dir: string): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const relative = path.relative(extractedPlugin.extractPath, dir);
        const fullPath = resolveWithin(extractedPlugin.extractPath, relative ? `${relative}${path.sep}${entry.name}` : entry.name);
        if (!fullPath) throw new Error('Unsafe plugin entry path');
        const relativePath = path.relative(extractedPlugin.extractPath, fullPath);

        if (entry.isDirectory()) {
          await walkDir(fullPath);
        } else if (entry.isFile()) {
          if (!extension || path.extname(entry.name) === extension) {
            files.push(relativePath);
          }
        }
      }
    }

    await walkDir(extractedPlugin.extractPath);
    return files.sort();
  }

  /**
   * Read the contents of a specific file from an extracted plugin.
   * @param extractedPlugin - The extracted plugin containing the file
   * @param filePath - Relative path to the file within the plugin directory
   * @returns File contents as a string, or null if file cannot be read or is outside the plugin
   */
  async readPluginFile(extractedPlugin: ExtractedPlugin, filePath: string): Promise<string | null> {
    try {
      const fullPath = await resolvePathWithinRoot(extractedPlugin.extractPath, filePath);
      const { handle, size } = await openRegularFile(fullPath);
      try {
        if (size > MAX_READ_BYTES) {
          throw new PathAccessError(`File exceeds the ${MAX_READ_BYTES} byte read limit`);
        }
        return await handle.readFile({ encoding: 'utf8' });
      } finally {
        await handle.close();
      }
    } catch (error) {
      logger.error('Error reading plugin file', {
        filePath,
        error: error instanceof Error ? error.message : String(error),
      });
      return null;
    }
  }

  /**
   * Get the directory that holds the plugin's own files.
   * WordPress.org ZIPs wrap everything in a top-level folder named after the slug
   * (e.g. "hello-dolly/hello.php"), so the real root is usually extractPath/slug.
   * @param extractedPlugin - The extracted plugin
   * @returns extractPath/slug if that folder exists, otherwise extractPath
   */
  async getPluginRoot(extractedPlugin: ExtractedPlugin): Promise<string> {
    const nested = resolveWithin(extractedPlugin.extractPath, extractedPlugin.slug);
    if (!nested) return extractedPlugin.extractPath;
    try {
      const stats = await fs.stat(nested);
      if (stats.isDirectory()) {
        return nested;
      }
    } catch {
      // No nested folder: files live directly in extractPath
    }
    return extractedPlugin.extractPath;
  }

  /**
   * Build a hierarchical structure representation of the plugin directory.
   * Creates a nested object representing the file system structure with file metadata.
   * @param extractedPlugin - The extracted plugin to analyze
   * @returns Nested object representing the directory structure with file metadata (size, modified date, extension)
   */
  async getPluginStructure(extractedPlugin: ExtractedPlugin): Promise<any> {
    const structure: any = {};

    async function buildStructure(dir: string, obj: any): Promise<void> {
      const entries = await fs.readdir(dir, { withFileTypes: true });

      for (const entry of entries) {
        const relative = path.relative(extractedPlugin.extractPath, dir);
        const fullPath = resolveWithin(extractedPlugin.extractPath, relative ? `${relative}${path.sep}${entry.name}` : entry.name);
        if (!fullPath) throw new Error('Unsafe plugin entry path');

        if (entry.isDirectory()) {
          obj[entry.name] = {};
          await buildStructure(fullPath, obj[entry.name]);
        } else if (entry.isFile()) {
          const stats = await fs.stat(fullPath);
          obj[entry.name] = {
            size: stats.size,
            modified: stats.mtime,
            extension: path.extname(entry.name)
          };
        }
      }
    }

    await buildStructure(extractedPlugin.extractPath, structure);
    return structure;
  }

  /**
   * Search the text files under a plugin directory, line by line.
   * Skips .git, .svn and node_modules, binary files and files over 1 MB.
   * @param rootDir - Plugin directory to search
   * @param options - Pattern and filters
   * @returns Matching lines with file paths relative to rootDir
   * @throws Error if the pattern is empty or not a valid regular expression
   */
  async searchPluginCode(rootDir: string, options: CodeSearchOptions): Promise<CodeSearchResult> {
    const { pattern, regex = false, caseSensitive = false, extension, maxResults = 100 } = options;
    if (typeof pattern !== 'string' || pattern.length === 0) {
      throw new Error('Search pattern must be a non-empty string');
    }

    const source = regex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let matcher: RE2;
    try {
      matcher = new RE2(source, caseSensitive ? 'u' : 'iu');
    } catch (error) {
      throw new Error(`Invalid regular expression: ${(error as Error).message}`);
    }

    const result: CodeSearchResult = { matches: [], filesSearched: 0, truncated: false };

    const searchDir = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      entries.sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        if (result.truncated) {
          return;
        }
        const relative = path.relative(rootDir, dir);
        const fullPath = resolveWithin(rootDir, relative ? `${relative}${path.sep}${entry.name}` : entry.name);
        if (!fullPath) throw new Error('Unsafe plugin entry path');

        if (entry.isDirectory()) {
          if (!SEARCH_IGNORED_DIRS.has(entry.name)) {
            await searchDir(fullPath);
          }
          continue;
        }
        if (!entry.isFile() || (extension && path.extname(entry.name) !== extension)) {
          continue;
        }

        const stats = await fs.stat(fullPath);
        if (stats.size > SEARCH_MAX_FILE_BYTES) {
          continue;
        }
        const buffer = await fs.readFile(fullPath);
        if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
          continue;
        }

        result.filesSearched++;
        const relativePath = path.relative(rootDir, fullPath).split(path.sep).join('/');
        const lines = buffer.toString('utf-8').split(/\r?\n/);

        for (let i = 0; i < lines.length; i++) {
          if (!matcher.test(lines[i])) {
            continue;
          }
          if (result.matches.length >= maxResults) {
            result.truncated = true;
            return;
          }
          const text = lines[i].trim();
          result.matches.push({
            file: relativePath,
            line: i + 1,
            text: text.length > SEARCH_MAX_LINE_CHARS ? `${text.slice(0, SEARCH_MAX_LINE_CHARS)}…` : text
          });
        }
      }
    };

    await searchDir(rootDir);
    return result;
  }
}
