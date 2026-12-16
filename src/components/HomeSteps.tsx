import { useState } from 'react';
import {
  NAME_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  ROOM_NAME_MAX_LENGTH,
  ROOM_VISIBILITIES,
} from '../../shared/protocol';
import type { RoomVisibility } from '../../shared/protocol';
import { parseRoomName } from '../../shared/validate';
import { reasonLabel } from '../lib/rooms-api';
import { roomActions, roomLabel, roomUrl } from '../lib/home';
import type { CreateFacts, HomeView, JoinFacts, NameFacts, PasswordFacts, RoomCard, RoomsFacts } from '../lib/home';
import { roomsApi } from '../lib/rooms-api';
import { PageShell } from './PageShell';
import { SignIn } from './SignIn';

const VISIBILITY_TEXT: Record<string, string> = {
  public: '公開：列在清單上，登入者都能進',
  link: '不列榜：拿到識別符的人才進得來',
  invite: '受邀制：只有名單上的人進得來',
};

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500';
const labelClass = 'block text-xs text-zinc-400';
const smallClass =
  'rounded-lg border border-zinc-700 px-2.5 py-1.5 text-xs text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass =
  'rounded-lg bg-violet-600 px-3 py-1.5 text-xs font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700';
const cardClass = 'rounded-xl border border-zinc-800 bg-zinc-900 p-5 shadow-lg';
const wideClass = `${primaryClass} mt-4 w-full rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-zinc-700`;

export interface HomeActions {
  onSignedIn: () => void;
  onPasswordDraft: (value: string) => void;
  onPasswordTwice: (value: string) => void;
  onPasswordSubmit: (draft: string) => void;
  onNameChange: (value: string) => void;
  onNameSubmit: (name: string) => void;
  onCreateChange: (value: string) => void;
  onVisibilityChange: (mode: RoomVisibility) => void;
  onCreateSubmit: (name: string, visibility: RoomVisibility) => void;
  onJoinChange: (value: string) => void;
  onDismissError: () => void;
  onRoomsChanged: () => void;
  onRoomError: (message: string) => void;
}

