import { SESSION_COOKIE_NAME } from '../shared/protocol';

export interface CookieOptions {
  secure: boolean;
}

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

function attributes(options: CookieOptions): string {
  return `; HttpOnly; SameSite=Strict; Path=/${options.secure ? '; Secure' : ''}`;
}

export function readSessionCookie(header: string | undefined): string | null {
  if (typeof header !== 'string' || header.length === 0) {
    return null;
  }
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator < 0) {
      continue;
    }
    const name = part.slice(0, separator).trim();
    if (name !== SESSION_COOKIE_NAME) {
      continue;
    }
    const value = part.slice(separator + 1).trim();
    return TOKEN_PATTERN.test(value) ? value : null;
  }
  return null;
}

export function issueSessionCookie(token: string, maxAgeSeconds: number, options: CookieOptions): string {
  return `${SESSION_COOKIE_NAME}=${token}; Max-Age=${String(Math.max(0, Math.floor(maxAgeSeconds)))}${attributes(options)}`;
}

export function expireSessionCookie(options: CookieOptions): string {
  return `${SESSION_COOKIE_NAME}=; Max-Age=0${attributes(options)}`;
}
