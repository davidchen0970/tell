import { useEffect, useRef, useState } from 'react';
import { VERIFY_CODE_LENGTH } from '../../shared/protocol';
import { canConfirm, canRequest, canSignOut } from '../lib/verification';
import { useVerification } from '../hooks/useVerification';
import type { VerificationNotice } from '../lib/verification';

const NOTICE_TEXT: Record<VerificationNotice, string> = {
  invalid_address: '請輸入可用的信箱地址',
  invalid_code: `驗證碼是 ${String(VERIFY_CODE_LENGTH)} 位數字`,
  invalid_request: '這個請求不被接受，重新整理頁面通常就能恢復',
  rate_limited: '申請太頻繁',
  network: '連不上伺服端，確認它是否在跑',
};

export function VerifyPanel({
  open,
  onToggle,
  onSessionChanged,
}: {
  open: boolean;
  onToggle: () => void;
  onSessionChanged: () => void;
}) {
  const { state, setAddress, setCode, request, confirm, signOut } = useVerification();
  const reportedRef = useRef(false);
  useEffect(() => {
    if (state.status !== 'verified' && state.status !== 'anonymous') {
      return;
    }
    if (reportedRef.current) {
      onSessionChanged();
    }
    reportedRef.current = true;
  }, [state.status, onSessionChanged]);

  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);

  useEffect(() => {
    if (state.retryAfterMs === 0) {
      setDeadline(0);
      setRemaining(0);
      return;
    }
    const end = Date.now() + state.retryAfterMs;
    setDeadline(end);
    setRemaining(Math.ceil(state.retryAfterMs / 1000));
  }, [state.retryAfterMs]);

  useEffect(() => {
    if (deadline === 0) {
      return;
    }
    const timer = window.setInterval(() => {
      setRemaining(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [deadline]);

  const notice =
    state.notice === 'rate_limited' && remaining > 0
      ? `${NOTICE_TEXT.rate_limited}，請 ${String(remaining)} 秒後再試`
      : (state.notice === null ? null : NOTICE_TEXT[state.notice]);

  return (
    <section className="border-b border-zinc-800 bg-zinc-900/60">
      <div className="flex items-center gap-3 px-4 py-2 text-sm">
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className={`rounded-md border px-2.5 py-1 text-xs transition ${
            state.status === 'verified'
              ? 'border-emerald-800 bg-emerald-950 text-emerald-200 hover:bg-emerald-900'
              : 'border-zinc-700 text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          {state.status === 'verified' ? '已驗證' : '未驗證'}
        </button>
        <span className="text-xs text-zinc-500" aria-live="polite">
          {state.status === 'verified'
            ? (state.address === '' ? '這個瀏覽器已經驗證過' : `這個瀏覽器已驗證：${state.address}`)
            : '驗證之後，同一帳號的多個分頁在名冊上算 1 個人'}
        </span>
      </div>

      {open && (
        <div className="space-y-3 border-t border-zinc-800 px-4 py-3">
          {state.status === 'verified' ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={signOut}
                disabled={!canSignOut(state)}
                className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                簽出這份憑證
              </button>
              <span className="text-xs text-zinc-500">簽出只影響這 1 個瀏覽器</span>
            </div>
          ) : (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                confirm();
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <label className="flex-1 basis-64 text-xs text-zinc-400" htmlFor="verify-address">
                信箱地址
                <input
                  id="verify-address"
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  value={state.address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="you@example.com"
                  className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500"
                />
              </label>
              <label className="basis-32 text-xs text-zinc-400" htmlFor="verify-code">
                驗證碼
                <input
                  id="verify-code"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={state.code}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="6 位數字"
                  className="mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500"
                />
              </label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={request}
                  disabled={!canRequest(state)}
                  className="rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {state.status === 'requested' ? '再申請 1 次' : '申請驗證碼'}
                </button>
                <button
                  type="submit"
                  disabled={!canConfirm(state)}
                  className="rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700"
                >
                  確認
                </button>
              </div>
            </form>
          )}

          <p className="text-xs text-zinc-500" aria-live="polite">
            {notice !== null ? <span className="text-amber-300">{notice}</span> : ''}
          </p>
          <p className="text-xs text-zinc-600">
            開發環境下驗證碼不會真的寄出，它印在伺服端的輸出裡。
          </p>
        </div>
      )}
    </section>
  );
}
