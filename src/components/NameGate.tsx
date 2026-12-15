import { useState } from 'react';
import { NAME_MAX_LENGTH } from '../../shared/protocol';
import { normalizeName } from '../../shared/validate';

export function NameGate({
  initialName,
  onSubmit,
}: {
  initialName: string;
  onSubmit: (name: string) => void;
}) {
  const [draft, setDraft] = useState(initialName);
  const resolved = normalizeName(draft);

  return (
    <main className="flex h-full items-center justify-center bg-zinc-950 p-6 text-zinc-100">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (resolved.length > 0) {
            onSubmit(resolved);
          }
        }}
        className="w-full max-w-sm rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-lg"
      >
        <h1 className="text-2xl font-semibold tracking-tight">tell</h1>
        <p className="mt-1 text-sm text-zinc-400">取個名字，直接進入公共房間。</p>

        <label className="mt-6 block text-sm text-zinc-300" htmlFor="nickname">
          暱稱
        </label>
        <input
          id="nickname"
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="例如：小明"
          className="mt-1.5 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500"
        />

        <div className="mt-1 flex justify-between text-xs text-zinc-500">
          <span>
            {resolved.length === 0
              ? '名字不能只由空白或隱藏字元組成'
              : resolved !== draft.trim()
                ? '會自動整理為：' + resolved
                : ''}
          </span>
          <span>
            {String(resolved.length)} / {String(NAME_MAX_LENGTH)}
          </span>
        </div>

        <button
          type="submit"
          disabled={resolved.length === 0}
          className="mt-5 w-full rounded-lg bg-violet-600 px-4 py-2 font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700"
        >
          進入房間
        </button>
      </form>
    </main>
  );
}
