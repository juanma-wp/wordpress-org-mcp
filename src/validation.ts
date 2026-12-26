import * as path from 'path';

/** WordPress.org slugs: lowercase letters, digits, hyphens and underscores. */
const SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
/** Plugin versions such as "1.2.3", "2.0-beta1" or "trunk". */
const VERSION_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * Ensure a plugin slug is safe to use in URLs and filesystem paths.
 * @throws Error if the slug contains anything other than [a-z0-9_-]
 */
export function assertValidSlug(slug: unknown): asserts slug is string {
  if (typeof slug !== 'string' || !SLUG_PATTERN.test(slug)) {
    throw new Error(`Invalid plugin slug: ${String(slug)}`);
  }
}

/**
 * Ensure a plugin version is safe to use in URLs and file names.
 * @throws Error if the version contains path separators or starts with a dot
 */
export function assertValidVersion(version: unknown): asserts version is string {
  if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid plugin version: ${String(version)}`);
  }
}

/**
 * Resolve a relative path against a base directory, refusing anything that escapes it.
 * @param baseDir - Directory the result must stay inside
 * @param relativePath - Untrusted relative path (from a tool argument or ZIP entry)
 * @returns Absolute path inside baseDir, or null if it would escape
 */
export function resolveWithin(baseDir: string, relativePath: string): string | null {
  if (relativePath.includes('\0') || baseDir.includes('\0')) {
    return null;
  }
  // baseDir is the trusted storage root; Semgrep flags this root canonicalization too.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const base = path.resolve(baseDir);
  // Semgrep flags this canonicalization even though the next check rejects
  // every result outside base. Keep this suppression scoped to the sanitizer.
  // nosemgrep: javascript.lang.security.audit.path-traversal.path-join-resolve-traversal.path-join-resolve-traversal
  const target = path.resolve(base, relativePath);

  if (target !== base && !target.startsWith(base + path.sep)) {
    return null;
  }

  return target;
}
