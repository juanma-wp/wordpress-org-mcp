const mockFetch = jest.fn();
jest.mock('node-fetch', () => ({ __esModule: true, default: mockFetch }));

import { assertAllowedUrl, fetchAllowed, HttpAccessError } from '../src/security/http';

describe('WordPress.org HTTP allowlist', () => {
  beforeEach(() => {
    mockFetch.mockReset();
  });

  it('accepts api and downloads hosts', () => {
    expect(assertAllowedUrl('https://api.wordpress.org/plugins/info/1.2/').hostname).toBe('api.wordpress.org');
    expect(assertAllowedUrl('https://downloads.wordpress.org/plugin/hello-dolly.zip').hostname).toBe(
      'downloads.wordpress.org',
    );
  });

  it.each([
    'http://downloads.wordpress.org/plugin/hello-dolly.zip',
    'https://evil.example/plugin.zip',
    'https://127.0.0.1/plugin.zip',
    'file:///etc/passwd',
  ])('rejects %s', (url) => {
    expect(() => assertAllowedUrl(url)).toThrow(HttpAccessError);
  });

  it('follows a redirect that stays on an allowed host', async () => {
    mockFetch
      .mockResolvedValueOnce({
        status: 302,
        headers: { get: () => 'https://downloads.wordpress.org/plugin/hello-dolly.1.7.2.zip' },
      })
      .mockResolvedValueOnce({
        status: 200,
        ok: true,
        headers: { get: () => null },
      });

    const response = await fetchAllowed('https://downloads.wordpress.org/plugin/hello-dolly.zip', 1000);
    expect(response.status).toBe(200);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it('rejects a redirect to another host', async () => {
    mockFetch.mockResolvedValueOnce({
      status: 302,
      headers: { get: () => 'https://evil.example/steal.zip' },
    });

    await expect(
      fetchAllowed('https://downloads.wordpress.org/plugin/hello-dolly.zip', 1000),
    ).rejects.toThrow(/Host is not allowed/);
  });
});
