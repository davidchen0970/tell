import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderToString } from 'react-dom/server';
import { createElement } from 'react';
import { Home } from '../src/components/Home.tsx';
import { HomeScreen, RoomRow } from '../src/components/HomeSteps.tsx';
import type { HomeActions } from '../src/components/HomeSteps.tsx';
import { buildHomeView, roomUrl } from '../src/lib/home.ts';
import type { HomeView, RoomCard, SessionFacts } from '../src/lib/home.ts';
import type { AccountRole } from '../shared/protocol';
import { SignIn } from '../src/components/SignIn.tsx';
import { SessionProvider } from '../src/hooks/useSession.ts';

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
    // Home reads the session from the shared provider, so this is also the case that pins what the
    // provider's 1st paint is: an answer that has not arrived yet, not "signed out".
    const html = renderToString(createElement(SessionProvider, null, createElement(Home)));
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

const signedIn: SessionFacts & { role: AccountRole } = {
  loading: false,
  verified: true,
  passwordSet: true,
  nickname: '小安',
  role: 'member',
};

const noDrafts = {
  nickname: '',
  password: '',
  passwordTwice: '',
  createName: '',
  createVisibility: 'public' as const,
  joinHandle: '',
};

const noRooms = { public: [], mine: [] };

const noActions: HomeActions = {
  onSignedIn: () => undefined,
  onPasswordDraft: () => undefined,
  onPasswordTwice: () => undefined,
  onPasswordSubmit: () => undefined,
  onNameChange: () => undefined,
  onNameSubmit: () => undefined,
  onCreateChange: () => undefined,
  onVisibilityChange: () => undefined,
  onCreateSubmit: () => undefined,
  onJoinChange: () => undefined,
  onDismissError: () => undefined,
  onRoomsChanged: () => undefined,
  onRoomError: () => undefined,
};

function viewFor(session: Partial<typeof signedIn> = {}, input: {
  error?: string | null;
  drafts?: Partial<typeof noDrafts>;
  lists?: { public: RoomCard[]; mine: RoomCard[] };
} = {}): HomeView {
  return buildHomeView({
    session: { ...signedIn, ...session },
    error: input.error ?? null,
    drafts: { ...noDrafts, ...(input.drafts ?? {}) },
    lists: input.lists ?? noRooms,
  });
}

function page(view: HomeView): string {
  return renderToString(createElement(HomeScreen, { view, actions: noActions }));
}

describe('what each stage of the first page puts on screen', () => {
  it('shows a person who owes a password a form, not a failure', () => {
    const html = page(viewFor({ passwordSet: false }));

    assert.match(html, /設定密碼/);
    assert.match(html, /type="password"/);
    assert.equal(html.includes('我的房間'), false, 'a room list the server will not open is bait');
    assert.equal(html.includes('rose-'), false, 'owing a password is a step, not an error to dismiss');
  });

  it('asks for the password before the name, and never for both at once', () => {
    const html = page(viewFor({ passwordSet: false, nickname: null }));

    assert.match(html, /設定密碼/);
    assert.equal(html.includes('取 1 個名字'), false, 'the 2 steps would compete for the same screen');
  });

  it('shows the naming stage without any room furniture', () => {
    const html = page(viewFor({ nickname: null }));

    assert.match(html, /取 1 個名字/);
    assert.equal(html.includes('我的房間'), false);
    assert.equal(html.includes('建立房間'), false);
  });

  it('says what to do next when both lists are empty', () => {
    const html = page(viewFor());

    assert.match(html, /還沒有房間。下面建 1 個，或從公開房間清單裡進 1 個。/);
    assert.match(html, /目前沒有公開房間。/);
  });

  it('carries a failure sentence and the way to put it away', () => {
    const html = page(viewFor({}, { error: '連不到伺服端，確認它是否在跑' }));

    assert.match(html, /連不到伺服端，確認它是否在跑/);
    assert.match(html, /收下/);
  });

  it('labels the account line with only what is known about the account', () => {
    assert.match(page(viewFor()), /已登入：小安/);
    assert.match(page(viewFor({ role: 'admin' })), /（管理者）/);
    assert.match(page(viewFor({ passwordSet: false, nickname: null })), /尚未取名/);
    assert.match(page(viewFor({ verified: false, passwordSet: false, nickname: null })), /房間要先登入才看得到/);
  });

  it('waits for both password entries before offering to send them', () => {
    const typing = page(viewFor({ passwordSet: false }, {
      drafts: { password: 'correct-horse-1', passwordTwice: '' },
    }));
    assert.match(typing, /disabled=""/, 'an empty 2nd field is not a passable form');
    assert.equal(typing.includes('2 次輸入的密碼不一樣'), false,
      'the page must not claim a mismatch in a field nobody has typed into yet');
    assert.match(typing, /長度 15，至少 10 個字元/);

    const disagreeing = page(viewFor({ passwordSet: false }, {
      drafts: { password: 'correct-horse-1', passwordTwice: 'correct-horse-2' },
    }));
    assert.match(disagreeing, /2 次輸入的密碼不一樣/);

    const ready = page(viewFor({ passwordSet: false }, {
      drafts: { password: 'correct-horse-1', passwordTwice: 'correct-horse-1' },
    }));
    assert.equal(ready.includes('disabled=""'), false);
  });

  it('offers the sign-in page and nothing else to a person without a session', () => {
    const html = page(viewFor({ verified: false, passwordSet: false, nickname: null }));

    assert.match(html, /先登入/);
    assert.equal(html.includes('設定密碼'), false);
  });

  it('renders nothing but the waiting line while the session is unknown', () => {
    const html = page(viewFor({ loading: true }));

    assert.match(html, /讀取中/);
    assert.equal(html.includes('<main'), false, 'the page around a waiting line would be a page asserting a session it does not have');
  });

  it('paints the whole page, not just the cards on it', () => {
    const html = page(viewFor({ passwordSet: false }));

    assert.match(html, /<main class="[^"]*bg-zinc-950/, 'near white text over the browser default white is unreadable');
    assert.match(html, /<main class="[^"]*h-full/, 'the paint has to reach the bottom of the viewport, not stop at the last card');
  });
});
