import { NAME_MAX_LENGTH, ROOM_NAME_MAX_LENGTH } from '../../shared/protocol.ts';
import { runTag } from '../e2e/fixtures.ts';

/**
 * On-screen names, kept apart from message text on purpose: a case that types a message and then
 * looks for it by text would also match the sender's own name if the two came from 1 generator.
 */
export function browserNickname(role: string): string {
  const name = `${role}選手${runTag()}`;
  if ([...name].length > NAME_MAX_LENGTH) {
    throw new Error(`the browser lane built a nickname longer than ${String(NAME_MAX_LENGTH)} characters: ${name}`);
  }
  return name;
}

/**
 * An address nobody has ever used, for the case that has to EARN a credential instead of being handed
 * one. Unique per attempt rather than per run: when the lane repeats a file, the previous attempt already
 * finished that account, and the second attempt would be measured against a different starting state.
 */
export function freshAddress(purpose: string): string {
  return `${purpose}${runTag()}${String(Date.now())}@corp.example`;
}

export function journeyRoomName(label: string): string {
  const name = `${label}房間${runTag()}`;
  if ([...name].length > ROOM_NAME_MAX_LENGTH) {
    throw new Error(`the browser lane built a room name longer than ${String(ROOM_NAME_MAX_LENGTH)} characters: ${name}`);
  }
  return name;
}
