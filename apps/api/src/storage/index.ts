import type { Config } from '../config.ts';
import { LocalStorage } from './local.ts';
import { S3Storage } from './s3.ts';

export interface Storage {
  signedPutUrl(key: string, sizeBytes: number): Promise<string>;
  signedGetUrl(key: string): Promise<string>;
  size(key: string): Promise<number | null>; // null when missing
  delete(key: string): Promise<void>; // no error when missing
}

export function createStorage(config: Config): Storage {
  if (config.STORAGE_DRIVER === 'local') {
    return new LocalStorage(config.LOCAL_STORAGE_DIR, config.SIGNING_SECRET);
  }
  return new S3Storage({
    bucket: config.S3_BUCKET!,
    endpoint: config.S3_ENDPOINT!,
    region: config.S3_REGION,
  });
}
