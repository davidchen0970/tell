import { PASSWORD_MIN_LENGTH, SYSTEM_ROOM_HANDLE } from '../../shared/protocol';
import type { AccountRole, RoomVisibility } from '../../shared/protocol';
import { countChars, parseNickname, parseRoomName } from '../../shared/validate';

export type RoomRole = 'owner' | 'member' | null;

export interface RoomCard {
  handle: string;
  name: string;
  visibility: string;
  members: number;
  active: boolean;
  role: RoomRole;
  pendingInvites: string[] | null;
}

export type HomeStage = 'signing-in' | 'setting-password' | 'naming' | 'rooms' | 'loading';

export type RoomAction = 'enter' | 'leave' | 'deactivate' | 'reactivate' | 'rename' | 'invites';

export type PasswordDraftState = 'empty' | 'typing' | 'mismatch' | 'short' | 'ready';

export function passwordDraftState(draft: string, twice: string): PasswordDraftState {
  if (draft.length === 0 && twice.length === 0) {
    return 'empty';
  }
  if (twice.length === 0) {
    return 'typing';
  }
  if (draft !== twice) {
    return 'mismatch';
  }
  return countChars(draft) < PASSWORD_MIN_LENGTH ? 'short' : 'ready';
}

export interface SessionFacts {
  loading: boolean;
  verified: boolean;
  passwordSet: boolean;
  nickname: string | null;
}

export function homeStage(facts: SessionFacts): HomeStage {
  if (facts.loading) {
    return 'loading';
  }
  if (!facts.verified) {
    return 'signing-in';
  }
  if (!facts.passwordSet) {
    return 'setting-password';
  }
  return facts.nickname === null || facts.nickname.length === 0 ? 'naming' : 'rooms';
}

export function isAdmitted(facts: SessionFacts): facts is SessionFacts & { nickname: string } {
  return homeStage(facts) === 'rooms';
}

export type PendingRoomPlan = 'none' | 'store' | 'release' | 'clear';

export function pendingRoomPlan(input: {
  loading: boolean;
  admitted: boolean;
  requested: string | null;
  stored: string | null;
}): PendingRoomPlan {
  if (input.loading) {
    return 'none';
  }
  if (!input.admitted) {
    return input.requested === null ? 'none' : 'store';
  }
  if (input.stored === null) {
    return 'none';
  }
  return input.requested === null ? 'release' : 'clear';
}

export function roomActions(room: RoomCard): RoomAction[] {
  if (!room.active) {
    return room.role === 'owner' ? ['reactivate', 'rename', 'invites'] : [];
  }
  if (room.role === 'owner') {
    return ['enter', 'deactivate', 'rename', 'invites'];
  }
  return room.role === 'member' ? ['enter', 'leave'] : ['enter'];
}

export function isSystemRoom(handle: string): boolean {
  return handle === SYSTEM_ROOM_HANDLE;
}

export function roomUrl(handle: string, pathname = pathnameOf()): string {
  const query = new URLSearchParams({ room: handle });
  return `${pathname}?${query.toString()}`;
}

export function homeUrl(pathname = pathnameOf()): string {
  return pathname;
}

function pathnameOf(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname;
}

export function handleFromSearch(search: string): string | null {
  const handle = new URLSearchParams(search).get('room');
  return handle === null || handle.length === 0 ? null : handle;
}

export interface RoomListBody {
  public?: unknown;
  mine?: unknown;
}

function cardOf(value: unknown): RoomCard | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (typeof record['handle'] !== 'string' || typeof record['name'] !== 'string') {
    return null;
  }
  const invites = Array.isArray(record['pendingInvites'])
    ? record['pendingInvites'].filter((entry): entry is string => typeof entry === 'string')
    : null;
  return {
    handle: record['handle'],
    name: record['name'],
    visibility: typeof record['visibility'] === 'string' ? record['visibility'] : 'link',
    members: typeof record['members'] === 'number' ? record['members'] : 0,
    active: record['active'] !== false,
    role: record['role'] === 'owner' || record['role'] === 'member' ? record['role'] : null,
    pendingInvites: invites,
  };
}

