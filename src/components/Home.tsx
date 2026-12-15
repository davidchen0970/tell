import { useCallback, useEffect, useState } from 'react';
import { NAME_MAX_LENGTH, PASSWORD_MIN_LENGTH, ROOM_NAME_MAX_LENGTH, ROOM_VISIBILITIES } from '../../shared/protocol';
import type { RoomVisibility } from '../../shared/protocol';
import { countChars, parseNickname, parseRoomName } from '../../shared/validate';
import { useSession } from '../hooks/useSession';
import { accountReasonLabel, saveNickname, setPassword } from '../lib/account-api';
import { homeStage, isAdmitted, parseRoomLists, passwordDraftState, roomActions, roomLabel, roomUrl } from '../lib/home';
import { reasonLabel } from '../lib/rooms-api';
import type { RoomCard } from '../lib/home';
import { roomsApi } from '../lib/rooms-api';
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

export function Home() {
  const session = useSession(true);
  const [publicRooms, setPublicRooms] = useState<RoomCard[]>([]);
  const [myRooms, setMyRooms] = useState<RoomCard[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  const [passwordDraft, setPasswordDraft] = useState('');
  const [passwordTwice, setPasswordTwice] = useState('');
  const draftState = passwordDraftState(passwordDraft, passwordTwice);
  const [createName, setCreateName] = useState('');
  const [createVisibility, setCreateVisibility] = useState<RoomVisibility>('public');
  const [joinHandle, setJoinHandle] = useState('');

  const reload = useCallback(() => {
    void roomsApi.list().then((reply) => {
      if (!reply.ok) {
        setError(reasonLabel(reply.reason));
        return;
      }
      const lists = parseRoomLists(reply.body);
      setPublicRooms(lists.public);
      setMyRooms(lists.mine);
    });
  }, []);

  const admitted = isAdmitted(session);

  useEffect(() => {
    if (admitted) {
      reload();
    }
  }, [admitted, reload]);

  if (session.loading) {
    return <p className="p-8 text-sm text-zinc-500">讀取中…</p>;
  }

  const stage = homeStage(session);

  const checkedName = parseNickname(nameDraft);
  const checkedCreate = parseRoomName(createName);

  return (
    <main className="mx-auto w-full max-w-2xl space-y-6 p-6 text-zinc-100">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">tell</h1>
        <p className="mt-1 text-sm text-zinc-400">
          {session.verified ? `已登入：${session.nickname ?? '尚未取名'}${session.role === 'admin' ? '（管理者）' : ''}` : '房間要先登入才看得到'}
        </p>
      </header>

      {error !== null && (
        <p className="rounded-lg border border-rose-900 bg-rose-950 px-4 py-2 text-sm text-rose-200">
          {error}
          <button type="button" onClick={() => setError(null)} className="ml-3 text-xs underline-offset-2 hover:underline">
            收下
          </button>
        </p>
      )}

      {stage === 'signing-in' ? (
        <SignIn
          onSignedIn={() => {
            session.refresh();
          }}
        />
      ) : stage === 'setting-password' ? (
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
            value={passwordDraft}
            onChange={(event) => setPasswordDraft(event.target.value)}
            className={inputClass}
          />
          <label className={`${labelClass} mt-3`} htmlFor="new-password-twice">
            再輸入 1 次
          </label>
          <input
            id="new-password-twice"
            type="password"
            value={passwordTwice}
            onChange={(event) => setPasswordTwice(event.target.value)}
            className={inputClass}
          />
          <p className="mt-2 text-xs text-zinc-500">
            {draftState === 'mismatch'
              ? '2 次輸入的密碼不一樣'
              : draftState === 'empty'
                ? ''
                : `長度 ${String(countChars(passwordDraft))}，至少 ${String(PASSWORD_MIN_LENGTH)} 個字元`}
          </p>
          <button
            type="button"
            disabled={draftState !== 'ready'}
            onClick={() => {
              void setPassword(passwordDraft).then((done) => {
                if (!done.ok) {
                  setError(accountReasonLabel(done.reason));
                  return;
                }
                session.refresh();
              });
            }}
            className={`${primaryClass} mt-4 w-full rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-zinc-700`}
          >
            設定密碼並繼續
          </button>
        </section>
      ) : stage === 'naming' ? (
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
            value={nameDraft}
            onChange={(event) => setNameDraft(event.target.value)}
            placeholder="例如：小明"
            className={inputClass}
          />
          <div className="mt-1 flex justify-between text-xs text-zinc-500">
            <span>{checkedName.ok ? '' : '名字不能只由空白或隱藏字元組成'}</span>
            <span>
              {String(countChars(nameDraft))} / {String(NAME_MAX_LENGTH)}
            </span>
          </div>
          <button
            type="button"
            disabled={!checkedName.ok}
            onClick={() => {
              void (checkedName.ok
                ? saveNickname(checkedName.value).then((done) => {
                    if (!done.ok) {
                      setError(accountReasonLabel(done.reason));
                      return;
                    }
                    session.refresh();
                  })
                : undefined);
            }}
            className={`${primaryClass} mt-4 w-full rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white disabled:cursor-not-allowed disabled:bg-zinc-700`}
          >
            保存並繼續
          </button>
        </section>
      ) : (
        <>
          <section className={cardClass}>
            <h2 className="text-lg font-semibold">我的房間</h2>
            {myRooms.length === 0 ? (
              <p className="mt-2 text-sm text-zinc-500">還沒有房間。下面建 1 個，或從公開房間清單裡進 1 個。</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {myRooms.map((room) => (
                  <RoomRow key={room.handle} room={room} onChanged={reload} onError={setError} />
                ))}
              </ul>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-lg font-semibold">公開房間</h2>
            <p className="mt-1 text-xs text-zinc-500">按人數由多到少排，還沒人進過的會排在後面。</p>
            {publicRooms.length === 0 ? (
              <p className="mt-2 text-sm text-zinc-500">目前沒有公開房間。</p>
            ) : (
              <ul className="mt-3 space-y-3">
                {publicRooms.map((room) => (
                  <RoomRow key={room.handle} room={room} onChanged={reload} onError={setError} />
                ))}
              </ul>
            )}
          </section>

          <section className={cardClass}>
            <h2 className="text-lg font-semibold">建立房間</h2>
            <label className={`${labelClass} mt-4`} htmlFor="create-name">
              名稱
            </label>
            <input
              id="create-name"
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              placeholder={`最多 ${String(ROOM_NAME_MAX_LENGTH)} 個字`}
              className={inputClass}
            />
            <div className="mt-1 text-xs text-zinc-500">
              {checkedCreate.ok || createName.length === 0 ? '' : '名稱超過長度上限，或只有空白字元'}
            </div>

            <fieldset className="mt-4">
              <legend className={labelClass}>准入方式</legend>
              <div className="mt-2 space-y-2">
                {ROOM_VISIBILITIES.map((mode) => (
                  <label key={mode} className="flex items-start gap-2 text-xs text-zinc-300">
                    <input
                      type="radio"
                      name="visibility"
                      checked={createVisibility === mode}
                      onChange={() => setCreateVisibility(mode)}
                      className="mt-0.5"
                    />
                    <span>{VISIBILITY_TEXT[mode]}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            <button
              type="button"
              disabled={!checkedCreate.ok}
              onClick={() => {
                void roomsApi.create(checkedCreate.ok ? checkedCreate.value : createName, createVisibility).then((reply) => {
                  if (!reply.ok) {
                    setError(reasonLabel(reply.reason));
                    return;
                  }
                  setCreateName('');
                  reload();
                });
              }}
              className={`${primaryClass} mt-4`}
            >
              建立
            </button>
          </section>

          <section className={cardClass}>
            <h2 className="text-lg font-semibold">用識別符進入</h2>
            <p className="mt-1 text-xs text-zinc-500">拿到的連結或識別符是這種格式：8~11 個英數字。</p>
            <label className={`${labelClass} mt-4`} htmlFor="join-handle">
              房間識別符
            </label>
            <input id="join-handle" value={joinHandle} onChange={(event) => setJoinHandle(event.target.value)} className={inputClass} />
            <a
              href={joinHandle.trim().length === 0 ? undefined : roomUrl(joinHandle.trim())}
              className={joinHandle.trim().length === 0 ? `${primaryClass} mt-4 inline-block pointer-events-none opacity-50` : `${primaryClass} mt-4 inline-block`}
            >
              進入
            </a>
          </section>

          <p className="text-xs text-zinc-600">
            離開房間：在我的房間清單按「離開」。房東不能離開自己的房間，要關請用「停用」，資料會保留。
          </p>
        </>
      )}
    </main>
  );
}
