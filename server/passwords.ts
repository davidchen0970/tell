import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const VERSION = 'scrypt1';
const COST = 32_768;
const BLOCK_SIZE = 8;
const PARALLELISM = 1;
const KEY_LENGTH = 32;
const SALT_LENGTH = 16;
const MAX_MEMORY_BYTES = 64 * 1024 * 1024;
const MIN_COST = 1024;
const MAX_COST = 1 << 20;
const MAX_BLOCK_SIZE = 64;
const MAX_PARALLELISM = 8;
const ENCODED_FIELDS = 6;

function prehash(password: string): Buffer {
  return createHash('sha256').update(password, 'utf8').digest();
}

function derive(
  password: string,
  salt: Buffer,
  cost: number,
  blockSize: number,
  parallelism: number,
): Promise<Buffer> {
  return new Promise((resolveDerive, rejectDerive) => {
    scrypt(
      prehash(password),
      salt,
      KEY_LENGTH,
      { N: cost, r: blockSize, p: parallelism, maxmem: MAX_MEMORY_BYTES },
      (error: Error | null, derived: Buffer) => {
        if (error !== null) {
          rejectDerive(error);
          return;
        }
        resolveDerive(derived);
      },
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await derive(password, salt, COST, BLOCK_SIZE, PARALLELISM);
  return [
    VERSION,
    String(COST),
    String(BLOCK_SIZE),
    String(PARALLELISM),
    salt.toString('base64url'),
    key.toString('base64url'),
  ].join('$');
}

function readFields(encoded: string): string[] | null {
  const fields = encoded.split('$');
  if (fields.length !== ENCODED_FIELDS || fields[0] !== VERSION) {
    return null;
  }
  return fields;
}

function readPowerOfTwo(value: string, minimum: number, maximum: number): number | null {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum || parsed > maximum) {
    return null;
  }
  return (parsed & (parsed - 1)) === 0 ? parsed : null;
}

function readBounded(value: string, minimum: number, maximum: number): number | null {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : null;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const fields = readFields(encoded);
  if (fields === null) {
    return false;
  }
  const cost = readPowerOfTwo(fields[1] ?? '', MIN_COST, MAX_COST);
  const blockSize = readBounded(fields[2] ?? '', 1, MAX_BLOCK_SIZE);
  const parallelism = readBounded(fields[3] ?? '', 1, MAX_PARALLELISM);
  if (cost === null || blockSize === null || parallelism === null) {
    return false;
  }
  const salt = Buffer.from(fields[4] ?? '', 'base64url');
  const expected = Buffer.from(fields[5] ?? '', 'base64url');
  if (salt.length !== SALT_LENGTH || expected.length !== KEY_LENGTH) {
    return false;
  }
  try {
    const actual = await derive(password, salt, cost, blockSize, parallelism);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
