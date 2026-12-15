const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const MAIL_DOMAIN = 'corp.example';
const SEED_DOMAIN = 'e2e.test';

const people = new Map<string, string>();
let textSeq = 0;

export const SEED_CODE = '424242';
export const SEED_PASSWORD = 'seed-passphrase-24680';

export const WRONG_PASSPHRASE = 'not-the-passphrase-at-all';

export function runTag(): string {
  return RUN;
}

export function person(role: string): string {
  const known = people.get(role);
  if (known !== undefined) {
    return known;
  }
  const address = `${role}.${RUN}@${MAIL_DOMAIN}`.toLowerCase();
  people.set(role, address);
  return address;
}

export function passphraseFor(role: string): string {
  return `${role}.${RUN}.passphrase`;
}

export function uniqueText(label: string): string {
  textSeq += 1;
  return `${label}.${RUN}.${String(textSeq)}`;
}

export function storePerson(index: number): string {
  return `seed${String(index)}@${SEED_DOMAIN}`;
}

export function witnessPerson(index: number): string {
  return `witness${String(index)}@${SEED_DOMAIN}`;
}

export function proxyPerson(slot: string): string {
  return `proxy.${slot}@${SEED_DOMAIN}`;
}

export function personSource(index: number): string {
  return `10.0.${String(index >> 7)}.${String(index & 127)}`;
}

export function witnessSource(index: number): string {
  return `10.1.0.${String(index)}`;
}

export function proxySource(slot: string): string {
  return `test-proxy-${slot}`;
}
