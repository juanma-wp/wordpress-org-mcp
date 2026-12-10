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

  describe('getPluginVersions', () => {
    it('should list released versions newest first, without trunk', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          slug: 'hello-dolly',
          version: '1.10.0',
          versions: {
            '1.5': 'https://downloads.wordpress.org/plugin/hello-dolly.1.5.zip',
            '1.10.0': 'https://downloads.wordpress.org/plugin/hello-dolly.1.10.0.zip',
            '1.9': 'https://downloads.wordpress.org/plugin/hello-dolly.1.9.zip',
            trunk: 'https://downloads.wordpress.org/plugin/hello-dolly.zip'
          }
        })
      });

      const result = await api.getPluginVersions('hello-dolly');

      expect(result).toEqual({ slug: 'hello-dolly', latest: '1.10.0', versions: ['1.10.0', '1.9', '1.5'] });
    });

    it('should return null when the plugin does not exist', async () => {
      mockFetch.mockResolvedValue({ ok: false });
      expect(await api.getPluginVersions('missing-plugin')).toBeNull();
    });

    it('should reject unsafe slugs', async () => {
      await expect(api.getPluginVersions('../x')).rejects.toThrow('Invalid plugin slug');
    });
  });

  describe('getPluginReadme', () => {
    it('should return readme sections as plain text', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        json: async () => ({
          slug: 'hello-dolly',
          sections: {
            description: '<p>Hello &amp; welcome</p>',
            changelog: '<h4>1.7.2</h4>\n<p><em>Release Date &#8211; 1 May</em></p>\n<ul>\n<li>Fix &quot;lyrics&quot;</li>\n<li>Don&#039;t &#x2014; break</li>\n</ul>'
          }
        })
      });

      const sections = await api.getPluginReadme('hello-dolly');

      expect(sections).toEqual({
        description: 'Hello & welcome',
        changelog: '1.7.2\n\nRelease Date \u2013 1 May\n\n- Fix "lyrics"\n- Don\'t \u2014 break'
      });
    });

    it('should return null when the plugin does not exist', async () => {
      mockFetch.mockResolvedValue({ ok: false });
      expect(await api.getPluginReadme('missing-plugin')).toBeNull();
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
