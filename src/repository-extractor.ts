import * as fs from 'fs/promises';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { PluginExtractor, ExtractedPlugin } from './plugin-extractor.js';
import { SystemPaths } from './system-paths.js';

const execFileAsync = promisify(execFile);

/**
 * Owner and repository names allowed by GitHub, GitLab and Bitbucket.
 * Anything else is rejected, so a URL found in plugin files can never carry
 * shell syntax, extra arguments or path segments into a download.
 */
const REPO_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

const HOSTS = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org'
} as const;

/** git must never stop to ask for credentials (private or missing repositories). */
const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0' };

/**
 * Information about a plugin's source code repository
 */
export interface RepositoryInfo {
  /** Hosting service of the repository */
  type: 'github' | 'gitlab' | 'bitbucket';
  /** Full URL to the repository */
  url: string;
  /** Organization or username */
  owner?: string;
  /** Repository name */
  repo?: string;
  /** Branch that was downloaded (set after a download) */
  branch?: string;
}

/**
 * Result of downloading a repository
 */
export interface RepositoryDownload {
  /** Path where the repository was cloned */
  path: string;
  /** Repository information */
  info: RepositoryInfo;
  /** List of files in the repository */
  files: string[];
}

/**
 * Utility class for extracting repository URLs from WordPress plugins
 * and downloading the original source code.
 */
export class RepositoryExtractor {
  private repoDir: string;
  private extractor: PluginExtractor;

  constructor(repoDir?: string, extractor?: PluginExtractor) {
    this.repoDir = repoDir || path.join(SystemPaths.getTempDir(), 'repositories');
    this.extractor = extractor || new PluginExtractor();
  }

  /**
   * Ensure the repository directory exists
   */
  private async ensureRepoDir(): Promise<void> {
    await fs.mkdir(this.repoDir, { recursive: true });
  }

