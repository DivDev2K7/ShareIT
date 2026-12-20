import { zip } from 'fflate';
import { MAX_FILE_BYTES } from '@shareit/shared';
import type { FileMeta } from './crypto.ts';

function deduplicateName(name: string, used: Set<string>): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let idx = 1;
  while (used.has(`${base} (${idx})${ext}`)) {
    idx++;
  }
  const unique = `${base} (${idx})${ext}`;
  used.add(unique);
  return unique;
}

export async function packFiles(files: File[]): Promise<{ data: ArrayBuffer; meta: FileMeta }> {
  if (files.length === 0) {
    throw new Error('Select at least one file.');
  }

  let totalBytes = 0;
  for (const file of files) {
    totalBytes += file.size;
  }
  if (totalBytes > MAX_FILE_BYTES) {
    throw new Error('Total size exceeds the 100 MB limit.');
  }

  if (files.length === 1) {
    const file = files[0]!;
    const data = await file.arrayBuffer();
    return {
      data,
      meta: {
        name: file.name,
        size: data.byteLength,
        type: file.type || 'application/octet-stream',
        fileCount: 1,
      },
    };
  }

  const usedNames = new Set<string>();
  const entries: Record<string, Uint8Array> = {};
  for (const file of files) {
    const uniqueName = deduplicateName(file.name, usedNames);
    entries[uniqueName] = new Uint8Array(await file.arrayBuffer());
  }

  const zipped = await new Promise<Uint8Array>((resolve, reject) => {
    zip(entries, { level: 0 }, (err, out) => {
      if (err) reject(err);
      else resolve(out);
    });
  });

  if (zipped.byteLength > MAX_FILE_BYTES) {
    throw new Error('Archive size exceeds the 100 MB limit.');
  }

  const buffer = zipped.buffer.slice(zipped.byteOffset, zipped.byteOffset + zipped.byteLength) as ArrayBuffer;
  return {
    data: buffer,
    meta: {
      name: 'shareit-files.zip',
      size: zipped.byteLength,
      type: 'application/zip',
      fileCount: files.length,
    },
  };
}
