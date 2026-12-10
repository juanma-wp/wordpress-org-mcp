const mockFetch = jest.fn();
jest.mock('node-fetch', () => ({ __esModule: true, default: mockFetch }));

import { WordPressOrgAPI } from '../src/wordpress-api';
import * as fs from 'fs/promises';
import * as path from 'path';
import { Readable } from 'stream';

function infoResponse(version: string) {
  return {
    ok: true,
    json: async () => ({
      name: 'Hello Dolly',
      slug: 'hello-dolly',
      version,
      download_link: `https://downloads.wordpress.org/plugin/hello-dolly.${version}.zip`
    })
  };
}

function zipResponse(body: Readable) {
  return { ok: true, body };
}

describe('WordPressOrgAPI', () => {
  const api = new WordPressOrgAPI(path.join(process.cwd(), 'test-cache'));

  beforeEach(() => {
    mockFetch.mockReset();
  });

  describe('searchPlugins', () => {
    it('should query the plugins/info/1.2 query_plugins endpoint', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ plugins: [{ name: 'JWT Auth', slug: 'jwt-auth', version: '1.0' }] })
      });

      const results = await api.searchPlugins('jwt auth', 5);

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.origin + url.pathname).toBe('https://api.wordpress.org/plugins/info/1.2/');
      expect(url.searchParams.get('action')).toBe('query_plugins');
      expect(url.searchParams.get('request[search]')).toBe('jwt auth');
      expect(url.searchParams.get('request[per_page]')).toBe('5');
      expect(results).toHaveLength(1);
      expect(results[0].slug).toBe('jwt-auth');
    });
  });

  describe('slug validation', () => {
    it.each(['../etc', 'foo/bar', '', '..'])('should reject unsafe slug %p', async (slug) => {
      await expect(api.downloadPlugin(slug)).rejects.toThrow('Invalid plugin slug');
      await expect(api.getPluginInfo(slug)).rejects.toThrow('Invalid plugin slug');
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should reject unsafe versions', async () => {
      await expect(api.downloadPlugin('hello-dolly', '../../x')).rejects.toThrow('Invalid plugin version');
    });
  });

  describe('downloadPlugin', () => {
    const cacheDir = path.join(process.cwd(), 'test-cache-api');
    let cachedApi: WordPressOrgAPI;

    beforeEach(() => {
      cachedApi = new WordPressOrgAPI(cacheDir);
    });

    afterEach(async () => {
      await fs.rm(cacheDir, { recursive: true, force: true });
    });

    it('should cache "latest" under the resolved version so new releases are downloaded', async () => {
      mockFetch
        .mockResolvedValueOnce(infoResponse('1.7.2'))
        .mockResolvedValueOnce(zipResponse(Readable.from([Buffer.from('v1.7.2')])))
        .mockResolvedValueOnce(infoResponse('1.7.3'))
        .mockResolvedValueOnce(zipResponse(Readable.from([Buffer.from('v1.7.3')])));

      const first = await cachedApi.downloadPlugin('hello-dolly');
      const second = await cachedApi.downloadPlugin('hello-dolly');

      expect(first).toBe(path.join(cacheDir, 'hello-dolly.1.7.2.zip'));
      expect(second).toBe(path.join(cacheDir, 'hello-dolly.1.7.3.zip'));
      expect(mockFetch.mock.calls[3][0]).toBe('https://downloads.wordpress.org/plugin/hello-dolly.1.7.3.zip');
      expect(await fs.readFile(second!, 'utf-8')).toBe('v1.7.3');
    });

    it('should reuse the cached ZIP when the latest version has not changed', async () => {
      mockFetch
        .mockResolvedValueOnce(infoResponse('1.7.2'))
        .mockResolvedValueOnce(zipResponse(Readable.from([Buffer.from('v1.7.2')])))
        .mockResolvedValueOnce(infoResponse('1.7.2'));

      await cachedApi.downloadPlugin('hello-dolly');
      const again = await cachedApi.downloadPlugin('hello-dolly');

      expect(again).toBe(path.join(cacheDir, 'hello-dolly.1.7.2.zip'));
      expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    it('should not leave a partial ZIP in the cache when the download fails midway', async () => {
      const broken = new Readable({
        read() {
          this.push(Buffer.from('partial'));
          this.destroy(new Error('connection reset'));
        }
      });
      mockFetch.mockResolvedValueOnce(zipResponse(broken));

      const result = await cachedApi.downloadPlugin('hello-dolly', '1.7.2');

      expect(result).toBeNull();
      expect(await fs.readdir(cacheDir)).toEqual([]);
    });
  });
});