export function RoomRow({ room, onChanged, onError }: { room: RoomCard; onChanged: () => void; onError: (message: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(room.name);
  const [invitee, setInvitee] = useState('');

  async function run(action: () => Promise<{ ok: boolean; reason: string | null }>): Promise<void> {
    setBusy(true);
    const reply = await action();
    setBusy(false);
    if (!reply.ok) {
      onError(reasonLabel(reply.reason));
      return;
    }
    onChanged();
  }

  const actions = roomActions(room);
  const checkedName = parseRoomName(draftName);

  return (
    <li className="rounded-lg border border-zinc-800 bg-zinc-950 p-4">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-sm font-medium text-zinc-100">{room.name}</span>
        <span className="text-xs text-zinc-500">{roomLabel(room)}</span>
        <span className="text-xs text-zinc-500">{String(room.members)} 人</span>
        <code className="text-[11px] text-zinc-600">{room.handle}</code>
      </div>

      {actions.includes('enter') && (
        <a href={roomUrl(room.handle)} className={`${primaryClass} mt-3 inline-block`}>
          進入
        </a>
      )}
      {actions.includes('leave') && (
        <button type="button" disabled={busy} onClick={() => void run(() => roomsApi.leave(room.handle))} className={`${smallClass} mt-3 ml-2`}>
          離開
        </button>
      )}
      {actions.includes('deactivate') && (
        <button type="button" disabled={busy} onClick={() => void run(() => roomsApi.deactivate(room.handle))} className={`${smallClass} mt-3 ml-2`}>
          停用（資料保留）
        </button>
      )}
      {actions.includes('reactivate') && (
        <button type="button" disabled={busy} onClick={() => void run(() => roomsApi.reactivate(room.handle))} className={`${smallClass} mt-3 ml-2`}>
          重新啟用
        </button>
      )}
      {actions.includes('rename') && (
        <button type="button" onClick={() => setRenaming((current) => !current)} className={`${smallClass} mt-3 ml-2`}>
          改名
        </button>
      )}

      {renaming && (
        <div className="mt-3 flex items-end gap-2">
          <div className="flex-1">
            <label className={labelClass} htmlFor={`rename-${room.handle}`}>
              新名稱
            </label>
            <input
              id={`rename-${room.handle}`}
              value={draftName}
              onChange={(event) => setDraftName(event.target.value)}
              className={inputClass}
            />
          </div>
          <button
            type="button"
            disabled={!checkedName.ok || busy}
            onClick={() => void run(async () => {
              const done = await roomsApi.rename(room.handle, checkedName.ok ? checkedName.value : draftName);
              if (done.ok) {
                setRenaming(false);
              }
              return done;
            })}
            className={primaryClass}
          >
            存新名稱
          </button>
        </div>
      )}

      {actions.includes('invites') && room.pendingInvites !== null && (
        <div className="mt-4 border-t border-zinc-800 pt-3">
          <p className="text-xs text-zinc-500">
            {room.pendingInvites.length === 0 ? '目前沒有等中的邀請' : `等中的邀請：${room.pendingInvites.join('、')}`}
          </p>
          <div className="mt-2 flex items-end gap-2">
            <div className="flex-1">
              <label className={labelClass} htmlFor={`invite-${room.handle}`}>
                邀請信箱
              </label>
              <input
                id={`invite-${room.handle}`}
                value={invitee}
                onChange={(event) => setInvitee(event.target.value)}
                placeholder="name@example.com"
                className={inputClass}
              />
            </div>
            <button
              type="button"
              disabled={busy || invitee.trim().length === 0}
              onClick={() => void run(async () => {
                const done = await roomsApi.invite(room.handle, invitee.trim());
                if (done.ok) {
                  setInvitee('');
                }
                return done;
              })}
              className={primaryClass}
            >
              邀請
            </button>
            <button
              type="button"
              disabled={busy || invitee.trim().length === 0}
              onClick={() => void run(() => roomsApi.uninvite(room.handle, invitee.trim()))}
              className={smallClass}
            >
              撤銷
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

export function PasswordStep({ password, onDraft, onTwice, onSubmit }: {
  password: PasswordFacts;
  onDraft: (value: string) => void;
  onTwice: (value: string) => void;
  onSubmit: (draft: string) => void;
}) {
  return (
    <section className={cardClass}>
      <h2 className="text-lg font-semibold">設定密碼</h2>
      <p className="mt-1 text-sm text-zinc-400">
        驗證碼是用來啟用帳號的。設好密碼之後，日常就用密碼登入；還沒設密碼的帳號進不了任何房間。
      </p>
      <label className={`${labelClass} mt-4`} htmlFor="new-password">
        新密碼
      </label>
      <input
        id="new-password"
        type="password"
        autoFocus
        value={password.draft}
        onChange={(event) => onDraft(event.target.value)}
        className={inputClass}
      />
      <label className={`${labelClass} mt-3`} htmlFor="new-password-twice">
        再輸入 1 次
      </label>
      <input
        id="new-password-twice"
        type="password"
        value={password.twice}
        onChange={(event) => onTwice(event.target.value)}
        className={inputClass}
      />
      <p className="mt-2 text-xs text-zinc-500">
        {password.verdict === 'mismatch'
          ? '2 次輸入的密碼不一樣'
          : password.verdict === 'empty'
            ? ''
            : `長度 ${String(password.length)}，至少 ${String(PASSWORD_MIN_LENGTH)} 個字元`}
      </p>
      <button
        type="button"
        disabled={password.verdict !== 'ready'}
        onClick={() => onSubmit(password.draft)}
        className={wideClass}
      >
        設定密碼並繼續
      </button>
    </section>
  );
}

export function NameStep({ name, onChange, onSubmit }: {
  name: NameFacts;
  onChange: (value: string) => void;
  onSubmit: (name: string) => void;
}) {
  return (
    <section className={cardClass}>
      <h2 className="text-lg font-semibold">取 1 個名字</h2>
      <p className="mt-1 text-sm text-zinc-400">
        名字屬於這個帳號，換瀏覽器也是同 1 個；之後在房間裡顯示的就是它。
      </p>
      <label className={`${labelClass} mt-4`} htmlFor="account-nickname">
        名字
      </label>
      <input
        id="account-nickname"
        autoFocus
        value={name.value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="例如：小明"
        className={inputClass}
      />
      <div className="mt-1 flex justify-between text-xs text-zinc-500">
        <span>{name.ok ? '' : '名字不能只由空白或隱藏字元組成'}</span>
        <span>
          {String(name.length)} / {String(NAME_MAX_LENGTH)}
        </span>
      </div>
      <button
        type="button"
        disabled={!name.ok}
        onClick={() => onSubmit(name.normalized)}
        className={wideClass}
      >
        保存並繼續
      </button>
    </section>
  );
}

function CreatePanel({ create, onChange, onVisibility, onSubmit }: {
  create: CreateFacts;
  onChange: (value: string) => void;
  onVisibility: (mode: RoomVisibility) => void;
  onSubmit: (name: string, visibility: RoomVisibility) => void;
}) {
  return (
    <section className={cardClass}>
      <h2 className="text-lg font-semibold">建立房間</h2>
      <label className={`${labelClass} mt-4`} htmlFor="create-name">
        名稱
      </label>
      <input
        id="create-name"
        value={create.name}
        onChange={(event) => onChange(event.target.value)}
        placeholder={`最多 ${String(ROOM_NAME_MAX_LENGTH)} 個字`}
        className={inputClass}
      />
      <div className="mt-1 text-xs text-zinc-500">
        {create.ok || !create.touched ? '' : '名稱超過長度上限，或只有空白字元'}
      </div>

      <fieldset className="mt-4">
        <legend className={labelClass}>准入方式</legend>
        <div className="mt-2 space-y-2">
          {ROOM_VISIBILITIES.map((mode) => (
            <label key={mode} className="flex items-start gap-2 text-xs text-zinc-300">
              <input
                type="radio"
                name="visibility"
                checked={create.visibility === mode}
                onChange={() => onVisibility(mode)}
                className="mt-0.5"
              />
              <span>{VISIBILITY_TEXT[mode]}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <button
        type="button"
        disabled={!create.ok}
        onClick={() => onSubmit(create.normalized, create.visibility)}
        className={`${primaryClass} mt-4`}
      >
        建立
      </button>
    </section>
  );
}

function JoinPanel({ join, onChange }: { join: JoinFacts; onChange: (value: string) => void }) {
  return (
    <section className={cardClass}>
      <h2 className="text-lg font-semibold">用識別符進入</h2>
      <p className="mt-1 text-xs text-zinc-500">拿到的連結或識別符是這種格式：8~11 個英數字。</p>
      <label className={`${labelClass} mt-4`} htmlFor="join-handle">
        房間識別符
      </label>
      <input id="join-handle" value={join.handle} onChange={(event) => onChange(event.target.value)} className={inputClass} />
      {/*
        沒有輸入時給的是 1 個真的停用按鈕，不是 1 個把 href 留空、再用樣式假裝不能按的連結。後者在
        無障礙樹裡沒有「停用」這 1 個狀態，鍵盤操作者也照常停得上去。
      */}
      {join.trimmed.length === 0 ? (
        <button type="button" disabled className={`${primaryClass} mt-4 w-full`}>
          進入
        </button>
      ) : (
        <a href={roomUrl(join.trimmed)} className={`${primaryClass} mt-4 inline-block`}>
          進入
        </a>
      )}
    </section>
  );
}

export function RoomsPanel({ rooms, onChanged, onError, onCreateChange, onVisibility, onCreateSubmit, onJoinChange }: {
  rooms: RoomsFacts;
  onChanged: () => void;
  onError: (message: string) => void;
  onCreateChange: (value: string) => void;
  onVisibility: (mode: RoomVisibility) => void;
  onCreateSubmit: (name: string, visibility: RoomVisibility) => void;
  onJoinChange: (value: string) => void;
}) {
  return (
    <>
      <section className={cardClass}>
        <h2 className="text-lg font-semibold">我的房間</h2>
        {rooms.mine.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">還沒有房間。下面建 1 個，或從公開房間清單裡進 1 個。</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {rooms.mine.map((room) => (
              <RoomRow key={room.handle} room={room} onChanged={onChanged} onError={onError} />
            ))}
          </ul>
        )}
      </section>

      <section className={cardClass}>
        <h2 className="text-lg font-semibold">公開房間</h2>
        <p className="mt-1 text-xs text-zinc-500">按人數由多到少排，還沒人進過的會排在後面。</p>
        {rooms.publicRooms.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-500">目前沒有公開房間。</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {rooms.publicRooms.map((room) => (
              <RoomRow key={room.handle} room={room} onChanged={onChanged} onError={onError} />
            ))}
          </ul>
        )}
      </section>

      <CreatePanel
        create={rooms.create}
        onChange={onCreateChange}
        onVisibility={onVisibility}
        onSubmit={onCreateSubmit}
      />

      <JoinPanel join={rooms.join} onChange={onJoinChange} />

      <p className="text-xs text-zinc-600">
        離開房間：在我的房間清單按「離開」。房東不能離開自己的房間，要關請用「停用」，資料會保留。
      </p>
    </>
  );
}

export function HomeScreen({ view, actions }: { view: HomeView; actions: HomeActions }) {
  if (view.kind === 'loading') {
    return <p className="h-full bg-zinc-950 p-8 text-sm text-zinc-500">讀取中…</p>;
  }

  const { frame, body } = view;

  return (
    <PageShell>
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">tell</h1>
        <p className="mt-1 text-sm text-zinc-400">
          {frame.account === null
            ? '房間要先登入才看得到'
            : `已登入：${frame.account.nickname ?? '尚未取名'}${frame.account.role === 'admin' ? '（管理者）' : ''}`}
        </p>
      </header>

      {frame.error !== null && (
        <p className="rounded-lg border border-rose-900 bg-rose-950 px-4 py-2 text-sm text-rose-200">
          {frame.error}
          <button type="button" onClick={actions.onDismissError} className="ml-3 text-xs underline-offset-2 hover:underline">
            收下
          </button>
        </p>
      )}

      {body.kind === 'signing-in' && (
        <SignIn
          onSignedIn={actions.onSignedIn}
        />
      )}
      {body.kind === 'setting-password' && (
        <PasswordStep
          password={body.password}
          onDraft={actions.onPasswordDraft}
          onTwice={actions.onPasswordTwice}
          onSubmit={actions.onPasswordSubmit}
        />
      )}
      {body.kind === 'naming' && (
        <NameStep
          name={body.name}
          onChange={actions.onNameChange}
          onSubmit={actions.onNameSubmit}
        />
      )}
      {body.kind === 'rooms' && (
        <RoomsPanel
          rooms={body.rooms}
          onChanged={actions.onRoomsChanged}
          onError={actions.onRoomError}
          onCreateChange={actions.onCreateChange}
          onVisibility={actions.onVisibilityChange}
          onCreateSubmit={actions.onCreateSubmit}
          onJoinChange={actions.onJoinChange}
        />
      )}
    </PageShell>
  );
}
