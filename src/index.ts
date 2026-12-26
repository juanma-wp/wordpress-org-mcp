#!/usr/bin/env node

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { PluginQueryError, WordPressOrgAPI } from './wordpress-api.js';
import { PluginExtractor } from './plugin-extractor.js';
import { PluginComparator } from './plugin-comparator.js';
import * as fs from 'fs/promises';
import { createRequire } from 'module';
import { assertValidSlug, resolveWithin } from './validation.js';
import { formatSecurityReport, reviewChanges, scanPlugin } from './security-review.js';
import { getAllowedRoot, getToolTimeoutMs } from './config.js';
import { logger } from './logger.js';
import { parseToolArgs, toolInputJsonSchema, TOOL_SCHEMAS, type ToolName } from './schemas.js';
import { PathAccessError, resolvePathWithinRoot } from './security/paths.js';
import { wrapUntrustedContent } from './security/untrusted.js';
import { withTimeout } from './timeout.js';

/** Package version, reported to MCP clients during initialization */
const { version: packageVersion } = createRequire(import.meta.url)('../package.json') as { version: string };

/**
 * WordPress.org MCP (Model Context Protocol) Server
 *
 * Provides tools for searching, downloading, extracting, and comparing WordPress plugins
 * from the WordPress.org repository. The server exposes various tools through the MCP protocol
 * to enable plugin analysis, comparison with local versions, and file-level diff operations.
 *
 * Main capabilities:
 * - Search for plugins on WordPress.org
 * - Download plugin ZIP files
 * - Extract and analyze plugin contents
 * - Compare local plugins with WordPress.org versions
 * - Generate file-level diffs
 * - List released versions, read readme sections and compare two released versions
 */
export class WordPressOrgMCPServer {
  /** The MCP server instance for handling protocol communication */
  protected server: Server;
  /** WordPress.org API client for plugin operations */
  private api: WordPressOrgAPI;
  /** Plugin extraction utility for handling ZIP files */
  private extractor: PluginExtractor;
  /** Plugin comparison utility for generating diffs */
  private comparator: PluginComparator;

