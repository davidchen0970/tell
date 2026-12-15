import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SYSTEM_ROOM_HANDLE } from '../shared/protocol.ts';
import { roomFromLocation } from '../src/hooks/useChatSocket.ts';

describe('the room a page asks for', () => {
  it('is the system room when the address says nothing, which is the single-room app', () => {
    assert.equal(roomFromLocation(''), SYSTEM_ROOM_HANDLE);
    assert.equal(roomFromLocation('?'), SYSTEM_ROOM_HANDLE);
    assert.equal(roomFromLocation('?name=x'), SYSTEM_ROOM_HANDLE);
  });

  it('is the handle in the query, kept byte for byte', () => {
    assert.equal(roomFromLocation('?room=AbC-123_xy'), 'AbC-123_xy');
  });

  it('treats an empty handle as no handle, because an empty room is not a room', () => {
    assert.equal(roomFromLocation('?room='), SYSTEM_ROOM_HANDLE);
  });

  it('reads its own parameter and ignores the neighbours', () => {
    assert.equal(roomFromLocation('?room=first&room=second'), 'first');
    assert.equal(roomFromLocation('?other=1&room=second'), 'second');
  });
});
