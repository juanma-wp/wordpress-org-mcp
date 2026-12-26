import * as diff from 'diff';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveWithin } from './validation.js';
import { openRegularFile, resolvePathWithinRoot } from './security/paths.js';
import { MAX_READ_BYTES } from './config.js';

/** Directories that are never part of a distributed plugin and are skipped when walking. */
const IGNORED_DIRS = new Set(['.git', '.svn', 'node_modules']);

/** Number of leading bytes inspected when deciding whether a file is binary. */
const BINARY_SNIFF_BYTES = 8000;

/** Names shown in the "---" (remote) and "+++" (local) lines of generated diffs. */
export interface DiffLabels {
  local: string;
  remote: string;
}

const DEFAULT_LABELS: DiffLabels = { local: 'Local', remote: 'WordPress.org' };

/**
 * Represents the comparison result for a single file between two plugin versions.
 * Contains the comparison status and optional diff information.
 */
export interface FileComparison {
  /** Relative path of the file within the plugin directory */
  file: string;
  /** Comparison status indicating how the file differs between versions */
  status: 'identical' | 'different' | 'local_only' | 'remote_only';
  /** Unified diff string showing the differences (only present for 'different' status) */
  diff?: string;
  /** Size of the file in the local version (in bytes) */
  localSize?: number;
  /** Size of the file in the remote version (in bytes) */
  remoteSize?: number;
}

/**
 * Represents the complete comparison result between two plugin versions.
 * Contains individual file comparisons and summary statistics.
 */
export interface PluginComparison {
  /** Absolute path to the local plugin directory */
  localPath: string;
  /** Absolute path to the remote plugin directory */
  remotePath: string;
  /** Array of individual file comparison results */
  files: FileComparison[];
  /** Summary statistics of the comparison */
  summary: {
    /** Number of files that are identical between versions */
    identical: number;
    /** Number of files that have differences between versions */
    different: number;
    /** Number of files that exist only in the local version */
    localOnly: number;
    /** Number of files that exist only in the remote version */
    remoteOnly: number;
    /** Total number of files compared */
    total: number;
  };
}

/**
 * Utility class for comparing WordPress plugin directories and generating detailed diffs.
 * Provides methods to compare plugin versions, analyze file differences, and format results.
 */
export class PluginComparator {
  /**
   * Compare two plugin directories and generate a detailed comparison report.
   * Analyzes all files in both directories and categorizes them as identical, different, or unique to one version.
   * @param localPluginPath - Absolute path to the local plugin directory
   * @param remotePluginPath - Absolute path to the remote plugin directory
   * @param labels - Names shown in diff headers (default: "Local" and "WordPress.org")
   * @returns Complete comparison result with individual file analyses and summary statistics
   */
  async comparePlugins(
    localPluginPath: string,
    remotePluginPath: string,
    labels: DiffLabels = DEFAULT_LABELS
  ): Promise<PluginComparison> {
    const localFiles = await this.getPluginFiles(localPluginPath);
    const remoteFiles = await this.getPluginFiles(remotePluginPath);

    const localSet = new Set(localFiles);
    const remoteSet = new Set(remoteFiles);
    const allFiles = new Set([...localFiles, ...remoteFiles]);
    const comparisons: FileComparison[] = [];

    let identical = 0;
    let different = 0;
    let localOnly = 0;
    let remoteOnly = 0;

    for (const file of allFiles) {
      const localFilePath = resolveWithin(localPluginPath, file);
      const remoteFilePath = resolveWithin(remotePluginPath, file);
      if (!localFilePath || !remoteFilePath) continue;

      const localExists = localSet.has(file);
      const remoteExists = remoteSet.has(file);

      if (!localExists) {
        comparisons.push({
          file,
          status: 'remote_only',
          remoteSize: await this.getFileSize(remoteFilePath)
        });
        remoteOnly++;
      } else if (!remoteExists) {
        comparisons.push({
          file,
          status: 'local_only',
          localSize: await this.getFileSize(localFilePath)
        });
        localOnly++;
      } else {
        const comparison = await this.compareFiles(localFilePath, remoteFilePath, file, labels);
        comparisons.push(comparison);

        if (comparison.status === 'identical') {
          identical++;
        } else {
          different++;
        }
      }
    }

    return {
      localPath: localPluginPath,
      remotePath: remotePluginPath,
      files: comparisons.sort((a, b) => a.file.localeCompare(b.file)),
      summary: {
        identical,
        different,
        localOnly,
        remoteOnly,
        total: allFiles.size
      }
    };
  }

