import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PluginExtractor } from '../src/plugin-extractor';

/** CRC-32 used by ZIP local/central headers. Implemented here because zlib.crc32 needs Node 20.15+. */
function crc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosTimeDate(date = new Date()) {
  const time =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2) & 0x1f));
  const day =
    (((date.getFullYear() - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0xf) << 5) |
    (date.getDate() & 0x1f);
  return { time, date: day };
}

/** Build a stored (uncompressed) ZIP with the given entry names. */
function buildStoredZip(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const { time, date } = dosTimeDate();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(entry.data.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    const localFull = Buffer.concat([local, name, entry.data]);
    locals.push(localFull);
    centrals.push(Buffer.concat([central, name]));
    offset += localFull.length;
  }

  const centralDir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDir.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, centralDir, end]);
}

describe('ZIP extraction security', () => {
  it('rejects a zip-slip entry that escapes the extract directory', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-zip-'));
    const zipPath = path.join(root, 'slip.zip');
    await writeFile(zipPath, buildStoredZip([{ name: '../../evil.php', data: Buffer.from('<?php') }]));

    const extractor = new PluginExtractor(path.join(root, 'extract'));
    await expect(extractor.extractPlugin(zipPath, 'hello-dolly')).rejects.toThrow(/Unsafe path in ZIP file|invalid relative path/);
    await expect(readFile(path.join(root, 'evil.php'))).rejects.toThrow();
  });

  it('extracts a normal stored ZIP', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'wp-mcp-zip-'));
    const zipPath = path.join(root, 'ok.zip');
    await writeFile(
      zipPath,
      buildStoredZip([{ name: 'hello-dolly/hello.php', data: Buffer.from('<?php') }]),
    );

    const extractor = new PluginExtractor(path.join(root, 'extract'));
    const extracted = await extractor.extractPlugin(zipPath, 'hello-dolly');
    expect(extracted?.files).toContain('hello-dolly/hello.php');
  });
});
