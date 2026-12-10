import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { RepositoryExtractor } from '../src/repository-extractor';
import { PluginExtractor } from '../src/plugin-extractor';

describe('RepositoryExtractor', () => {
  let tmp: string;
  let repoExtractor: RepositoryExtractor;

  beforeEach(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'wp-mcp-repo-'));
    repoExtractor = new RepositoryExtractor(path.join(tmp, 'repos'), new PluginExtractor(path.join(tmp, 'extracted')));
  });

  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  async function fakePlugin(slug: string, files: Record<string, string>) {
    const extractPath = path.join(tmp, 'extracted', slug);
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(extractPath, slug, file)), { recursive: true });
      await fs.writeFile(path.join(extractPath, slug, file), content);
    }
    return { slug, extractPath, files: [] };
  }

  describe('parseRepositoryUrl', () => {
    it('should parse GitHub, GitLab and Bitbucket URLs', () => {
      expect(repoExtractor.parseRepositoryUrl('https://github.com/owner/repo')).toEqual({
        type: 'github', url: 'https://github.com/owner/repo', owner: 'owner', repo: 'repo'
      });
      expect(repoExtractor.parseRepositoryUrl('git@github.com:owner/my.repo.git')).toEqual({
        type: 'github', url: 'https://github.com/owner/my.repo', owner: 'owner', repo: 'my.repo'
      });
      expect(repoExtractor.parseRepositoryUrl('https://gitlab.com/group/project/-/tree/main')?.url)
        .toBe('https://gitlab.com/group/project');
      expect(repoExtractor.parseRepositoryUrl('https://bitbucket.org/team/plugin')?.type).toBe('bitbucket');
    });

    it('should reject owners or repositories containing shell syntax', () => {
      expect(repoExtractor.parseRepositoryUrl('https://github.com/$(touch${IFS}PWNED)/plugin')).toBeNull();
      expect(repoExtractor.parseRepositoryUrl('https://github.com/owner/repo`id`')).toBeNull();
      expect(repoExtractor.parseRepositoryUrl('https://github.com/owner/repo;rm')).toBeNull();
      expect(repoExtractor.parseRepositoryUrl('https://github.com/-upload-pack=evil/repo')).toBeNull();
      expect(repoExtractor.parseRepositoryUrl('https://github.com/owner/..')).toBeNull();
    });

    it('should reject other hosts', () => {
      expect(repoExtractor.parseRepositoryUrl('https://example.com/owner/repo')).toBeNull();
      expect(repoExtractor.parseRepositoryUrl('https://plugins.svn.wordpress.org/hello-dolly/trunk/')).toBeNull();
    });
  });

  describe('findRepositoryUrl', () => {
    it('should find the repository in the main plugin file header', async () => {
      const plugin = await fakePlugin('my-plugin', {
        'my-plugin.php': '<?php\n/**\n * Plugin Name: My Plugin\n * Plugin URI: https://github.com/acme/my-plugin\n */\n',
        'readme.txt': '=== My Plugin ===\nContributors: someone\n'
      });

      const info = await repoExtractor.findRepositoryUrl(plugin);

      expect(info).toEqual({ type: 'github', url: 'https://github.com/acme/my-plugin', owner: 'acme', repo: 'my-plugin' });
    });

    it('should skip malicious URLs and fall back to the next valid one', async () => {
      const plugin = await fakePlugin('evil', {
        'evil.php': '<?php\n/*\n * Plugin URI: https://github.com/$(touch${IFS}PWNED)/x\n */\n',
        'readme.txt': '=== Evil ===\nSource code: https://github.com/real-owner/evil\n'
      });

      const info = await repoExtractor.findRepositoryUrl(plugin);

      expect(info?.url).toBe('https://github.com/real-owner/evil');
    });

    it('should return null instead of guessing a repository from the author name', async () => {
      const plugin = await fakePlugin('no-repo', {
        'no-repo.php': '<?php\n/* Plugin Name: No Repo */\n',
        'readme.txt': '=== No Repo ===\nContributors: someone\n'
      });

      expect(await repoExtractor.findRepositoryUrl(plugin)).toBeNull();
    });
  });

  describe('downloads', () => {
    it('should refuse repository info that does not validate', async () => {
      const evil = { type: 'github' as const, url: 'x', owner: '$(id)', repo: 'x' };

      await expect(repoExtractor.downloadRepository(evil, 'evil')).rejects.toThrow(/Unsupported repository/);
      await expect(repoExtractor.downloadRepositoryViaHttp(evil, 'evil')).rejects.toThrow(/Unsupported repository/);
    });
  });
});
