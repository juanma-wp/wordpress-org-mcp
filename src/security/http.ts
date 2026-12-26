import fetch, { type Response } from 'node-fetch';
import { ALLOWED_DOWNLOAD_HOSTS } from '../config.js';

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export class HttpAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HttpAccessError';
  }
}

export function assertAllowedUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new HttpAccessError('Download URL is not a valid URL');
  }

  if (parsed.protocol !== 'https:') {
    throw new HttpAccessError('Only HTTPS WordPress.org URLs are allowed');
  }

  if (!(ALLOWED_DOWNLOAD_HOSTS as readonly string[]).includes(parsed.hostname)) {
    throw new HttpAccessError(`Host is not allowed: ${parsed.hostname}`);
  }

  return parsed;
}

/**
 * GET an allowlisted HTTPS URL. Redirects are followed only when the next hop
 * stays on an allowed WordPress.org host.
 */
export async function fetchAllowed(
  rawUrl: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Response> {
  let current = assertAllowedUrl(rawUrl).toString();

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });

    let response: Response;
    try {
      response = await fetch(current, {
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new HttpAccessError(`Request timed out after ${timeoutMs}ms`);
      }
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    if (!REDIRECT_STATUSES.has(response.status)) {
      return response;
    }

    const location = response.headers.get('location');
    if (!location) {
      throw new HttpAccessError('Redirect response is missing a Location header');
    }

    current = assertAllowedUrl(new URL(location, current).toString()).toString();
  }

  throw new HttpAccessError('Too many redirects');
}

export async function readBodyWithLimit(response: Response, maxBytes: number): Promise<Buffer> {
  const declared = Number(response.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpAccessError(`Response exceeds the ${maxBytes} byte limit`);
  }

  if (!response.body) {
    return Buffer.alloc(0);
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of response.body) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new HttpAccessError(`Response exceeds the ${maxBytes} byte limit`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}
