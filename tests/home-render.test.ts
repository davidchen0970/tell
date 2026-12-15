import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { Home } from '../src/components/Home.tsx';
import { RoomRow } from '../src/components/HomeSteps.tsx';
import { roomUrl } from '../src/lib/home.ts';
import type { RoomCard } from '../src/lib/home.ts';
import { SignIn } from '../src/components/SignIn.tsx';

function card(overrides: Partial<RoomCard> = {}): RoomCard {
  return {
    handle: 'abcDEF12345',
    name: '產品討論',
    visibility: 'public',
    members: 3,
    active: true,
    role: null,
    pendingInvites: null,
    ...overrides,
  };
}

describe('the home page renders without a browser', () => {
  it('shows a loading line first, because a flash of the sign-in page is a lie about the session', () => {
    const html = renderToString(createElement(Home));
    assert.match(html, /讀取中/);
  });

  it('asks for signing in, and says why the room list is not there yet', () => {
    const html = renderToString(createElement(SignIn, { onSignedIn: () => undefined }));
    assert.match(html, /先登入/);
    assert.match(html, /房間清單屬於帳號/);
    assert.match(html, /用驗證碼登入/);
  });

  it('builds a room address that the router can read back', () => {
    const href = roomUrl('abcDEF12345', '/');
    assert.equal(href, '/?room=abcDEF12345');
  });

  it('renders every owner affordance and no member-only one', () => {
    const owner = card({ role: 'owner', pendingInvites: ['x@corp.example'] });
    const member = card({ role: 'member' });

    const ownerHtml = renderToString(createElement(RoomRowForTest, { room: owner }));
    assert.match(ownerHtml, /停用（資料保留）/);
    assert.match(ownerHtml, /改名/);
    assert.match(ownerHtml, /x@corp\.example/);
    assert.doesNotMatch(ownerHtml, /離開/);

    const memberHtml = renderToString(createElement(RoomRowForTest, { room: member }));
    assert.match(memberHtml, /離開/);
    assert.doesNotMatch(memberHtml, /停用/);
  });

  it('offers a person no action on a room that is down, but still tells them it is down', () => {
    const stranger = renderToString(createElement(RoomRowForTest, { room: card({ active: false }) }));
    assert.match(stranger, /已停用/, 'the row is shown so the state is visible');
    assert.equal(stranger.includes('<button'), false, 'a stranger has nothing to do with a deactivated room');
    assert.equal(stranger.includes('href="/?room='), false, 'and no way in either');

    const owner = renderToString(createElement(RoomRowForTest, { room: card({ active: false, role: 'owner' }) }));
    assert.match(owner, /重新啟用/);
    assert.doesNotMatch(owner, /進入</, 'a down room is not offered as a place to enter');
  });
});

function RoomRowForTest({ room }: { room: RoomCard }) {
  return createElement(RoomRow, { room, onChanged: () => undefined, onError: () => undefined });
}
