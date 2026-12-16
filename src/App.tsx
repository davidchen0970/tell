import { useCallback, useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Home } from './components/Home';
import { PageShell } from './components/PageShell';
import { accountReasonLabel, saveNickname } from './lib/account-api';
import { SessionProvider, useSession } from './hooks/useSession';
import { handleFromSearch, isAdmitted, pendingRoomPlan, roomUrl } from './lib/home';
import { loadIdentity, newTempId, saveIdentity } from './lib/identity';

const PENDING_ROOM_KEY = 'tell.pendingRoom';

export default function App() {
  return (
    <SessionProvider>
      <Page />
    </SessionProvider>
  );
}

function Page() {
  const [tempId] = useState(() => loadIdentity()?.tempId ?? newTempId());
  const [search, setSearch] = useState(() => window.location.search);
  const room = handleFromSearch(search);
  const session = useSession();
  const admitted = isAdmitted(session);

  useEffect(() => {
    saveIdentity({ tempId, name: session.nickname ?? '' });
  }, [tempId, session.nickname]);

  useEffect(() => {
    function onPopState(): void {
      setSearch(window.location.search);
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enterRoom = useCallback((handle: string) => {
    window.location.href = roomUrl(handle);
  }, []);

  useEffect(() => {
    const stored = sessionStorage.getItem(PENDING_ROOM_KEY);
    const plan = pendingRoomPlan({
      loading: session.loading,
      admitted,
      requested: room,
      stored,
    });

    if (plan === 'store' && room !== null) {
      sessionStorage.setItem(PENDING_ROOM_KEY, room);
      return;
    }
    if (plan === 'clear' && stored !== null) {
      sessionStorage.removeItem(PENDING_ROOM_KEY);
      return;
    }
    if (plan === 'release' && stored !== null) {
      sessionStorage.removeItem(PENDING_ROOM_KEY);
      enterRoom(stored);
    }
  }, [session.loading, admitted, room, enterRoom]);

  if (session.loading) {
    return (
      <PageShell layout="fill">
        <p className="flex flex-1 items-center justify-center text-sm text-zinc-500">讀取中…</p>
      </PageShell>
    );
  }

  if (room !== null && admitted) {
    return (
      <Chat
        identity={{ tempId, name: session.nickname }}
        room={room}
        onRename={async (name) => {
          const done = await saveNickname(name);
          if (!done.ok) {
            // 改名會被拒了，所以「點了沒反應」要有解釋：被別人登記走的名字不會悄悄生效。
            return accountReasonLabel(done.reason);
          }
          session.refresh();
          return null;
        }}
      />
    );
  }

  return <Home />;
}
