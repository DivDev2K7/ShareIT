export type VaultEntry = {
  name: string;
  key?: string;
};

type VaultMap = Record<string, VaultEntry>;

function storageKey(userId: string): string {
  return `shareit_vault:${userId || 'guest'}`;
}

function readMap(userId: string): VaultMap {
  try {
    const raw = localStorage.getItem(storageKey(userId));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return {};
    }
    return parsed as VaultMap;
  } catch {
    return {};
  }
}

function writeMap(userId: string, map: VaultMap): void {
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(map));
  } catch {
    // Ignore storage quota or security errors
  }
}

export function remember(userId: string, transferId: string, entry: VaultEntry): void {
  const map = readMap(userId);
  map[transferId] = entry;
  writeMap(userId, map);
}

export function recall(userId: string, transferId: string): VaultEntry | null {
  const map = readMap(userId);
  const entry = map[transferId];
  if (!entry || typeof entry.name !== 'string') {
    return null;
  }
  return entry;
}

export function forgetKey(userId: string, transferId: string): void {
  const map = readMap(userId);
  const existing = map[transferId];
  if (!existing) return;
  const { key: _omitted, ...rest } = existing;
  map[transferId] = rest;
  writeMap(userId, map);
}
