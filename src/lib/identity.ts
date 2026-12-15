const STORAGE_KEY = 'tell.identity.v1';

export interface StoredIdentity {
  tempId: string;
  name: string;
}

export function newTempId(): string {
  return `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function isStoredIdentity(value: unknown): value is StoredIdentity {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return typeof record['tempId'] === 'string' && typeof record['name'] === 'string';
}

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function loadIdentity(): StoredIdentity | null {
  const raw = readRaw();
  if (raw === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return isStoredIdentity(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function saveIdentity(identity: StoredIdentity): boolean {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(identity));
    return true;
  } catch {
    return false;
  }
}