  /**
   * Initialize the WordPress.org MCP server with all required components.
   * Sets up the MCP server, API client, extractor, and comparator with optional custom directories.
   */
  constructor() {
    this.server = new Server(
      {
        name: 'wordpress-org-mcp-server',
        version: packageVersion,
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    // Support custom paths via environment variables
    const customCacheDir = process.env.WP_MCP_CACHE_DIR;
    const customExtractDir = process.env.WP_MCP_EXTRACT_DIR;

    this.api = new WordPressOrgAPI(customCacheDir);
    this.extractor = new PluginExtractor(customExtractDir);
    this.comparator = new PluginComparator();

    this.setupToolHandlers();
  }

  /**
   * Set up all MCP tool handlers and their schemas.
   * Registers handlers for listing available tools and executing tool calls.
   * Each tool is defined with its input schema and mapped to its implementation method.
   */
  private setupToolHandlers() {
    this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: ([
        {
          name: 'search_plugins',
          description: 'Search the WordPress.org plugin directory and compare candidates before choosing one. Each result includes active_installs (a rounded lower bound: 10000000 means 10 million or more), rating (0–100 percent, not stars; 80 is about 4/5), num_ratings, ratings (counts for stars 1–5), last_updated, added, tags (slugs), support_threads, support_threads_resolved, requires, tested, requires_php, and requires_plugins. A non-empty requires_plugins list means the plugin is an add-on for those slugs, not a standalone plugin. Prefer a higher active_installs, a higher rating backed by more num_ratings, a recent last_updated, and an empty requires_plugins when the task needs something that installs on its own. Pass query and/or tag together to search. Pass browse alone for a directory view: popular (most installed), new (newest), or updated (recently updated). Do not combine browse with query or tag — the directory applies browse and ignores both, and this tool rejects that combination. top-rated is not a directory view (unknown browse values are returned as the featured list). limit is clamped to 1–100 (default 10). page is 1-based and clamped to 1–999 (default 1). An empty array means no matches. Directory failures are errors, not an empty array.',
          inputSchema: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description: 'Keywords matched against plugin names and descriptions. Optional when tag or browse is set. Cannot be combined with browse.'
              },
              tag: {
                type: 'string',
                description: 'Tag slug, for example "contact-form". Spaces are normalized to hyphens. Combines with query. Cannot be combined with browse.'
              },
              browse: {
                type: 'string',
                enum: ['popular', 'new', 'updated'],
                description: 'Directory view used on its own: "popular" (most installed), "new" (newest), or "updated" (recently updated). Cannot be combined with query or tag. "top-rated" is not a WordPress.org browse value.'
              },
              page: {
                type: 'number',
                description: '1-based page of results (default: 1, clamped to 1–999)',
                default: 1,
                minimum: 1,
                maximum: 999
              },
              limit: {
                type: 'number',
                description: 'Results per page (default: 10). Values below 1 or above 100 are clamped; the directory caps per_page at 100.',
                default: 10,
                minimum: 1,
                maximum: 100
              }
            }
          }
        },
        {
          name: 'get_plugin_info',
          description: 'Get one WordPress.org plugin\'s directory details, including the same quality signals as search_plugins: active_installs (rounded lower bound), rating (0–100 percent, not stars), num_ratings, ratings (star counts 1–5), last_updated, added, tags, support_threads, support_threads_resolved, requires_plugins, and requires / tested / requires_php. Use it to choose among search results. A non-empty requires_plugins list means those plugins must already be installed. Names and authors are plain text.',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug (e.g., "jwt-authentication-for-wp-rest-api")'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'download_plugin',
          description: 'Download a plugin from WordPress.org',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug to download'
              },
              version: {
                type: 'string',
                description: 'Plugin version (default: "latest")',
                default: 'latest'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'extract_plugin',
          description: 'Extract a downloaded plugin ZIP file',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug to extract'
              },
              zip_path: {
                type: 'string',
                description: 'Path to the plugin ZIP file (optional if already downloaded)'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'list_plugin_files',
          description: 'List files in an extracted plugin',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              extension: {
                type: 'string',
                description: 'Filter by file extension (e.g., ".php", ".js")'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'read_plugin_file',
          description: 'Read the contents of a specific file from an extracted plugin',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              file_path: {
                type: 'string',
                description: 'Relative path to the file within the plugin'
              }
            },
            required: ['slug', 'file_path']
          }
        },
        {
          name: 'search_plugin_code',
          description: 'Search the code of a WordPress.org plugin for text or a regular expression. Downloads and extracts the plugin first if needed. Returns file, line number and line for each match.',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              pattern: {
                type: 'string',
                description: 'Text to search for (or a regular expression when regex is true), e.g. "wp_ajax_" or "\\$wpdb->query\\("'
              },
              version: {
                type: 'string',
                description: 'Search a specific released version instead of the already extracted (or latest) copy'
              },
              regex: {
                type: 'boolean',
                description: 'Treat pattern as an RE2 regular expression (default: false)',
                default: false
              },
              case_sensitive: {
                type: 'boolean',
                description: 'Match case exactly (default: false)',
                default: false
              },
              extension: {
                type: 'string',
                description: 'Only search files with this extension (e.g., ".php", ".js")'
              },
              max_results: {
                type: 'number',
                description: 'Maximum number of matching lines to return (default: 100, max: 1000)',
                default: 100
              }
            },
            required: ['slug', 'pattern']
          }
        },
        {
          name: 'compare_plugins',
          description: 'Compare a local plugin with a WordPress.org plugin',
          inputSchema: {
            type: 'object',
            properties: {
              local_path: {
                type: 'string',
                description: 'Path to local plugin directory'
              },
              wp_org_slug: {
                type: 'string',
                description: 'WordPress.org plugin slug to compare against'
              },
              format: {
                type: 'string',
                enum: ['summary', 'detailed'],
                description: 'Output format (default: "summary")',
                default: 'summary'
              }
            },
            required: ['local_path', 'wp_org_slug']
          }
        },
        {
          name: 'get_file_diff',
          description: 'Get detailed diff for a specific file between local and WordPress.org plugin',
          inputSchema: {
            type: 'object',
            properties: {
              local_path: {
                type: 'string',
                description: 'Path to local plugin directory'
              },
              wp_org_slug: {
                type: 'string',
                description: 'WordPress.org plugin slug'
              },
              file_path: {
                type: 'string',
                description: 'Relative path to the file to diff'
              }
            },
            required: ['local_path', 'wp_org_slug', 'file_path']
          }
        },
        {
          name: 'list_plugin_versions',
          description: 'List the released versions of a WordPress.org plugin, newest first',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'get_plugin_readme',
          description: 'Get the readme of a WordPress.org plugin (description, installation, FAQ, changelog, ...) as plain text',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              section: {
                type: 'string',
                description: 'Only return this section (e.g., "changelog", "faq"). Returns all sections if omitted.'
              }
            },
            required: ['slug']
          }
        },
        {
          name: 'compare_plugin_versions',
          description: 'Compare two released versions of a WordPress.org plugin',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              from_version: {
                type: 'string',
                description: 'Older version (e.g., "1.6")'
              },
              to_version: {
                type: 'string',
                description: 'Newer version (default: "latest")',
                default: 'latest'
              },
              format: {
                type: 'string',
                enum: ['summary', 'detailed'],
                description: 'Output format: "summary" lists changed files, "detailed" includes diffs as JSON (default: "summary")',
                default: 'summary'
              }
            },
            required: ['slug', 'from_version']
          }
        },
        {
          name: 'security_review',
          description: 'Heuristic security review of a WordPress.org plugin\'s PHP code. With from_version, only looks at lines changed between two releases and highlights removed nonce/capability checks, newly added risky calls (eval, unserialize, unprepared SQL, open endpoints, …) and likely hardening. Without from_version, scans the whole plugin. Findings are lines to check by hand, not confirmed vulnerabilities.',
          inputSchema: {
            type: 'object',
            properties: {
              slug: {
                type: 'string',
                description: 'Plugin slug'
              },
              from_version: {
                type: 'string',
                description: 'Older version to compare from (e.g., "1.6"). Omit to scan the whole plugin.'
              },
              to_version: {
                type: 'string',
                description: 'Version to review (default: "latest")',
                default: 'latest'
              },
              format: {
                type: 'string',
                enum: ['summary', 'detailed'],
                description: 'Output format: "summary" is a readable report, "detailed" returns every finding as JSON (default: "summary")',
                default: 'summary'
              }
            },
            required: ['slug']
          }
        }
      ] as Array<{ name: ToolName; description: string; inputSchema: Record<string, unknown> }>).map((tool) => ({
        ...tool,
        inputSchema: {
          type: 'object',
          ...toolInputJsonSchema(TOOL_SCHEMAS[tool.name]),
        },
      }))
    }));

    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        const { name, arguments: args } = request.params;
        if (!(name in TOOL_SCHEMAS)) {
          throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
        }

        return await withTimeout(async () => {
          switch (name as ToolName) {
            case 'search_plugins':
              return await this.handleSearchPlugins(args);
            case 'get_plugin_info':
              return await this.handleGetPluginInfo(args);
            case 'download_plugin':
              return await this.handleDownloadPlugin(args);
            case 'extract_plugin':
              return await this.handleExtractPlugin(args);
            case 'list_plugin_files':
              return await this.handleListPluginFiles(args);
            case 'read_plugin_file':
              return await this.handleReadPluginFile(args);
            case 'search_plugin_code':
              return await this.handleSearchPluginCode(args);
            case 'compare_plugins':
              return await this.handleComparePlugins(args);
            case 'get_file_diff':
              return await this.handleGetFileDiff(args);
            case 'list_plugin_versions':
              return await this.handleListPluginVersions(args);
            case 'get_plugin_readme':
              return await this.handleGetPluginReadme(args);
            case 'compare_plugin_versions':
              return await this.handleComparePluginVersions(args);
            case 'security_review':
              return await this.handleSecurityReview(args);
            default:
              throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
          }
        }, getToolTimeoutMs(), name);
      } catch (error) {
        if (error instanceof McpError) {
          throw error;
        }
        if (error instanceof PluginQueryError) {
          throw new McpError(
            error.kind === 'validation' ? ErrorCode.InvalidParams : ErrorCode.InternalError,
            error.message
          );
        }
        if (error instanceof PathAccessError) {
          throw new McpError(ErrorCode.InvalidParams, error.message);
        }
        const message = error instanceof Error ? error.message : String(error);
        if (/Invalid tool arguments|Invalid plugin|browse|must be|cannot be combined|Provide a query/.test(message)) {
          throw new McpError(ErrorCode.InvalidParams, message);
        }
        throw new McpError(ErrorCode.InternalError, `Tool execution failed: ${message}`);
      }
    });
  }

  /**
   * Handle search_plugins tool requests.
   * @param args - query and/or tag, or browse alone, plus optional page and limit
   * @returns MCP response with a JSON array of matching plugins
   * @throws PluginQueryError when the arguments are invalid or the directory request fails
   */
  private textResult(text: string, untrustedSource?: string) {
    return {
      content: [
        {
          type: 'text' as const,
          text: untrustedSource ? wrapUntrustedContent(untrustedSource, text) : text
        }
      ]
    };
  }

  private async handleSearchPlugins(args: unknown) {
    const input = parseToolArgs('search_plugins', args);
    const plugins = await this.api.searchPlugins({
      query: input.query,
      tag: input.tag,
      browse: input.browse,
      page: input.page,
      limit: input.limit
    });

    return this.textResult(JSON.stringify(plugins, null, 2), 'wordpress.org');
  }

  /**
   * Handle get_plugin_info tool requests.
   * @param args - Tool arguments containing plugin slug
   * @returns MCP response with detailed plugin information
   * @throws McpError if plugin is not found
   */
  private async handleGetPluginInfo(args: unknown) {
    const { slug } = parseToolArgs('get_plugin_info', args);
    const info = await this.api.getPluginInfo(slug);

    if (!info) {
      throw new McpError(ErrorCode.InvalidRequest, `Plugin not found: ${slug}`);
    }

    return this.textResult(JSON.stringify(info, null, 2), 'wordpress.org');
  }

  /**
   * Handle download_plugin tool requests.
   * @param args - Tool arguments containing plugin slug and optional version
   * @returns MCP response with the path where plugin was downloaded
   * @throws McpError if download fails
   */
  private async handleDownloadPlugin(args: unknown) {
    const { slug, version = 'latest' } = parseToolArgs('download_plugin', args);
    const filePath = await this.api.downloadPlugin(slug, version);

    if (!filePath) {
      throw new McpError(ErrorCode.InvalidRequest, `Failed to download plugin: ${slug}`);
    }

    return {
      content: [
        {
          type: 'text' as const,
          text: `Plugin downloaded to: ${filePath}`
        }
      ]
    };
  }

  /**
   * Handle extract_plugin tool requests.
   * @param args - Tool arguments containing plugin slug and optional zip_path
   * @returns MCP response with extraction path and file count
   * @throws McpError if extraction fails or ZIP file not found
   */
  private async handleExtractPlugin(args: unknown) {
    const { slug, zip_path } = parseToolArgs('extract_plugin', args);
    let zipPath = zip_path;

    if (zipPath) {
      zipPath = await resolvePathWithinRoot(this.api.cacheDir, zipPath);
    } else {
      // Try to find the downloaded ZIP
      zipPath = await this.api.downloadPlugin(slug) ?? undefined;
      if (!zipPath) {
        throw new McpError(ErrorCode.InvalidRequest, `Plugin ZIP not found: ${slug}`);
      }
    }

    const extracted = await this.extractor.extractPlugin(zipPath, slug);
    if (!extracted) {
      throw new McpError(ErrorCode.InternalError, `Failed to extract plugin: ${slug}`);
    }

    return {
      content: [
        {
          type: 'text' as const,
          text: `Plugin extracted to: ${extracted.extractPath}\nFiles: ${extracted.files.length}`
        }
      ]
    };
  }

  /**
   * Handle list_plugin_files tool requests.
   * @param args - Tool arguments containing plugin slug and optional file extension filter
   * @returns MCP response with newline-separated list of plugin files
   */
  private async handleListPluginFiles(args: unknown) {
    const { slug, extension } = parseToolArgs('list_plugin_files', args);
    assertValidSlug(slug);
    const extractPath = resolveWithin(this.extractor.extractDir, slug);
    if (!extractPath) throw new McpError(ErrorCode.InvalidParams, 'Invalid plugin path');
    const extracted = { slug, extractPath, files: [] };

    const files = await this.extractor.getPluginFiles(extracted, extension);

    return this.textResult(files.join('\n'), 'plugin-files');
  }

  /**
   * Handle read_plugin_file tool requests.
   * @param args - Tool arguments containing plugin slug and file path
   * @returns MCP response with file contents
   * @throws McpError if file is not found
   */
  private async handleReadPluginFile(args: unknown) {
    const { slug, file_path } = parseToolArgs('read_plugin_file', args);
    assertValidSlug(slug);
    const extractPath = resolveWithin(this.extractor.extractDir, slug);
    if (!extractPath) throw new McpError(ErrorCode.InvalidParams, 'Invalid plugin path');
    const extracted = { slug, extractPath, files: [] };

    const content = await this.extractor.readPluginFile(extracted, file_path);
    if (!content) {
      throw new McpError(ErrorCode.InvalidRequest, `File not found: ${file_path}`);
    }

    return this.textResult(content, 'plugin-file');
  }

  /**
   * Handle search_plugin_code tool requests.
   * Searches an extracted plugin, extracting it first when it is not on disk yet.
   * @param args - Tool arguments containing slug, pattern and optional version, regex,
   *               case_sensitive, extension and max_results
   * @returns MCP response with "file:line: text" matches and a summary line
   * @throws McpError if the plugin cannot be fetched or the pattern is invalid
   */
  private async handleSearchPluginCode(args: unknown) {
    const { slug, pattern, version, regex = false, case_sensitive = false, extension, max_results } = parseToolArgs('search_plugin_code', args);
    assertValidSlug(slug);
    const maxResults = max_results ?? 100;

    let root: string;
    if (version) {
      root = await this.extractVersion(slug, version);
    } else {
      const extractPath = resolveWithin(this.extractor.extractDir, slug);
      if (!extractPath) throw new McpError(ErrorCode.InvalidParams, 'Invalid plugin path');
      const alreadyExtracted = await fs.stat(extractPath).then((s) => s.isDirectory(), () => false);
      root = alreadyExtracted
        ? await this.extractor.getPluginRoot({ slug, extractPath, files: [] })
        : await this.extractLatest(slug);
    }

    let result;
    try {
      result = await this.extractor.searchPluginCode(root, {
        pattern,
        regex,
        caseSensitive: case_sensitive,
        extension,
        maxResults
      });
    } catch (error) {
      throw new McpError(ErrorCode.InvalidParams, (error as Error).message);
    }

    const lines = result.matches.map((m) => `${m.file}:${m.line}: ${m.text}`);
    const files = new Set(result.matches.map((m) => m.file)).size;
    let summary = result.matches.length === 0
      ? `No matches for "${pattern}" in ${result.filesSearched} files of ${slug}${version ? ` ${version}` : ''}.`
      : `${result.matches.length} matches in ${files} files (${result.filesSearched} files searched) in ${slug}${version ? ` ${version}` : ''}.`;
    if (result.truncated) {
      summary += ` Stopped at ${maxResults} matches; narrow the pattern or raise max_results to see more.`;
    }

    return this.textResult([summary, ...lines].join('\n'), 'plugin-code');
  }

  /**
   * Download and extract the latest version of a plugin into "<slug>".
   * @param slug - Plugin slug
   * @returns Path to the plugin's root directory
   * @throws McpError if the plugin cannot be downloaded or extracted
   */
  private async extractLatest(slug: string): Promise<string> {
    const zipPath = await this.api.downloadPlugin(slug);
    if (!zipPath) {
      throw new McpError(ErrorCode.InvalidRequest, `Failed to download plugin: ${slug}`);
    }

    const extracted = await this.extractor.extractPlugin(zipPath, slug);
    if (!extracted) {
      throw new McpError(ErrorCode.InternalError, `Failed to extract plugin: ${slug}`);
    }

    return this.extractor.getPluginRoot(extracted);
  }

  /**
   * Handle compare_plugins tool requests.
   * Compares a local plugin directory with a WordPress.org plugin version.
   * @param args - Tool arguments containing local_path, wp_org_slug, and optional format
   * @returns MCP response with comparison results (summary or detailed JSON)
   * @throws McpError if download or extraction fails
   */
  private async handleComparePlugins(args: unknown) {
    const { local_path, wp_org_slug, format = 'summary' } = parseToolArgs('compare_plugins', args);
    const localPath = await resolvePathWithinRoot(getAllowedRoot(), local_path);

    // Ensure WordPress.org plugin is downloaded and extracted
    const zipPath = await this.api.downloadPlugin(wp_org_slug);
    if (!zipPath) {
      throw new McpError(ErrorCode.InvalidRequest, `Failed to download plugin: ${wp_org_slug}`);
    }

    const extracted = await this.extractor.extractPlugin(zipPath, wp_org_slug);
    if (!extracted) {
      throw new McpError(ErrorCode.InternalError, `Failed to extract plugin: ${wp_org_slug}`);
    }

    const remoteRoot = await this.extractor.getPluginRoot(extracted);
    const comparison = await this.comparator.comparePlugins(localPath, remoteRoot);

    if (format === 'summary') {
      return this.textResult(this.comparator.formatComparisonSummary(comparison), 'plugin-compare');
    }
    return this.textResult(JSON.stringify(comparison, null, 2), 'plugin-compare');
  }

  /**
   * Handle get_file_diff tool requests.
   * Gets a detailed diff for a specific file between local and WordPress.org versions.
   * @param args - Tool arguments containing local_path, wp_org_slug, and file_path
   * @returns MCP response with file diff or status message
   * @throws McpError if download, extraction, or file comparison fails
   */
  private async handleGetFileDiff(args: unknown) {
    const { local_path, wp_org_slug, file_path } = parseToolArgs('get_file_diff', args);
    const localPath = await resolvePathWithinRoot(getAllowedRoot(), local_path);

    // Ensure WordPress.org plugin is downloaded and extracted
    const zipPath = await this.api.downloadPlugin(wp_org_slug);
    if (!zipPath) {
      throw new McpError(ErrorCode.InvalidRequest, `Failed to download plugin: ${wp_org_slug}`);
    }

    const extracted = await this.extractor.extractPlugin(zipPath, wp_org_slug);
    if (!extracted) {
      throw new McpError(ErrorCode.InternalError, `Failed to extract plugin: ${wp_org_slug}`);
    }

    const remoteRoot = await this.extractor.getPluginRoot(extracted);
    const fileComparison = await this.comparator.compareFile(localPath, remoteRoot, file_path);

    if (!fileComparison) {
      throw new McpError(ErrorCode.InvalidRequest, `File not found in either plugin: ${file_path}`);
    }

    return this.textResult(
      fileComparison.diff || `File ${file_path} is ${fileComparison.status}`,
      'plugin-diff'
    );
  }
  /**
   * Handle list_plugin_versions tool requests.
   * @param args - Tool arguments containing plugin slug
   * @returns MCP response with the latest version and all released versions
   * @throws McpError if plugin is not found
   */
  private async handleListPluginVersions(args: unknown) {
    const { slug } = parseToolArgs('list_plugin_versions', args);
    const versions = await this.api.getPluginVersions(slug);

    if (!versions) {
      throw new McpError(ErrorCode.InvalidRequest, `Plugin not found: ${slug}`);
    }

    return this.textResult(JSON.stringify(versions, null, 2), 'wordpress.org');
  }

  /**
   * Handle get_plugin_readme tool requests.
   * @param args - Tool arguments containing plugin slug and optional section name
   * @returns MCP response with the requested readme section(s) as plain text
   * @throws McpError if plugin or section is not found
   */
  private async handleGetPluginReadme(args: unknown) {
    const { slug, section } = parseToolArgs('get_plugin_readme', args);
    const sections = await this.api.getPluginReadme(slug);

    if (!sections) {
      throw new McpError(ErrorCode.InvalidRequest, `Plugin not found: ${slug}`);
    }

    let text: string;
    if (section) {
      if (!(section in sections)) {
        throw new McpError(
          ErrorCode.InvalidRequest,
          `Section not found: ${section}. Available sections: ${Object.keys(sections).join(', ')}`
        );
      }
      text = sections[section];
    } else {
      text = Object.entries(sections)
        .map(([name, content]) => `## ${name}\n\n${content}`)
        .join('\n\n');
    }

    return this.textResult(text, 'plugin-readme');
  }

  /**
   * Handle compare_plugin_versions tool requests.
   * Downloads and extracts two released versions side by side and compares them.
   * @param args - Tool arguments containing slug, from_version, optional to_version and format
   * @returns MCP response with comparison results (summary or detailed JSON)
   * @throws McpError if a version cannot be downloaded or extracted
   */
  private async handleComparePluginVersions(args: unknown) {
    const parsed = parseToolArgs('compare_plugin_versions', args);
    const { slug, from_version, format = 'summary' } = parsed;
    let { to_version = 'latest' } = parsed;

    if (to_version === 'latest') {
      const info = await this.api.getPluginInfo(slug);
      if (!info) {
        throw new McpError(ErrorCode.InvalidRequest, `Plugin not found: ${slug}`);
      }
      to_version = info.version;
    }

    if (from_version === to_version) {
      throw new McpError(ErrorCode.InvalidRequest, `from_version and to_version are both ${to_version}`);
    }

    const [fromRoot, toRoot] = await Promise.all([
      this.extractVersion(slug, from_version),
      this.extractVersion(slug, to_version)
    ]);

    const comparison = await this.comparator.comparePlugins(toRoot, fromRoot, {
      local: to_version,
      remote: from_version
    });

    return this.textResult(
      format === 'summary'
        ? this.comparator.formatVersionSummary(comparison, from_version, to_version)
        : JSON.stringify(comparison, null, 2),
      'plugin-compare'
    );
  }

  /**
   * Handle security_review tool requests.
   * Reviews the lines changed between two releases, or the whole plugin when no
   * from_version is given.
   * @param args - Tool arguments containing slug, optional from_version, to_version and format
   * @returns MCP response with a text report or JSON findings
   * @throws McpError if a version cannot be downloaded or extracted
   */
  private async handleSecurityReview(args: unknown) {
    const parsed = parseToolArgs('security_review', args);
    const { slug, from_version, format = 'summary' } = parsed;
    assertValidSlug(slug);
    let { to_version = 'latest' } = parsed;

    if (to_version === 'latest') {
      const info = await this.api.getPluginInfo(slug);
      if (!info) {
        throw new McpError(ErrorCode.InvalidRequest, `Plugin not found: ${slug}`);
      }
      to_version = info.version;
    }

    if (from_version !== undefined && from_version === to_version) {
      throw new McpError(ErrorCode.InvalidRequest, `from_version and to_version are both ${to_version}`);
    }

    let report;
    let title;
    if (from_version) {
      const [fromRoot, toRoot] = await Promise.all([
        this.extractVersion(slug, from_version),
        this.extractVersion(slug, to_version)
      ]);
      report = await reviewChanges(fromRoot, toRoot);
      title = `Security review of ${slug} ${from_version} → ${to_version}`;
    } else {
      report = await scanPlugin(await this.extractVersion(slug, to_version));
      title = `Security review of ${slug} ${to_version}`;
    }

    return this.textResult(
      format === 'detailed'
        ? JSON.stringify({ slug, from_version, to_version, ...report }, null, 2)
        : formatSecurityReport(report, title),
      'plugin-security-review'
    );
  }

  /**
   * Download and extract a specific plugin version into its own directory.
   * @param slug - Plugin slug
   * @param version - Exact version to extract
   * @returns Path to the plugin's root directory
   * @throws McpError if the version cannot be downloaded or extracted
   */
  private async extractVersion(slug: string, version: string): Promise<string> {
    const zipPath = await this.api.downloadPlugin(slug, version);
    if (!zipPath) {
      throw new McpError(ErrorCode.InvalidRequest, `Failed to download ${slug} version ${version}`);
    }

    const extracted = await this.extractor.extractPlugin(zipPath, slug, version);
    if (!extracted) {
      throw new McpError(ErrorCode.InternalError, `Failed to extract ${slug} version ${version}`);
    }

    return this.extractor.getPluginRoot(extracted);
  }


  /**
   * Start the MCP server and listen for incoming requests on stdio.
   * This method establishes the stdio transport connection and begins processing MCP requests.
   * @throws Error if server fails to start
   */
  async run() {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    logger.info('WordPress.org MCP server running on stdio');
  }
}
