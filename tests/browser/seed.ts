import { openAccounts } from '../../server/accounts.ts';
import { openDatabase } from '../../server/database.ts';
import { openSessions } from '../../server/sessions.ts';
import { SEED_CODE, passphraseFor, person, personSource } from '../e2e/fixtures.ts';
import { browserNickname } from './fixtures.ts';

export interface PersonWish {
  /** The role names the person in a spec, and it is what the address and nickname are built from. */
  role: string;
  /** Set when the account owns the administrator flag, which is only granted while confirming. */
  administrator?: boolean;
  /** null leaves the account verified but without a password, which is its own state in the page. */
  password?: string | null;
  /** How many independent credentials to issue: 2 of them are 2 browsers with 1 account. */
  credentials?: number;
}

export interface SeededPerson {
  role: string;
  address: string;
  /** The password the account actually holds, or null when it was seeded without one. */
  passphrase: string | null;
  nickname: string;
  tokens: string[];
}

/**
 * People are written into the database before the server starts, so a case never has to ask the page
 * for a verification code. That is deliberate and it has 2 reasons: the code the running server prints
 * is random (the fixed seed code only exists inside an accounts instance the test itself created), and
 * the request endpoint limits each source to a handful of codes per hour, a budget 3 engines would
 * spend on mechanics rather than on the page.
 *
 * This does not reuse the end-to-end lane's seedPersonOn even though the steps look the same, because
 * that helper builds its own accounts instance without the administrator list, and the flag is only
 * granted during the confirm call that carries the list. Seeding through it therefore cannot produce
 * an administrator at all, which is exactly what 1 of the browser cases needs.
 */
export async function seedWorld(dbPath: string, wishes: PersonWish[]): Promise<Record<string, SeededPerson>> {
  const db = openDatabase(dbPath);
  const administrators = wishes.filter((wish) => wish.administrator === true).map((wish) => person(wish.role));
  const accounts = openAccounts(db, {
    mailer: { send: async () => undefined },
    newCode: () => SEED_CODE,
    administratorAddresses: administrators,
  });

  const seeded: Record<string, SeededPerson> = {};
  for (const [index, wish] of wishes.entries()) {
    const address = person(wish.role);
    const requested = accounts.request(address, personSource(index));
    if (!requested.ok) {
      throw new Error(`the seeded person ${wish.role} could not request a code: ${JSON.stringify(requested)}`);
    }
    const confirmed = accounts.confirm(address, SEED_CODE);
    if (!confirmed.ok) {
      throw new Error(`the seeded person ${wish.role} could not be confirmed: ${JSON.stringify(confirmed)}`);
    }

    const password = wish.password === undefined ? passphraseFor(wish.role) : wish.password;
    if (password !== null) {
      const set = await accounts.setPassword(address, password);
      if (!set.ok) {
        throw new Error(`the seeded person ${wish.role} could not get a password: ${JSON.stringify(set)}`);
      }
    }

    const nickname = browserNickname(wish.role);
    if (accounts.setNickname(address, nickname) !== 'saved') {
      throw new Error(`the seeded person ${wish.role} could not be given the nickname ${nickname}`);
    }
    if (wish.administrator === true && !accounts.isAdministrator(address)) {
      throw new Error(
        `the seeded person ${wish.role} was seeded as an administrator but the account does not read as one; `
        + 'the flag is granted while confirming, so check that this address is in the list passed to openAccounts',
      );
    }

    const sessions = openSessions(db);
    const count = wish.credentials ?? 1;
    seeded[wish.role] = {
      role: wish.role,
      address,
      passphrase: password,
      nickname,
      tokens: Array.from({ length: count }, () => sessions.issue(address)),
    };
  }

  db.close();
  return seeded;
}
