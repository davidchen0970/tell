import { useCallback, useEffect, useRef, useState } from 'react';
import { NAME_MAX_LENGTH, TEXT_MAX_LENGTH } from '../../shared/protocol';
import { countChars, normalizeText } from '../../shared/validate';
import { useChatSocket } from '../hooks/useChatSocket';
import { homeUrl } from '../lib/home';
import type { StoredIdentity } from '../lib/identity';
import { ConnectionBanner } from './ConnectionBanner';
import { MessageBubble } from './MessageBubble';
import { PageShell } from './PageShell';
import { PresenceList, PresenceStrip } from './PresenceList';
import { AccountPanel } from './AccountPanel';

const PIN_THRESHOLD_PX = 80;

export function Chat({
  identity,
  room,
  onRename,
}: {
  identity: StoredIdentity;
  room: string;
  onRename: (name: string) => Promise<string | null>;
}) {
  const [sessionGeneration, setSessionGeneration] = useState(0);
  const { snapshot, sendText } = useChatSocket(
    { tempId: identity.tempId, name: identity.name },
    sessionGeneration,
    room,
  );
  const [draft, setDraft] = useState('');
  const [panelOpen, setPanelOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [renameNotice, setRenameNotice] = useState<string | null>(null);
  const onSessionChanged = useCallback(() => setSessionGeneration((current) => current + 1), []);
  const listRef = useRef<HTMLUListElement>(null);
  const pinnedRef = useRef(true);

  const resolved = normalizeText(draft);
  const tooLong = countChars(resolved) > TEXT_MAX_LENGTH;
  const canSend = resolved.length > 0 && !tooLong;

  useEffect(() => {
    const list = listRef.current;
    if (list !== null && pinnedRef.current) {
      list.scrollTop = list.scrollHeight;
    }
  }, [snapshot.rows]);

  useEffect(() => {
    const list = listRef.current;
    if (list === null) {
      return;
    }
    function onScroll(): void {
      const el = listRef.current;
      if (el === null) {
        return;
      }
      pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_THRESHOLD_PX;
    }
    list.addEventListener('scroll', onScroll);
    return () => list.removeEventListener('scroll', onScroll);
  }, []);

  function submit(): void {
    if (!canSend) {
      return;
    }
    sendText(resolved);
    setDraft('');
  }

  const nameLength = countChars(nameDraft);
  const nameReady = normalizeText(nameDraft).length > 0 && nameLength <= NAME_MAX_LENGTH;

  const myId = snapshot.self?.id ?? null;
  const pendingHint =
    snapshot.queuedCount > 0 ? `${String(snapshot.queuedCount)} 則尚未送出` : null;

  return (
    <PageShell layout="fill">
      <header className="flex items-center gap-3 border-b border-zinc-800 bg-zinc-900 px-4 py-3">
        <h1 className="text-lg font-semibold tracking-tight">tell</h1>
        <span className="text-sm text-zinc-400">
          <span className="text-zinc-100">{identity.name}</span> 在{' '}
          <span className="text-zinc-100">{snapshot.roomName ?? room}</span>
        </span>
        {renaming ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!nameReady) {
                return;
              }
              void onRename(normalizeText(nameDraft)).then((failure) => {
                // 名字是登記制的：被拒絕時表單要留在原處讓人就地改，而不是關掉之後讓人以為已經改好了。
                if (failure === null) {
                  setRenaming(false);
                  setRenameNotice(null);
                  return;
                }
                setRenameNotice(failure);
              });
            }}
            className="ml-auto flex items-center gap-2"
          >
            <label className="sr-only" htmlFor="room-nickname">
              新的名字
            </label>
            <input
              id="room-nickname"
              autoFocus
              value={nameDraft}
              onChange={(event) => setNameDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setRenaming(false);
                }
              }}
              placeholder="新的名字"
              className="h-8 w-36 rounded-md border border-zinc-700 bg-zinc-950 px-2 text-xs outline-none focus:border-violet-500"
            />
            <span className="text-xs text-zinc-600">
              {String(nameLength)} / {String(NAME_MAX_LENGTH)}
            </span>
            <button
              type="submit"
              disabled={!nameReady}
              className="rounded-md bg-violet-600 px-2.5 py-1 text-xs font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700"
            >
              確認
            </button>
            <button
              type="button"
              onClick={() => setRenaming(false)}
              className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
            >
              取消
            </button>
          </form>
        ) : (
          <button
            type="button"
            onClick={() => {
              setNameDraft(identity.name);
              setRenameNotice(null);
              setRenaming(true);
            }}
            className="ml-auto rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
          >
            改名
          </button>
        )}
        <a
          href={homeUrl()}
          className="rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800"
        >
          回到首頁
        </a>
      </header>

      {renameNotice !== null && (
        <p
          role="alert"
          className="border-b border-zinc-800 bg-zinc-900 px-4 py-2 text-xs text-amber-300"
        >
          {renameNotice}
        </p>
      )}

      <AccountPanel
        open={panelOpen}
        onToggle={() => setPanelOpen((current) => !current)}
        onSessionChanged={onSessionChanged}
      />

      <ConnectionBanner phase={snapshot.phase} lastError={snapshot.lastError} />

      <PresenceStrip members={snapshot.members} myId={myId} />

      <div className="flex min-h-0 flex-1">
        <ul ref={listRef} className="mx-auto min-h-0 w-full max-w-3xl flex-1 space-y-3 overflow-y-auto p-4">
          {snapshot.rows.length === 0 && (
            <li className="pt-10 text-center text-sm text-zinc-600">
              還沒有別人說話。要找人聊，可以回到首頁建立房間、邀請別人，或進別的公開房間。
            </li>
          )}
          {snapshot.rows.map((row) => (
            <MessageBubble key={row.key} row={row} myId={myId} />
          ))}
        </ul>
        <PresenceList members={snapshot.members} myId={myId} />
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="border-t border-zinc-800 bg-zinc-900 p-3"
      >
        <div className="mx-auto flex w-full max-w-3xl items-end gap-2">
          <textarea
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder="輸入訊息，Enter 送出，Shift + Enter 換行"
            className="max-h-40 min-h-11 flex-1 resize-y rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2.5 text-sm outline-none placeholder:text-zinc-600 focus:border-violet-500"
          />
          <button
            type="submit"
            disabled={!canSend}
            className="h-11 rounded-lg bg-violet-600 px-4 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700"
          >
            送出
          </button>
        </div>
        <p className="mx-auto mt-1 flex h-4 w-full max-w-3xl items-center justify-between px-1 text-xs">
          <span className={tooLong ? 'text-rose-400' : 'text-zinc-500'}>
            {tooLong ? `已超過 ${String(TEXT_MAX_LENGTH)} 字元上限，請修剪後再送出` : (pendingHint ?? '')}
          </span>
          <span className={tooLong ? 'text-rose-400' : 'text-zinc-600'}>
            {String(countChars(resolved))} / {String(TEXT_MAX_LENGTH)}
          </span>
        </p>
      </form>
    </PageShell>
  );
}
