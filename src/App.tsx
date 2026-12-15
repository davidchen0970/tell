import { useCallback, useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Home } from './components/Home';
import { saveNickname } from './lib/account-api';
import { useSession } from './hooks/useSession';
import { handleFromSearch, roomUrl } from './lib/home';
import { loadIdentity, newTempId, saveIdentity } from './lib/identity';

export default function App() {
  const [tempId] = useState(() => loadIdentity()?.tempId ?? newTempId());
  const [search, setSearch] = useState(() => window.location.search);
  const room = handleFromSearch(search);
  const session = useSession(room !== null);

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
    const pending = sessionStorage.getItem('tell.pendingRoom');
    if (pending === null || session.loading || !session.verified || session.nickname === null) {
      return;
    }
    sessionStorage.removeItem('tell.pendingRoom');
    enterRoom(pending);
  }, [session.loading, session.verified, session.nickname, enterRoom]);

  useEffect(() => {
    if (session.loading) {
      return;
    }
    if (room === null) {
      return;
    }
    if (!session.verified || session.nickname === null) {
      sessionStorage.setItem('tell.pendingRoom', room);
    }
  }, [room, session.loading, session.verified, session.nickname]);

  if (session.loading) {
    return <main className="flex h-full items-center justify-center bg-zinc-950 text-sm text-zinc-500">讀取中…</main>;
  }

  if (room !== null && session.verified && session.passwordSet && session.nickname !== null) {
    return (
      <Chat
        identity={{ tempId, name: session.nickname }}
        room={room}
        onRename={(name) => {
          void saveNickname(name).then(() => session.refresh());
        }}
      />
    );
  }

  return <Home />;
}
