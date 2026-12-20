import { describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import { MAX_FILE_BYTES } from '@shareit/shared';
import { packFiles } from './archive.ts';

describe('archive', () => {
  it('passes a single file through without zipping', async () => {
    const file = new File(['hello world'], 'hello.txt', { type: 'text/plain' });
    const { data, meta } = await packFiles([file]);
    expect(new TextDecoder().decode(data)).toBe('hello world');
    expect(meta).toEqual({
      name: 'hello.txt',
      size: 11,
      type: 'text/plain',
      fileCount: 1,
    });
  });

  it('zips multiple files and deduplicates duplicate filenames (a.txt -> a.txt, a (1).txt)', async () => {
    const f1 = new File(['first'], 'a.txt', { type: 'text/plain' });
    const f2 = new File(['second'], 'a.txt', { type: 'text/plain' });
    const { data, meta } = await packFiles([f1, f2]);

    expect(meta.name).toBe('shareit-files.zip');
    expect(meta.type).toBe('application/zip');
    expect(meta.fileCount).toBe(2);
    expect(meta.size).toBe(data.byteLength);

    const unzipped = unzipSync(new Uint8Array(data));
    expect(Object.keys(unzipped).sort()).toEqual(['a (1).txt', 'a.txt']);
    expect(new TextDecoder().decode(unzipped['a.txt'])).toBe('first');
    expect(new TextDecoder().decode(unzipped['a (1).txt'])).toBe('second');
  });

  it('rejects total input over MAX_FILE_BYTES before reading any file', async () => {
    const spy = vi.fn(async () => new ArrayBuffer(0));
    const oversized = {
      name: 'huge.bin',
      size: MAX_FILE_BYTES + 1,
      type: 'application/octet-stream',
      arrayBuffer: spy,
    } as unknown as File;

    await expect(packFiles([oversized])).rejects.toThrow();
    expect(spy).not.toHaveBeenCalled();
  });
});
