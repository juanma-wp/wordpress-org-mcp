import { mkdtemp, mkdir, symlink, writeFile, link } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PathAccessError, resolvePathWithinRoot, openRegularFile } from '../src/security/paths';

describe('resolvePathWithinRoot', () => {
  it('resolves a relative path inside the root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    const file = path.join(root, 'inside.txt');
    await writeFile(file, 'ok', 'utf8');
    await expect(resolvePathWithinRoot(root, 'inside.txt')).resolves.toBe(file);
  });

  it('rejects parent-directory traversal', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    await expect(resolvePathWithinRoot(root, '../outside.txt')).rejects.toBeInstanceOf(PathAccessError);
  });

  it('rejects NUL bytes', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    await expect(resolvePathWithinRoot(root, 'file\0.txt')).rejects.toBeInstanceOf(PathAccessError);
  });

  it('rejects a symlink that escapes the allowed root', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-outside-'));
    await writeFile(path.join(outside, 'secret.txt'), 'secret', 'utf8');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'link.txt'));
    await expect(resolvePathWithinRoot(root, 'link.txt')).rejects.toBeInstanceOf(PathAccessError);
  });

  it('rejects a hard-linked file', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    const original = path.join(root, 'original.txt');
    const copy = path.join(root, 'copy.txt');
    await writeFile(original, 'shared', 'utf8');
    await link(original, copy);
    await expect(openRegularFile(copy)).rejects.toBeInstanceOf(PathAccessError);
  });

  it('rejects a directory used as a local plugin path escape via nested symlink', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-paths-'));
    await mkdir(path.join(root, 'plugin'));
    const outside = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-outside-'));
    await symlink(outside, path.join(root, 'plugin', 'escape'));
    await expect(resolvePathWithinRoot(root, 'plugin/escape')).rejects.toBeInstanceOf(PathAccessError);
  });
});
