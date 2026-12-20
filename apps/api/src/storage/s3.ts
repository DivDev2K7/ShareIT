import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { Storage } from './index.ts';

const PUT_TTL_SECONDS = 900;
const GET_TTL_SECONDS = 60;

export type S3StorageOptions = {
  bucket: string;
  endpoint: string;
  region: string;
  credentials?: { accessKeyId: string; secretAccessKey: string };
  client?: S3Client;
};

export class S3Storage implements Storage {
  private readonly bucket: string;
  private readonly client: S3Client;

  constructor(options: S3StorageOptions) {
    this.bucket = options.bucket;
    this.client =
      options.client ??
      new S3Client({
        region: options.region,
        endpoint: options.endpoint,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        ...(options.credentials ? { credentials: options.credentials } : {}),
      });
  }

  async signedPutUrl(key: string, sizeBytes: number): Promise<string> {
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentLength: sizeBytes,
      IfNoneMatch: '*',
    });
    return getSignedUrl(this.client, command, { expiresIn: PUT_TTL_SECONDS });
  }

  async signedGetUrl(key: string): Promise<string> {
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });
    return getSignedUrl(this.client, command, { expiresIn: GET_TTL_SECONDS });
  }

  async size(key: string): Promise<number | null> {
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
      return Number(res.ContentLength ?? 0);
    } catch (err: unknown) {
      if (isNotFoundError(err)) {
        return null;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    try {
      await this.client.send(
        new DeleteObjectCommand({
          Bucket: this.bucket,
          Key: key,
        }),
      );
    } catch (err: unknown) {
      if (!isNotFoundError(err)) {
        throw err;
      }
    }
  }
}

function isNotFoundError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const name = 'name' in err ? (err as { name: unknown }).name : undefined;
  const status =
    '$metadata' in err &&
    typeof (err as { $metadata: unknown }).$metadata === 'object' &&
    (err as { $metadata: { httpStatusCode?: unknown } }).$metadata !== null
      ? (err as { $metadata: { httpStatusCode?: unknown } }).$metadata.httpStatusCode
      : undefined;
  return name === 'NotFound' || name === 'NoSuchKey' || status === 404;
}
