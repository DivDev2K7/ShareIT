import { z } from 'zod';

export const MAX_FILE_BYTES = 100 * 1024 * 1024;
export const CIPHER_OVERHEAD = 28;
export const EXPIRY_PRESETS = [600, 3600, 86400] as const;
export const EXPIRY_MIN = 60;
export const EXPIRY_MAX = 604800;
export const DOWNLOAD_PRESETS = [1, 3, 10] as const;
export const DOWNLOADS_MIN = 1;
export const DOWNLOADS_MAX = 100;

export type User = { id: string; email: string };
export type TransferState = 'pending' | 'active' | 'expired' | 'exhausted' | 'deleted';
export type Transfer = {
  id: string;
  shareToken: string;
  encryptedMeta: string;
  sizeBytes: number;
  state: TransferState;
  hasPasskey: boolean;
  maxDownloads: number;
  downloadsLeft: number;
  createdAt: string;
  expirySeconds: number;
  expiresAt: string | null;
};
export type VaultInfo = {
  accessToken: string;
  transferId: string;
  encryptedMeta: string;
  sizeBytes: number;
  downloadsLeft: number;
  expiresAt: string;
};
export type DownloadRecord = {
  id: string;
  transferId: string;
  sizeBytes: number;
  downloadedAt: string;
};
export type Analytics = {
  totals: {
    uploads: number;
    bytesUploaded: number;
    downloadsReceived: number;
    activeTransfers: number;
  };
  daily: { date: string; uploads: number; downloads: number }[];
};

export type ApiErrorBody = {
  error: {
    code: string;
    message: string;
  };
};

export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email('Enter a valid email address.')
  .max(255, 'Email is too long.');

export const passwordSchema = z
  .string()
  .min(10, 'Password must be at least 10 characters.')
  .max(128, 'Password must be at most 128 characters.');

export const authBodySchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