  /**
   * Recursively get all files in a plugin directory.
   * @param pluginPath - Absolute path to the plugin directory
   * @returns Array of relative file paths within the plugin directory
   */
  private async getPluginFiles(pluginPath: string): Promise<string[]> {
    const files: string[] = [];

    async function walkDir(dir: string, basePath: string): Promise<void> {
      try {
        const entries = await fs.readdir(dir, { withFileTypes: true });

        for (const entry of entries) {
          const fullPath = resolveWithin(basePath, path.relative(basePath, dir) ? `${path.relative(basePath, dir)}${path.sep}${entry.name}` : entry.name);
          if (!fullPath) continue;
          const relativePath = path.relative(basePath, fullPath);

          if (entry.isDirectory()) {
            if (IGNORED_DIRS.has(entry.name)) {
              continue;
            }
            await walkDir(fullPath, basePath);
          } else if (entry.isFile()) {
            files.push(relativePath);
          }
        }
      } catch {
        // Directory might not exist or be accessible
      }
    }

    await walkDir(pluginPath, pluginPath);
    return files.sort();
  }

  /**
   * Compare two individual files and generate a detailed comparison.
   * @param localPath - Absolute path to the local file
   * @param remotePath - Absolute path to the remote file
   * @param fileName - Relative filename for the comparison result
   * @param labels - Names shown in the diff headers
   * @returns FileComparison object with status and optional diff
   */
  private async compareFiles(
    localPath: string,
    remotePath: string,
    fileName: string,
    labels: DiffLabels = DEFAULT_LABELS
  ): Promise<FileComparison> {
    const [localBuffer, remoteBuffer] = await Promise.all([
      this.readSafeFile(localPath),
      this.readSafeFile(remotePath)
    ]);
    const localSize = localBuffer.length;
    const remoteSize = remoteBuffer.length;

    if (localBuffer.equals(remoteBuffer)) {
      return { file: fileName, status: 'identical', localSize, remoteSize };
    }

    // Binary files cannot be meaningfully diffed as text: report the difference only.
    if (this.isBinary(localBuffer) || this.isBinary(remoteBuffer)) {
      return { file: fileName, status: 'different', localSize, remoteSize };
    }

    const fileDiff = diff.createPatch(
      fileName,
      remoteBuffer.toString('utf-8'),
      localBuffer.toString('utf-8'),
      labels.remote,
      labels.local
    );
    return { file: fileName, status: 'different', diff: fileDiff, localSize, remoteSize };
  }

  /**
   * Compare a single file between a local and a remote plugin directory without walking either tree.
   * @param localPluginPath - Absolute path to the local plugin directory
   * @param remotePluginPath - Absolute path to the remote plugin directory
   * @param relativePath - Path of the file relative to both plugin roots
   * @returns FileComparison, or null if the path escapes a plugin directory or exists on neither side
   */
  async compareFile(localPluginPath: string, remotePluginPath: string, relativePath: string): Promise<FileComparison | null> {
    const localFilePath = resolveWithin(localPluginPath, relativePath);
    const remoteFilePath = resolveWithin(remotePluginPath, relativePath);
    if (!localFilePath || !remoteFilePath) {
      return null;
    }

    const [localExists, remoteExists] = await Promise.all([
      this.isFile(localFilePath),
      this.isFile(remoteFilePath)
    ]);

    if (localExists && remoteExists) {
      return this.compareFiles(localFilePath, remoteFilePath, relativePath);
    }
    if (localExists) {
      return { file: relativePath, status: 'local_only', localSize: await this.getFileSize(localFilePath) };
    }
    if (remoteExists) {
      return { file: relativePath, status: 'remote_only', remoteSize: await this.getFileSize(remoteFilePath) };
    }
    return null;
  }

