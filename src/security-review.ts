import * as diff from 'diff';
import * as fs from 'fs/promises';
import * as path from 'path';
import { resolveWithin } from './validation.js';

/**
 * Heuristic security review of WordPress plugin code.
 *
 * Flags PHP lines that deserve a manual look: risky calls (eval, unserialize,
 * unprepared SQL, open endpoints, …) and protections (nonces, capability checks,
 * sanitization). Between two versions it only looks at changed lines, so a removed
 * nonce check or a newly added eval stands out. Findings are pointers for a human
 * reviewer, not confirmed vulnerabilities.
 */

export type Severity = 'high' | 'medium';
export type RuleKind = 'risk' | 'protection';

export interface SecurityRule {
  id: string;
  kind: RuleKind;
  /** Severity of a risky line being added, or of a protection being removed */
  severity: Severity;
  label: string;
  pattern: RegExp;
  /** Optional extra condition; the line is flagged only if this returns true */
  when?: (line: string) => boolean;
}

/** Calls preceded by a word character, "->", "::" or "$" are methods or variables, not PHP functions. */
const FN = '(?<![\\w>:$])';

export const SECURITY_RULES: SecurityRule[] = [
  // Risky code
  { id: 'code-exec', kind: 'risk', severity: 'high', label: 'Code execution',
    pattern: new RegExp(`${FN}(eval|assert|create_function|exec|shell_exec|system|passthru|proc_open|popen|pcntl_exec)\\s*\\(`) },
  { id: 'dynamic-include', kind: 'risk', severity: 'medium', label: 'Include of a variable path',
    pattern: /\b(include|require)(_once)?\b[\s(]*\$/ },
  { id: 'unserialize', kind: 'risk', severity: 'high', label: 'Unserialize',
    pattern: new RegExp(`${FN}unserialize\\s*\\(`) },
  { id: 'sql-unprepared', kind: 'risk', severity: 'high', label: 'SQL query without prepare() on the same line',
    pattern: /\$wpdb->(query|get_results|get_row|get_var|get_col)\s*\(/,
    when: (line) => !/->prepare\s*\(/.test(line) },
  { id: 'rest-public', kind: 'risk', severity: 'high', label: 'REST route open to everyone',
    pattern: /['"]permission_callback['"]\s*=>\s*['"]__return_true['"]/ },
  { id: 'output-input', kind: 'risk', severity: 'high', label: 'Request data printed directly',
    pattern: /\b(echo|print)\b[^;]*\$_(GET|POST|REQUEST|COOKIE)\b/ },
  { id: 'auth-change', kind: 'risk', severity: 'high', label: 'Login or privilege change',
    pattern: new RegExp(`${FN}(wp_set_auth_cookie|wp_set_current_user|wp_set_password|wp_insert_user|wp_update_user|add_cap|set_role)\\s*\\(`) },
  { id: 'ajax-nopriv', kind: 'risk', severity: 'high', label: 'AJAX action for logged-out users',
    pattern: /['"]wp_ajax_nopriv_/ },
  { id: 'endpoint', kind: 'risk', severity: 'medium', label: 'AJAX or REST endpoint',
    pattern: /['"]wp_ajax_(?!nopriv_)|register_rest_route\s*\(/ },
  { id: 'maybe-unserialize', kind: 'risk', severity: 'medium', label: 'maybe_unserialize',
    pattern: new RegExp(`${FN}maybe_unserialize\\s*\\(`) },
  { id: 'file-write', kind: 'risk', severity: 'medium', label: 'File write, upload or delete',
    pattern: new RegExp(`${FN}(file_put_contents|fwrite|unlink|rmdir|move_uploaded_file|copy|rename|wp_handle_upload|wp_handle_sideload)\\s*\\(`) },
  { id: 'remote-request', kind: 'risk', severity: 'medium', label: 'Remote request or file read',
    pattern: new RegExp(`${FN}(wp_remote_(get|post|request|head)|wp_safe_remote_\\w+|curl_exec|file_get_contents|fopen)\\s*\\(`) },
  { id: 'dynamic-call', kind: 'risk', severity: 'medium', label: 'Call of a variable function',
    pattern: new RegExp(`${FN}call_user_func(_array)?\\s*\\(\\s*\\$`) },
  { id: 'obfuscation', kind: 'risk', severity: 'medium', label: 'Encoding often used to hide code',
    pattern: new RegExp(`${FN}(base64_decode|gzinflate|gzuncompress|str_rot13)\\s*\\(`) },
  { id: 'user-input', kind: 'risk', severity: 'medium', label: 'Request data',
    pattern: /\$_(GET|POST|REQUEST|COOKIE|FILES|SERVER)\b/ },
  { id: 'option-write', kind: 'risk', severity: 'medium', label: 'Settings write',
    pattern: new RegExp(`${FN}(update_option|delete_option|update_site_option)\\s*\\(`) },

  // Protections
  { id: 'nonce', kind: 'protection', severity: 'high', label: 'Nonce check',
    pattern: new RegExp(`${FN}(wp_verify_nonce|check_ajax_referer|check_admin_referer)\\s*\\(`) },
  { id: 'capability', kind: 'protection', severity: 'high', label: 'Capability check',
    pattern: new RegExp(`${FN}(current_user_can|user_can|is_super_admin)\\s*\\(`) },
  { id: 'sanitize', kind: 'protection', severity: 'medium', label: 'Sanitization or escaping',
    pattern: new RegExp(`(${FN}(sanitize_\\w+|absint|intval|wp_kses\\w*|esc_\\w+|validate_file|wp_check_filetype\\w*)|\\$wpdb->prepare)\\s*\\(`) }
];

/** Files scanned: PHP only, since that is where WordPress plugins handle requests. */
const SCANNED_EXTENSIONS = new Set(['.php']);
const IGNORED_DIRS = new Set(['.git', '.svn', 'node_modules']);
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_LINE_CHARS = 200;

export interface SecurityFinding {
  rule: string;
  label: string;
  kind: RuleKind;
  severity: Severity;
  file: string;
  line: number;
  /** "added" or "removed" when reviewing changes; "present" for a full scan */
  change: 'added' | 'removed' | 'present';
  text: string;
}

export interface SecurityReport {
  mode: 'changes' | 'full';
  filesScanned: number;
  addedLines: number;
  removedLines: number;
  findings: SecurityFinding[];
}

/**
 * Return the rules that match a line of PHP.
 * Comment-only lines are ignored.
 */
export function matchRules(line: string): SecurityRule[] {
  const trimmed = line.trim();
  if (trimmed === '' || /^(\/\/|#|\*|\/\*)/.test(trimmed)) {
    return [];
  }
  return SECURITY_RULES.filter((rule) => rule.pattern.test(line) && (!rule.when || rule.when(line)));
}

/**
 * Identify what a rule matched on a line, ignoring the rest of the line: the whole call
 * with its arguments (e.g. "current_user_can('manage_options')"), or the matched token
 * with what follows it (e.g. "$_POST['id']"). Whitespace is ignored.
 */
function callKey(rule: SecurityRule, line: string): string {
  const match = rule.pattern.exec(line);
  if (!match) {
    return `${rule.id}:${line.trim()}`;
  }
  const start = match.index;
  let end = start + match[0].length;

  if (match[0].includes('(')) {
    let depth = 0;
    for (let i = start; i < line.length; i++) {
      if (line[i] === '(') {
        depth++;
      } else if (line[i] === ')') {
        depth--;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
      end = i + 1;
    }
  } else {
    const rest = /^[\w\[\]'"-]*/.exec(line.slice(end));
    end += rest ? rest[0].length : 0;
  }

  return `${rule.id}:${line.slice(start, end).replace(/\s+/g, '')}`;
}

function toFinding(
  rule: SecurityRule,
  file: string,
  line: number,
  change: SecurityFinding['change'],
  text: string
): SecurityFinding {
  const trimmed = text.trim();
  return {
    rule: rule.id,
    label: rule.label,
    kind: rule.kind,
    severity: rule.severity,
    file,
    line,
    change,
    text: trimmed.length > MAX_LINE_CHARS ? `${trimmed.slice(0, MAX_LINE_CHARS)}…` : trimmed
  };
}

/** List scannable files under a plugin directory, relative to it, with "/" separators. */
async function listScannedFiles(rootDir: string): Promise<string[]> {
  const files: string[] = [];

  async function walk(dir: string): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const relative = path.relative(rootDir, dir);
      const fullPath = resolveWithin(rootDir, relative ? `${relative}${path.sep}${entry.name}` : entry.name);
      if (!fullPath) continue;
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name)) {
          await walk(fullPath);
        }
      } else if (entry.isFile() && SCANNED_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        files.push(path.relative(rootDir, fullPath).split(path.sep).join('/'));
      }
    }
  }

  await walk(rootDir);
  return files.sort();
}

/** Read a scannable file, or return null if it is too large. */
async function readScannedFile(rootDir: string, file: string): Promise<string | null> {
  const fullPath = resolveWithin(rootDir, file);
  if (!fullPath) return null;
  const stats = await fs.stat(fullPath);
  if (stats.size > MAX_FILE_BYTES) {
    return null;
  }
  return fs.readFile(fullPath, 'utf-8');
}

function splitLines(content: string): string[] {
  return content.split(/\r?\n/);
}

/**
 * Scan every PHP line of a plugin.
 * @param rootDir - Plugin directory
 */
export async function scanPlugin(rootDir: string): Promise<SecurityReport> {
  const report: SecurityReport = { mode: 'full', filesScanned: 0, addedLines: 0, removedLines: 0, findings: [] };

  for (const file of await listScannedFiles(rootDir)) {
    const content = await readScannedFile(rootDir, file);
    if (content === null) {
      continue;
    }
    report.filesScanned++;
    splitLines(content).forEach((text, i) => {
      for (const rule of matchRules(text)) {
        report.findings.push(toFinding(rule, file, i + 1, 'present', text));
      }
    });
  }

  return report;
}

/**
 * Scan only the PHP lines that changed between two versions of a plugin.
 * Lines that were merely moved within a file (same text removed and added) are ignored.
 * @param fromDir - Older version's plugin directory
 * @param toDir - Newer version's plugin directory
 */
export async function reviewChanges(fromDir: string, toDir: string): Promise<SecurityReport> {
  const report: SecurityReport = { mode: 'changes', filesScanned: 0, addedLines: 0, removedLines: 0, findings: [] };

  const fromFiles = new Set(await listScannedFiles(fromDir));
  const toFiles = new Set(await listScannedFiles(toDir));
  const allFiles = [...new Set([...fromFiles, ...toFiles])].sort();

  for (const file of allFiles) {
    const before = fromFiles.has(file) ? await readScannedFile(fromDir, file) : '';
    const after = toFiles.has(file) ? await readScannedFile(toDir, file) : '';
    if (before === null || after === null || before === after) {
      continue;
    }
    report.filesScanned++;

    const added: Array<{ line: number; text: string }> = [];
    const removed: Array<{ line: number; text: string }> = [];
    const patch = diff.structuredPatch(file, file, before, after, '', '', { context: 0 });

    for (const hunk of patch.hunks) {
      let oldLine = hunk.oldStart;
      let newLine = hunk.newStart;
      for (const raw of hunk.lines) {
        const marker = raw[0];
        const text = raw.slice(1);
        if (marker === '+') {
          added.push({ line: newLine++, text });
        } else if (marker === '-') {
          removed.push({ line: oldLine++, text });
        } else if (marker === ' ') {
          oldLine++;
          newLine++;
        }
      }
    }

    report.addedLines += added.length;
    report.removedLines += removed.length;

    const pending: Array<{ finding: SecurityFinding; key: string }> = [];
    for (const { line, text } of added) {
      for (const rule of matchRules(text)) {
        pending.push({ finding: toFinding(rule, file, line, 'added', text), key: callKey(rule, text) });
      }
    }
    for (const { line, text } of removed) {
      for (const rule of matchRules(text)) {
        pending.push({ finding: toFinding(rule, file, line, 'removed', text), key: callKey(rule, text) });
      }
    }

    // A call that was removed and added again unchanged (moved, or the rest of the line
    // was edited) is not a change worth reviewing: pair those up and drop both sides.
    const counts = new Map<string, { added: number; removed: number }>();
    for (const { finding, key } of pending) {
      const c = counts.get(key) ?? { added: 0, removed: 0 };
      c[finding.change === 'added' ? 'added' : 'removed']++;
      counts.set(key, c);
    }
    const toSkip = new Map<string, { added: number; removed: number }>();
    for (const [key, c] of counts) {
      const paired = Math.min(c.added, c.removed);
      toSkip.set(key, { added: paired, removed: paired });
    }
    for (const { finding, key } of pending) {
      const skip = toSkip.get(key)!;
      const side = finding.change === 'added' ? 'added' : 'removed';
      if (skip[side] > 0) {
        skip[side]--;
        continue;
      }
      report.findings.push(finding);
    }
  }

  return report;
}

interface Section {
  title: string;
  findings: SecurityFinding[];
}

function formatFinding(f: SecurityFinding): string {
  const prefix = f.change === 'added' ? '+ ' : f.change === 'removed' ? '- ' : '';
  return `${prefix}${f.file}:${f.line} [${f.label}] ${f.text}`;
}

function countByLabel(findings: SecurityFinding[]): string {
  const counts = new Map<string, number>();
  for (const f of findings) {
    counts.set(f.label, (counts.get(f.label) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([label, n]) => `${label}: ${n}`)
    .join(', ');
}

/**
 * Render a report as readable text, most important findings first.
 * @param report - Result of scanPlugin or reviewChanges
 * @param title - Heading, e.g. "Security review of foo 1.0 → 1.1"
 * @param maxPerSection - Lines listed per section before summarising the rest
 */
export function formatSecurityReport(report: SecurityReport, title: string, maxPerSection = 40): string {
  const by = (kind: RuleKind, severity: Severity, change: SecurityFinding['change']) =>
    report.findings.filter((f) => f.kind === kind && f.severity === severity && f.change === change);

  const sections: Section[] = report.mode === 'changes'
    ? [
      { title: 'Protections removed (nonce or capability checks)', findings: by('protection', 'high', 'removed') },
      { title: 'High-risk code added', findings: by('risk', 'high', 'added') },
      { title: 'Sanitization or escaping removed', findings: by('protection', 'medium', 'removed') },
      { title: 'Other sensitive code added', findings: by('risk', 'medium', 'added') },
      {
        title: 'Likely hardening (protections added or risky code removed)',
        findings: report.findings.filter(
          (f) => (f.kind === 'protection' && f.change === 'added') || (f.kind === 'risk' && f.change === 'removed')
        )
      }
    ]
    : [
      { title: 'High-risk code', findings: by('risk', 'high', 'present') },
      { title: 'Other sensitive code', findings: by('risk', 'medium', 'present') }
    ];

  const out: string[] = [title];
  out.push(
    report.mode === 'changes'
      ? `Changed PHP files: ${report.filesScanned} (${report.addedLines} lines added, ${report.removedLines} removed).`
      : `PHP files scanned: ${report.filesScanned}.`
  );
  out.push('Heuristic review: these are lines worth checking by hand, not confirmed vulnerabilities.');

  for (const section of sections) {
    out.push('', `## ${section.title} (${section.findings.length})`);
    if (section.findings.length === 0) {
      out.push('None.');
      continue;
    }
    out.push(...section.findings.slice(0, maxPerSection).map(formatFinding));
    if (section.findings.length > maxPerSection) {
      const rest = section.findings.slice(maxPerSection);
      out.push(`… and ${rest.length} more (${countByLabel(rest)}). Use format "detailed" for the full list.`);
    }
  }

  if (report.mode === 'full') {
    const protections = report.findings.filter((f) => f.kind === 'protection');
    out.push('', `## Protections found`, protections.length ? countByLabel(protections) : 'None.');
  }

  return out.join('\n');
}
