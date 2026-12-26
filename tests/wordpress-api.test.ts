const mockFetch = jest.fn();
jest.mock('node-fetch', () => ({ __esModule: true, default: mockFetch }));

import { PluginQueryError, WordPressOrgAPI } from '../src/wordpress-api';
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
  return { ok: true, status: 200, headers: { get: () => null }, body };
}

describe('WordPressOrgAPI', () => {
  const api = new WordPressOrgAPI(path.join(process.cwd(), 'test-cache'));

  beforeEach(() => {
    mockFetch.mockReset();
  });

  describe('searchPlugins', () => {
    const directoryPlugin = {
      name: 'WPForms &#8211; Forms &amp; More',
      slug: 'wpforms-lite',
      version: '1.2.3',
      author: '<a href="https://profiles.wordpress.org/smub/">Syed Balkhi</a>',
      short_description: 'Drag &amp; drop forms',
      download_link: 'https://downloads.wordpress.org/plugin/wpforms-lite.1.2.3.zip',
      homepage: 'https://example.com',
      requires: '6.0',
      tested: false,
      requires_php: '7.4',
      active_installs: 5000000,
      rating: 96,
      num_ratings: 100,
      ratings: { '5': 80, '4': 10, '3': 5, '2': 3, '1': 2 },
      last_updated: '2026-01-01 1:00am GMT',
      added: '2016-03-14',
      tags: { 'contact-form': 'contact form', survey: 'survey' },
      support_threads: 4,
      support_threads_resolved: 3,
      requires_plugins: ['contact-form-7']
    };

    function pluginsResponse(plugins: unknown[]) {
      return { ok: true, status: 200, json: async () => ({ info: { page: 1, pages: 1, results: plugins.length }, plugins }) };
    }

    it('should query the plugins/info/1.2 query_plugins endpoint', async () => {
      mockFetch.mockResolvedValue(pluginsResponse([directoryPlugin]));

      const results = await api.searchPlugins('jwt auth', 5);

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.origin + url.pathname).toBe('https://api.wordpress.org/plugins/info/1.2/');
      expect(url.searchParams.get('action')).toBe('query_plugins');
      expect(url.searchParams.get('request[search]')).toBe('jwt auth');
      expect(url.searchParams.get('request[per_page]')).toBe('5');
      expect(url.searchParams.get('request[page]')).toBe('1');
      expect(url.searchParams.get('request[fields][description]')).toBe('0');
      expect(url.searchParams.get('request[fields][short_description]')).toBe('1');
      expect(url.searchParams.has('request[browse]')).toBe(false);
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        name: 'WPForms \u2013 Forms & More',
        slug: 'wpforms-lite',
        author: 'Syed Balkhi',
        short_description: 'Drag & drop forms',
        tested: '',
        active_installs: 5000000,
        rating: 96,
        num_ratings: 100,
        ratings: { '1': 2, '2': 3, '3': 5, '4': 10, '5': 80 },
        last_updated: '2026-01-01 1:00am GMT',
        added: '2016-03-14',
        tags: ['contact-form', 'survey'],
        support_threads: 4,
        support_threads_resolved: 3,
        requires_plugins: ['contact-form-7'],
        requires: '6.0',
        requires_php: '7.4'
      });
    });

    it('should combine a tag with a query and clamp limit and page', async () => {
      mockFetch.mockResolvedValue(pluginsResponse([]));

      await api.searchPlugins({ query: 'spam', tag: 'Contact Form', page: 5000, limit: 250 });

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.searchParams.get('request[search]')).toBe('spam');
      expect(url.searchParams.get('request[tag]')).toBe('contact-form');
      expect(url.searchParams.get('request[page]')).toBe('999');
      expect(url.searchParams.get('request[per_page]')).toBe('100');
      expect(url.searchParams.has('request[browse]')).toBe(false);
    });

    it('should clamp a limit below 1 up to 1', async () => {
      mockFetch.mockResolvedValue(pluginsResponse([]));

      await api.searchPlugins({ query: 'form', limit: 0, page: 0 });

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.searchParams.get('request[per_page]')).toBe('1');
      expect(url.searchParams.get('request[page]')).toBe('1');
    });

    it('should send browse alone and not a search or tag', async () => {
      mockFetch.mockResolvedValue(pluginsResponse([]));

      await api.searchPlugins({ browse: 'Updated', limit: 2 });

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.searchParams.get('request[browse]')).toBe('updated');
      expect(url.searchParams.has('request[search]')).toBe(false);
      expect(url.searchParams.has('request[tag]')).toBe(false);
    });

    it('should reject browse combined with a query or tag before calling the API', async () => {
      await expect(api.searchPlugins({ browse: 'popular', query: 'form' })).rejects.toThrow(/cannot be combined/);
      await expect(api.searchPlugins({ browse: 'new', tag: 'contact-form' })).rejects.toThrow(/cannot be combined/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should reject top-rated because the directory rewrites it to featured', async () => {
      await expect(api.searchPlugins({ browse: 'top-rated' })).rejects.toThrow(/top-rated/);
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should reject a search with no query, tag, or browse', async () => {
      const error = await api.searchPlugins({ limit: 5 }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PluginQueryError);
      expect((error as PluginQueryError).kind).toBe('validation');
      expect((error as PluginQueryError).message).toMatch(/Provide a query/);
    });

    it('should return an empty list when the directory has no matches', async () => {
      mockFetch.mockResolvedValue(pluginsResponse([]));
      await expect(api.searchPlugins('extremely-rare-term')).resolves.toEqual([]);
    });

    it('should surface HTTP failures instead of an empty list', async () => {
      mockFetch.mockResolvedValue({ ok: false, status: 502, json: async () => ({ error: 'bad gateway' }) });
      const error = await api.searchPlugins('jwt').catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(PluginQueryError);
      expect((error as PluginQueryError).kind).toBe('api');
      expect((error as PluginQueryError).message).toMatch(/plugin search failed: HTTP 502: bad gateway/);
    });

    it('should surface network failures instead of an empty list', async () => {
      mockFetch.mockRejectedValue(new Error('offline'));
      await expect(api.searchPlugins('jwt')).rejects.toThrow(/API request failed: offline/);
    });
  });

  describe('getPluginInfo', () => {
    it('should read compact plugin_information fields and plain text', async () => {
      mockFetch.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          name: 'Contact Form 7',
          slug: 'contact-form-7',
          version: '6.2.6',
          author: '<a href="https://profiles.wordpress.org/rocklobsterinc/">Rock Lobster Inc.</a>',
          short_description: 'Just another contact form plugin. Simple but flexible.',
          download_link: 'https://downloads.wordpress.org/plugin/contact-form-7.6.2.6.zip',
          homepage: 'https://contactform7.com/',
          requires: '7.1',
          tested: '7.2',
          requires_php: '8.3',
          active_installs: 10000000,
          rating: 80,
          num_ratings: 2193,
          ratings: { '5': 1480, '4': 157, '3': 79, '2': 68, '1': 409 },
          last_updated: '2026-11-23 2:28am GMT',
          added: '2007-08-02',
          tags: { 'contact-form': 'contact form' },
          support_threads: 65,
          support_threads_resolved: 25,
          requires_plugins: [],
          sections: { description: '<p>very long</p>' },
          versions: { '6.2.6': 'https://example.com/cf7.zip' }
        })
      });

      const info = await api.getPluginInfo('contact-form-7');

      const url = new URL(mockFetch.mock.calls[0][0]);
      expect(url.origin + url.pathname).toBe('https://api.wordpress.org/plugins/info/1.2/');
      expect(url.searchParams.get('action')).toBe('plugin_information');
      expect(url.searchParams.get('request[slug]')).toBe('contact-form-7');
      expect(url.searchParams.get('request[fields][short_description]')).toBe('1');
      expect(url.searchParams.get('request[fields][sections]')).toBe('0');
      expect(url.searchParams.get('request[fields][versions]')).toBe('0');
      expect(info).toMatchObject({
        name: 'Contact Form 7',
        slug: 'contact-form-7',
        author: 'Rock Lobster Inc.',
        short_description: 'Just another contact form plugin. Simple but flexible.',
        active_installs: 10000000,
        rating: 80,
        num_ratings: 2193,
        ratings: { '1': 409, '2': 68, '3': 79, '4': 157, '5': 1480 },
        tags: ['contact-form'],
        support_threads: 65,
        support_threads_resolved: 25,
        requires_plugins: [],
        requires: '7.1',
        tested: '7.2',
        requires_php: '8.3'
      });
    });

    it('should return null when the plugin does not exist', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 404,
        json: async () => ({ error: 'Plugin not found.' })
      });
      expect(await api.getPluginInfo('missing-plugin')).toBeNull();
    });

    it('should surface directory failures', async () => {
      mockFetch.mockResolvedValue({
        ok: false,
        status: 500,
        json: async () => ({ error: 'Query Failed.' })
      });
      await expect(api.getPluginInfo('hello-dolly')).rejects.toThrow(/plugin info failed: HTTP 500: Query Failed/);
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

      expect(mockFetch.mock.calls[0][0]).toBe('https://api.wordpress.org/plugins/info/1.0/hello-dolly.json');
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

    it('should fall back to the unversioned ZIP when the latest version cannot be resolved', async () => {
      mockFetch
        .mockRejectedValueOnce(new Error('offline'))
        .mockResolvedValueOnce(zipResponse(Readable.from([Buffer.from('latest-zip')])));

      const result = await cachedApi.downloadPlugin('hello-dolly');

      expect(result).toBe(path.join(cacheDir, 'hello-dolly.zip'));
      expect(mockFetch.mock.calls[1][0]).toBe('https://downloads.wordpress.org/plugin/hello-dolly.zip');
      expect(await fs.readFile(result!, 'utf-8')).toBe('latest-zip');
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