function cardsOf(value: unknown): RoomCard[] {
  return Array.isArray(value)
    ? value.map(cardOf).filter((card): card is RoomCard => card !== null)
    : [];
}

export interface RoomLists {
  public: RoomCard[];
  mine: RoomCard[];
}

export function parseRoomLists(body: unknown): RoomLists {
  const record = (typeof body === 'object' && body !== null ? body : {}) as RoomListBody;
  return { public: cardsOf(record.public), mine: cardsOf(record.mine) };
}

export function roomLabel(room: RoomCard): string {
  if (!room.active) {
    return '已停用';
  }
  if (room.role === 'owner') {
    return '我是房東';
  }
  return room.visibility === 'public' ? '公開' : room.visibility === 'invite' ? '受邀制' : '不列榜';
}

export interface AccountLine {
  nickname: string | null;
  role: AccountRole;
}

export interface PasswordFacts {
  draft: string;
  twice: string;
  verdict: PasswordDraftState;
  length: number;
}

export interface NameFacts {
  value: string;
  normalized: string;
  ok: boolean;
  length: number;
}

export interface CreateFacts {
  name: string;
  normalized: string;
  ok: boolean;
  touched: boolean;
  visibility: RoomVisibility;
}

export interface JoinFacts {
  handle: string;
  trimmed: string;
}

export interface RoomsFacts {
  mine: RoomCard[];
  publicRooms: RoomCard[];
  create: CreateFacts;
  join: JoinFacts;
}

export interface PageFrame {
  account: AccountLine | null;
  error: string | null;
}

export type HomeBody =
  | { kind: 'signing-in' }
  | { kind: 'setting-password'; password: PasswordFacts }
  | { kind: 'naming'; name: NameFacts }
  | { kind: 'rooms'; rooms: RoomsFacts };

export type HomeView = { kind: 'loading' } | { kind: 'page'; frame: PageFrame; body: HomeBody };

export interface DraftFacts {
  nickname: string;
  password: string;
  passwordTwice: string;
  createName: string;
  createVisibility: RoomVisibility;
  joinHandle: string;
}

export function buildHomeView(input: {
  session: SessionFacts & { role: AccountRole };
  error: string | null;
  drafts: DraftFacts;
  lists: RoomLists;
}): HomeView {
  const stage = homeStage(input.session);
  if (stage === 'loading') {
    return { kind: 'loading' };
  }

  const frame: PageFrame = {
    account: input.session.verified ? { nickname: input.session.nickname, role: input.session.role } : null,
    error: input.error,
  };

  if (stage === 'signing-in') {
    return { kind: 'page', frame, body: { kind: 'signing-in' } };
  }

  if (stage === 'setting-password') {
    return {
      kind: 'page',
      frame,
      body: {
        kind: 'setting-password',
        password: {
          draft: input.drafts.password,
          twice: input.drafts.passwordTwice,
          verdict: passwordDraftState(input.drafts.password, input.drafts.passwordTwice),
          length: countChars(input.drafts.password),
        },
      },
    };
  }

  if (stage === 'naming') {
    const checked = parseNickname(input.drafts.nickname);
    return {
      kind: 'page',
      frame,
      body: {
        kind: 'naming',
        name: {
          value: input.drafts.nickname,
          normalized: checked.ok ? checked.value : '',
          ok: checked.ok,
          length: countChars(input.drafts.nickname),
        },
      },
    };
  }

  const checkedCreate = parseRoomName(input.drafts.createName);
  return {
    kind: 'page',
    frame,
    body: {
      kind: 'rooms',
      rooms: {
        mine: input.lists.mine,
        publicRooms: input.lists.public,
        create: {
          name: input.drafts.createName,
          normalized: checkedCreate.ok ? checkedCreate.value : '',
          ok: checkedCreate.ok,
          touched: input.drafts.createName.length > 0,
          visibility: input.drafts.createVisibility,
        },
        join: { handle: input.drafts.joinHandle, trimmed: input.drafts.joinHandle.trim() },
      },
    },
  };
}
