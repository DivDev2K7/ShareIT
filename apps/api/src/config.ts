import path from 'node:path';
import { z } from 'zod';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../..');

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  REDIS_URL: z.string().min(1, 'REDIS_URL is required'),
  APP_ORIGIN: z.string().url('APP_ORIGIN must be a valid URL'),
  SIGNING_SECRET: z.string().min(32, 'SIGNING_SECRET must be at least 32 characters'),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  LOCAL_STORAGE_DIR: z.string().min(1).default('./storage-data'),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().min(1).default('auto'),
  MAX_STORED_BYTES: z.coerce.number().int().min(0).default(4_000_000_000),
  WEB_DIST: z.string().optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).default(0),
});

export type Config = z.infer<typeof configSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'env'}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  const data = parsed.data;
  if (data.STORAGE_DRIVER === 's3') {
    if (!data.S3_ENDPOINT) {
      throw new Error('Invalid environment configuration: S3_ENDPOINT is required when STORAGE_DRIVER=s3');
    }
    if (!data.S3_BUCKET) {
      throw new Error('Invalid environment configuration: S3_BUCKET is required when STORAGE_DRIVER=s3');
    }
  }
  if (!path.isAbsolute(data.LOCAL_STORAGE_DIR)) {
    data.LOCAL_STORAGE_DIR = path.resolve(REPO_ROOT, data.LOCAL_STORAGE_DIR);
  }
  if (data.WEB_DIST && !path.isAbsolute(data.WEB_DIST)) {
    data.WEB_DIST = path.resolve(REPO_ROOT, data.WEB_DIST);
  }
  return data;
}