  /**
   * Extract repository URL from plugin files
   * Searches through common locations where repository URLs are stored
   */
  async findRepositoryUrl(extractedPlugin: ExtractedPlugin): Promise<RepositoryInfo | null> {
    // Enhanced patterns to find repository URLs
    const patterns = [
      // GitHub patterns - more comprehensive
      /github\.com[\/:]([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      /https?:\/\/github\.com\/([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      /git@github\.com:([^\/]+)\/([^\.]+)\.git/gi,
      // GitLab patterns
      /gitlab\.com[\/:]([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      /https?:\/\/gitlab\.com\/([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      // Bitbucket patterns
      /bitbucket\.org[\/:]([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      /https?:\/\/bitbucket\.org\/([^\/\s\"\']+)\/([^\/\s\.\"\'\)]+)/gi,
      // Generic git URL patterns
      /git@([^:]+):([^\/]+)\/([^\.]+)/gi,
      // WordPress plugin URI patterns
      /Plugin\s+URI:\s*(https?:\/\/github\.com\/[^\s]+)/gi,
      /Author\s+URI:\s*(https?:\/\/github\.com\/[^\s]+)/gi,
      // Link patterns in text/markdown
      /\[.*?\]\((https?:\/\/github\.com\/[^)]+)\)/gi,
      /\[.*?\]\((https?:\/\/gitlab\.com\/[^)]+)\)/gi,
      /\[.*?\]\((https?:\/\/bitbucket\.org\/[^)]+)\)/gi
    ];

    // Expanded list of files to search for repository URLs
    // Include both root and nested paths for better compatibility
    const searchFiles = [
      // Documentation files (try nested first, then root)
      `${extractedPlugin.slug}/readme.txt`,
      'readme.txt',
      `${extractedPlugin.slug}/README.txt`,
      'README.txt',
      `${extractedPlugin.slug}/readme.md`,
      'readme.md',
      `${extractedPlugin.slug}/README.md`,
      'README.md',
      'README',
      `${extractedPlugin.slug}/CHANGELOG.md`,
      'CHANGELOG.md',
      `${extractedPlugin.slug}/CONTRIBUTING.md`,
      'CONTRIBUTING.md',
      // Configuration files
      `${extractedPlugin.slug}/composer.json`,
      'composer.json',
      `${extractedPlugin.slug}/package.json`,
      'package.json',
      '.git/config',
      'bower.json',
      // WordPress specific files
      `${extractedPlugin.slug}/style.css`,
      'style.css',
      // Build configuration
      'Gruntfile.js',
      'gulpfile.js',
      'webpack.config.js',
      // CI/CD files
      '.travis.yml',
      '.gitlab-ci.yml',
      '.github/workflows/main.yml'
    ];

    // Search main PHP files - expanded search
    const phpFiles = await this.extractor.getPluginFiles(extractedPlugin, '.php');

    // Look for main plugin file (prioritized list)
    const slugPrefix = `${extractedPlugin.slug}/`;
    const mainPhpFile = phpFiles.find(file => {
      const f = file.startsWith(slugPrefix) ? file.slice(slugPrefix.length) : file;
      return f === `${extractedPlugin.slug}.php` ||
      f === 'plugin.php' ||
      f === 'index.php' ||
      f === 'main.php' ||
      f === `class-${extractedPlugin.slug}.php` ||
        f === `${extractedPlugin.slug}-plugin.php`;
    });

    if (mainPhpFile) {
      searchFiles.unshift(mainPhpFile); // Add at beginning for priority
    }

    // Also check the first few PHP files if no main file found
    if (!mainPhpFile && phpFiles.length > 0) {
      searchFiles.push(...phpFiles.slice(0, 3));
    }

    // Track all found URLs and score them
    const foundUrls: Map<string, number> = new Map();

    for (const file of searchFiles) {
      const content = await this.extractor.readPluginFile(extractedPlugin, file);
      if (!content) continue;

      // Higher priority for certain files
      const filePriority = file === mainPhpFile ? 10 :
                          file === 'composer.json' ? 8 :
                          file === 'package.json' ? 7 :
                          file.includes('readme') ? 5 : 1;

      // Check for repository URLs in the content
      for (const pattern of patterns) {
        pattern.lastIndex = 0; // Reset regex
        let match;
        while ((match = pattern.exec(content)) !== null) {
          const url = match[0];
          const currentScore = foundUrls.get(url) || 0;
          foundUrls.set(url, currentScore + filePriority);
        }
      }

      // Special handling for JSON files
      if (file.endsWith('.json')) {
        try {
          const json = JSON.parse(content);

          // Check various possible locations for repo URL
          const repoUrls = [
            json.repository?.url,
            json.repository?.git,
            json.repository,
            json.homepage,
            json.bugs?.url,
            json.bugs?.homepage,
            json.support?.source,
            json.support?.issues
          ];

          for (const repoUrl of repoUrls) {
            if (repoUrl && typeof repoUrl === 'string') {
              // Clean up URL
              const cleanUrl = repoUrl.replace(/^git\+/, '').replace(/\.git$/, '');
              const currentScore = foundUrls.get(cleanUrl) || 0;
              foundUrls.set(cleanUrl, currentScore + filePriority * 2); // Double score for JSON
            }
          }
        } catch {
          // Invalid JSON, skip
        }
      }

      // Special handling for WordPress plugin headers
      if (file.endsWith('.php') || file === 'style.css') {
        // Look for WordPress plugin/theme headers
        const headerPatterns = [
          /^\s*\*?\s*Plugin\s+URI:\s*(.+)$/gmi,
          /^\s*\*?\s*Author\s+URI:\s*(.+)$/gmi,
          /^\s*\*?\s*GitHub\s+Plugin\s+URI:\s*(.+)$/gmi,
          /^\s*\*?\s*GitHub\s+Theme\s+URI:\s*(.+)$/gmi,
          /^\s*\*?\s*Bitbucket\s+Plugin\s+URI:\s*(.+)$/gmi,
          /^\s*\*?\s*GitLab\s+Plugin\s+URI:\s*(.+)$/gmi
        ];

        for (const headerPattern of headerPatterns) {
          headerPattern.lastIndex = 0;
          let headerMatch;
          while ((headerMatch = headerPattern.exec(content)) !== null) {
            const url = headerMatch[1].trim();
            if (url.includes('github.com') || url.includes('gitlab.com') || url.includes('bitbucket.org')) {
              const currentScore = foundUrls.get(url) || 0;
              foundUrls.set(url, currentScore + filePriority * 3); // Triple score for headers
            }
          }
        }
      }

      // Special handling for readme.txt files
      if (file.toLowerCase().includes('readme')) {
        // Look for GitHub links in various sections
        const readmePatterns = [
          /Support and Requests:\s*.*?(https:\/\/github\.com\/[^\s\)]+)/gi,
          /GitHub Issues\]\((https:\/\/github\.com\/[^\)]+)/gi,
          /Donate link:\s*(https:\/\/github\.com\/[^\s]+)/gi,
          /Development:\s*(https:\/\/github\.com\/[^\s]+)/gi,
          /Source code:\s*(https:\/\/github\.com\/[^\s]+)/gi,
          /Repository:\s*(https:\/\/github\.com\/[^\s]+)/gi,
          /github\.com\/([^\/\s]+)\/([^\/\s\)\.]+)/gi
        ];

        for (const pattern of readmePatterns) {
          pattern.lastIndex = 0;
          let match;
          while ((match = pattern.exec(content)) !== null) {
            // Extract the full GitHub URL
            let url = match[1] || match[0];
            if (url.includes('github.com')) {
              // Clean up the URL
              url = url.replace(/\/issues.*$/, '').replace(/\/sponsors.*$/, '');
              const currentScore = foundUrls.get(url) || 0;
              foundUrls.set(url, currentScore + filePriority * 2);
            }
          }
        }
      }
    }

    // Pick the highest-scoring URL that is a valid repository URL
    const ranked = [...foundUrls.entries()].sort((x, y) => y[1] - x[1]);
    for (const [url, score] of ranked) {
      const info = this.parseRepositoryUrl(url);
      if (info) {
        console.error(`Found repository URL for ${extractedPlugin.slug}: ${info.url} (score: ${score})`);
        return info;
      }
    }

    console.error(`No repository URL found for plugin: ${extractedPlugin.slug}`);
    return null;
  }

  /**
   * Parse a GitHub, GitLab or Bitbucket URL into its owner and repository.
   * Only accepts owner and repository names made of letters, digits, ".", "_" and "-",
   * so the result is safe to pass to git or to build an archive URL.
   * @returns Repository info, or null for other hosts and malformed URLs
   */
  parseRepositoryUrl(url: string): RepositoryInfo | null {
    for (const [type, host] of Object.entries(HOSTS) as Array<[RepositoryInfo['type'], string]>) {
      const match = url.trim().match(new RegExp(`${host.replace('.', '\\.')}[/:]([^/\\s"'()<>]+)/([^/\\s"'()<>#?]+)`, 'i'));
      if (!match) {
        continue;
      }
      const owner = match[1];
      const repo = match[2].replace(/\.git$/i, '');
      if (!REPO_NAME_PATTERN.test(owner) || !REPO_NAME_PATTERN.test(repo) || repo === '.' || repo === '..') {
        return null;
      }
      return { type, url: `https://${host}/${owner}/${repo}`, owner, repo };
    }
    return null;
  }

  /**
   * Clone the repository's default branch with git (shallow).
   * git is run without a shell and the URL is rebuilt from validated parts.
   * @throws Error if git is missing or the clone fails
   */
  async downloadRepository(repoInfo: RepositoryInfo, slug: string): Promise<RepositoryDownload> {
    const safe = this.requireSafe(repoInfo);
    await this.ensureRepoDir();

    const repoPath = path.join(this.repoDir, `${slug}-repo`);
    await fs.rm(repoPath, { recursive: true, force: true });

    try {
      await execFileAsync('git', ['clone', '--depth', '1', '--', `${safe.url}.git`, repoPath], {
        timeout: 60000,
        env: GIT_ENV
      });
      const { stdout } = await execFileAsync('git', ['-C', repoPath, 'rev-parse', '--abbrev-ref', 'HEAD'], {
        env: GIT_ENV
      });
      safe.branch = stdout.trim() || undefined;
    } catch (error: any) {
      await fs.rm(repoPath, { recursive: true, force: true });
      throw new Error(`Failed to download repository: ${error.message}`);
    }

    return {
      path: repoPath,
      info: safe,
      files: await this.getRepositoryFiles(repoPath)
    };
  }

  /**
   * Re-validate repository info before using it, in case it did not come from parseRepositoryUrl.
   * @throws Error if the info does not describe a valid GitHub, GitLab or Bitbucket repository
   */
  private requireSafe(repoInfo: RepositoryInfo): RepositoryInfo {
    const parsed = repoInfo.owner && repoInfo.repo
      ? this.parseRepositoryUrl(`https://${HOSTS[repoInfo.type]}/${repoInfo.owner}/${repoInfo.repo}`)
      : null;
    if (!parsed || parsed.type !== repoInfo.type) {
      throw new Error(`Unsupported repository: ${repoInfo.url}`);
    }
    return parsed;
  }

  /**
   * Download the repository's default branch as a ZIP archive (no git needed).
   * @throws Error if the archive cannot be downloaded or extracted
   */
  async downloadRepositoryViaHttp(repoInfo: RepositoryInfo, slug: string): Promise<RepositoryDownload> {
    const safe = this.requireSafe(repoInfo);
    await this.ensureRepoDir();

    const repoPath = path.join(this.repoDir, `${slug}-repo`);
    await fs.rm(repoPath, { recursive: true, force: true });

    const downloadUrl = {
      github: `https://api.github.com/repos/${safe.owner}/${safe.repo}/zipball`,
      gitlab: `https://gitlab.com/${safe.owner}/${safe.repo}/-/archive/HEAD/${safe.repo}-HEAD.zip`,
      bitbucket: `https://bitbucket.org/${safe.owner}/${safe.repo}/get/HEAD.zip`
    }[safe.type];

    const response = await fetch(downloadUrl, {
      headers: { 'User-Agent': 'WordPress-MCP-Server/1.0' }
    });
    if (!response.ok) {
      throw new Error(`Failed to download repository: ${response.status} ${response.statusText}`);
    }

    const tempZip = path.join(this.repoDir, `${slug}-temp.zip`);
    await fs.writeFile(tempZip, Buffer.from(await response.arrayBuffer()));

    const tempSlug = `${slug}-repo-temp`;
    try {
      const extracted = await this.extractor.extractPlugin(tempZip, tempSlug);
      if (!extracted) {
        throw new Error('Failed to extract repository archive');
      }

      // Archives wrap everything in a single top-level folder: use its contents
      const entries = await fs.readdir(extracted.extractPath, { withFileTypes: true });
      const source = entries.length === 1 && entries[0].isDirectory()
        ? path.join(extracted.extractPath, entries[0].name)
        : extracted.extractPath;
      await fs.cp(source, repoPath, { recursive: true });
      await fs.rm(extracted.extractPath, { recursive: true, force: true });
    } finally {
      await fs.unlink(tempZip).catch(() => {});
    }

    return {
      path: repoPath,
      info: safe,
      files: await this.getRepositoryFiles(repoPath)
    };
  }

  /**
   * Get all files in a repository
   */
  private async getRepositoryFiles(repoPath: string): Promise<string[]> {
    const files: string[] = [];

    async function walkDir(dir: string, basePath: string): Promise<void> {
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
          const fullPath = path.join(dir, entry.name);
          const relativePath = path.relative(basePath, fullPath);

          // Skip .git and .svn directories
          if (entry.isDirectory()) {
            if (entry.name !== '.git' && entry.name !== '.svn' && entry.name !== 'node_modules') {
              await walkDir(fullPath, basePath);
            }
          } else {
            files.push(relativePath);
          }
        }
      } catch (error) {
        // Directory might not be accessible
      }
    }

    await walkDir(repoPath, repoPath);
    return files.sort();
  }
}
