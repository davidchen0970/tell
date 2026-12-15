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

export function journeyRoomName(label: string): string {
  const name = `${label}房間${runTag()}`;
  if ([...name].length > ROOM_NAME_MAX_LENGTH) {
    throw new Error(`the browser lane built a room name longer than ${String(ROOM_NAME_MAX_LENGTH)} characters: ${name}`);
  }
  return name;
}