  /**
   * Heuristic binary detection: a NUL byte in the first few KB means the file is not text.
   * @param buffer - File contents
   * @returns True if the buffer looks binary
   */
  private isBinary(buffer: Buffer): boolean {
    return buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0);
  }

  /**
   * Check whether a path points to an existing regular file.
   * @param filePath - Absolute path to check
   * @returns True if the path is a regular file
   */
  private async readSafeFile(filePath: string): Promise<Buffer> {
    const { handle, size } = await openRegularFile(filePath);
    try {
      if (size > MAX_READ_BYTES * 8) {
        throw new Error(`File exceeds the comparison size limit: ${filePath}`);
      }
      return await handle.readFile();
    } finally {
      await handle.close();
    }
  }

  private async isFile(filePath: string): Promise<boolean> {
    try {
      const real = await resolvePathWithinRoot(path.dirname(filePath), path.basename(filePath));
      const stats = await fs.lstat(real);
      return stats.isFile() && stats.nlink === 1;
    } catch {
      return false;
    }
  }

  /**
   * Get the file size in bytes for a given file path.
   * @param filePath - Absolute path to the file
   * @returns File size in bytes, or undefined if file cannot be accessed
   */
  private async getFileSize(filePath: string): Promise<number | undefined> {
    try {
      const stats = await fs.stat(filePath);
      return stats.size;
    } catch {
      return undefined;
    }
  }

  /**
   * Format a comparison between two released versions of a plugin as a changelog-style summary.
   * Expects the comparison to have been made with the newer version as "local" and the older as "remote".
   * @param comparison - Result of comparePlugins(toRoot, fromRoot)
   * @param fromVersion - Older version
   * @param toVersion - Newer version
   * @returns Formatted summary listing changed, added and removed files
   */
  formatVersionSummary(comparison: PluginComparison, fromVersion: string, toVersion: string): string {
    const { summary } = comparison;
    const list = (status: FileComparison['status']) =>
      comparison.files.filter(f => f.status === status).map(f => `- ${f.file}\n`).join('');

    let output = `Changes from ${fromVersion} to ${toVersion}\n`;
    output += `${'='.repeat(output.length - 1)}\n\n`;
    output += `- Changed:   ${summary.different.toString().padStart(3)} files\n`;
    output += `- Added:     ${summary.localOnly.toString().padStart(3)} files\n`;
    output += `- Removed:   ${summary.remoteOnly.toString().padStart(3)} files\n`;
    output += `- Unchanged: ${summary.identical.toString().padStart(3)} files\n\n`;

    if (summary.different > 0) {
      output += `Changed Files:\n${list('different')}\n`;
    }
    if (summary.localOnly > 0) {
      output += `Added Files:\n${list('local_only')}\n`;
    }
    if (summary.remoteOnly > 0) {
      output += `Removed Files:\n${list('remote_only')}\n`;
    }

    return output;
  }

  /**
   * Format a plugin comparison result into a human-readable summary report.
   * Creates a nicely formatted text report with statistics and file listings.
   * @param comparison - The plugin comparison result to format
   * @returns Formatted summary report as a multi-line string
   */
  formatComparisonSummary(comparison: PluginComparison): string {
    const { summary } = comparison;

    let output = `Plugin Comparison Summary\n`;
    output += `=========================\n\n`;
    output += `Local:  ${comparison.localPath}\n`;
    output += `Remote: ${comparison.remotePath}\n\n`;
    output += `Files Analysis:\n`;
    output += `- Identical:   ${summary.identical.toString().padStart(3)} files\n`;
    output += `- Different:   ${summary.different.toString().padStart(3)} files\n`;
    output += `- Local only:  ${summary.localOnly.toString().padStart(3)} files\n`;
    output += `- Remote only: ${summary.remoteOnly.toString().padStart(3)} files\n`;
    output += `- Total:       ${summary.total.toString().padStart(3)} files\n\n`;

    if (summary.different > 0) {
      output += `Different Files:\n`;
      comparison.files
        .filter(f => f.status === 'different')
        .forEach(f => {
          output += `- ${f.file}\n`;
        });
      output += `\n`;
    }

    if (summary.localOnly > 0) {
      output += `Local Only Files:\n`;
      comparison.files
        .filter(f => f.status === 'local_only')
        .forEach(f => {
          output += `- ${f.file}\n`;
        });
      output += `\n`;
    }

    if (summary.remoteOnly > 0) {
      output += `Remote Only Files:\n`;
      comparison.files
        .filter(f => f.status === 'remote_only')
        .forEach(f => {
          output += `- ${f.file}\n`;
        });
      output += `\n`;
    }

    return output;
  }
}
