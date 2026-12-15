import { useCallback, useEffect, useState } from 'react';
import { useSession } from '../hooks/useSession';
import { accountReasonLabel, saveNickname, setPassword } from '../lib/account-api';
import { buildHomeView, isAdmitted, parseRoomLists } from '../lib/home';
import type { DraftFacts, RoomLists } from '../lib/home';
import { reasonLabel, roomsApi } from '../lib/rooms-api';
import { HomeScreen } from './HomeSteps';
import type { HomeActions } from './HomeSteps';

const emptyDrafts: DraftFacts = {
  nickname: '',
  password: '',
  passwordTwice: '',
  createName: '',
  createVisibility: 'public',
  joinHandle: '',
};

const emptyLists: RoomLists = { public: [], mine: [] };

export function Home() {
  const session = useSession(true);
  const [lists, setLists] = useState<RoomLists>(emptyLists);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<DraftFacts>(emptyDrafts);

  const patch = useCallback((part: Partial<DraftFacts>) => {
    setDrafts((current) => ({ ...current, ...part }));
  }, []);

  const reload = useCallback(() => {
    void roomsApi.list().then((reply) => {
      if (!reply.ok) {
        setError(reasonLabel(reply.reason));
        return;
      }
      setLists(parseRoomLists(reply.body));
    });
  }, []);

  const admitted = isAdmitted(session);

  useEffect(() => {
    if (admitted) {
      reload();
    }
  }, [admitted, reload]);

  const actions: HomeActions = {
    onSignedIn: () => session.refresh(),
    onPasswordDraft: (value) => patch({ password: value }),
    onPasswordTwice: (value) => patch({ passwordTwice: value }),
    onPasswordSubmit: (draft) => {
      void setPassword(draft).then((done) => {
        if (!done.ok) {
          setError(accountReasonLabel(done.reason));
          return;
        }
        session.refresh();
      });
    },
    onNameChange: (value) => patch({ nickname: value }),
    onNameSubmit: (name) => {
      void saveNickname(name).then((done) => {
        if (!done.ok) {
          setError(accountReasonLabel(done.reason));
          return;
        }
        session.refresh();
      });
    },
    onCreateChange: (value) => patch({ createName: value }),
    onVisibilityChange: (mode) => patch({ createVisibility: mode }),
    onCreateSubmit: (name, visibility) => {
      void roomsApi.create(name, visibility).then((reply) => {
        if (!reply.ok) {
          setError(reasonLabel(reply.reason));
          return;
        }
        patch({ createName: '' });
        reload();
      });
    },
    onJoinChange: (value) => patch({ joinHandle: value }),
    onDismissError: () => setError(null),
    onRoomsChanged: reload,
    onRoomError: (message) => setError(message),
  };

  return <HomeScreen view={buildHomeView({ session, error, drafts, lists })} actions={actions} />;
}

