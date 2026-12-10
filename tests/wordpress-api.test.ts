const mockFetch = jest.fn();
jest.mock('node-fetch', () => ({ __esModule: true, default: mockFetch }));

import { WordPressOrgAPI } from '../src/wordpress-api';
import * as path from 'path';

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
});
