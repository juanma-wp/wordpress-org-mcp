const SECRET_KEY_PATTERN =
  /(token|secret|password|passwd|authorization|api[_-]?key|credential|cookie)/i;

const SECRET_VALUE_PATTERN =
  /\b(?:Bearer\s+[A-Za-z0-9._\-+=/]+|Basic\s+[A-Za-z0-9._\-+=/]+|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|npm_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9._-]+)\b/g;

function redactText(value: string): string {
  return value.replace(SECRET_VALUE_PATTERN, '[REDACTED]');
}

function redactValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return redactText(value);
  }

  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry));
  }

  if (typeof value === 'object' && value !== null) {
    const redacted: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value)) {
      redacted[key] = SECRET_KEY_PATTERN.test(key) ? '[REDACTED]' : redactValue(nested);
    }
    return redacted;
  }

  return value;
}

function write(level: string, message: string, details?: unknown): void {
  const safeMessage = redactText(message);
  const payload =
    details === undefined
      ? `${level} ${safeMessage}`
      : `${level} ${safeMessage} ${JSON.stringify(redactValue(details))}`;
  // stdout is the MCP JSON-RPC channel. Diagnostics must go to stderr.
  console.error(payload);
}

export const logger = {
  info(message: string, details?: unknown): void {
    write('INFO', message, details);
  },
  warn(message: string, details?: unknown): void {
    write('WARN', message, details);
  },
  error(message: string, details?: unknown): void {
    write('ERROR', message, details);
  },
};
