import { useState } from 'react';
import { Chat } from './components/Chat';
import { NameGate } from './components/NameGate';
import { loadIdentity, newTempId, saveIdentity } from './lib/identity';
import type { StoredIdentity } from './lib/identity';

export default function App() {
  const [identity, setIdentity] = useState<StoredIdentity | null>(() => loadIdentity());
  const [renaming, setRenaming] = useState(false);

  if (identity === null || renaming) {
    return (
      <NameGate
        initialName={identity?.name ?? ''}
        onSubmit={(name) => {
          const next: StoredIdentity = { tempId: identity?.tempId ?? newTempId(), name };
          saveIdentity(next);
          setIdentity(next);
          setRenaming(false);
        }}
      />
    );
  }

  return <Chat identity={identity} onRename={() => setRenaming(true)} />;
}
