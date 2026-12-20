export function sanitizeReturnPath(raw: string | null): string {
  if (!raw) return '/home';
  if (!raw.startsWith('/')) return '/home';
  if (raw.startsWith('//')) return '/home';
  if (raw.includes('\\')) return '/home';
  return raw;
}
