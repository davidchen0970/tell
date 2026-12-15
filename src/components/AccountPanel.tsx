import { useEffect, useRef, useState } from 'react';
import { PASSWORD_MIN_LENGTH, VERIFY_CODE_LENGTH } from '../../shared/protocol';
import { countChars } from '../../shared/validate';
import { formatClock } from '../lib/format';
import { useCredentials } from '../hooks/useCredentials';
import { useVerification } from '../hooks/useVerification';
import {
  accountSections,
  canConfirm,
  canLogin,
  canRequest,
  canSetPassword,
  canSignOut,
  mustSetPassword,
} from '../lib/verification';
import type { VerificationNotice } from '../lib/verification';

const NOTICE_TEXT: Record<VerificationNotice, string> = {
  invalid_address: '請輸入可用的信箱地址',
  invalid_code: `驗證碼是 ${String(VERIFY_CODE_LENGTH)} 位數字`,
  invalid_credentials: '地址或密碼不對',
  invalid_request: '這個請求不被接受，重新整理頁面通常就能恢復',
  rate_limited: '申請太頻繁',
  weak_password: `密碼至少 ${String(PASSWORD_MIN_LENGTH)} 個字元`,
  forbidden: '這個動作需要有效的憑證',
  network: '連不上伺服端，確認它是否在跑',
};

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500';
const labelClass = 'block flex-1 basis-56 text-xs text-zinc-400';
const secondaryClass =
  'rounded-lg border border-zinc-700 px-3 py-2 text-sm text-zinc-200 transition hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50';
const primaryClass =
  'rounded-lg bg-violet-600 px-3 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700';

function daysLeft(expiresAt: number, now: number): number {
  return Math.max(0, Math.ceil((expiresAt - now) / 86_400_000));
}

export function AccountPanel({
  open,
  onToggle,
  onSessionChanged,
}: {
  open: boolean;
  onToggle: () => void;
  onSessionChanged: () => void;
}) {
  const { state, setAddress, setCode, setPasswordDraft, setCurrentDraft, setNewPasswordDraft, setMode, request, confirm, login, savePassword, signOut } =
    useVerification();
  const credentials = useCredentials(state.status === 'verified' && open, state.role === 'admin');
  const [deadline, setDeadline] = useState(0);
  const [remaining, setRemaining] = useState(0);
  const [resetAddress, setResetAddress] = useState('');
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

  const sections = new Set(accountSections(state));
  const notice =
    state.notice === 'rate_limited' && remaining > 0
      ? `${NOTICE_TEXT.rate_limited}，請 ${String(remaining)} 秒後再試`
      : (state.notice === null ? null : NOTICE_TEXT[state.notice]);

  const chip =
    state.status === 'verified'
      ? mustSetPassword(state)
        ? '待設密碼'
        : (state.role === 'admin' ? '已登入（管理者）' : '已登入')
      : '未登入';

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
          {chip}
        </button>
        <span className="text-xs text-zinc-500" aria-live="polite">
          {state.status === 'verified'
            ? mustSetPassword(state)
              ? '這個帳號還沒有密碼；驗證碼只做啟用與重設'
              : '同一帳號的多個瀏覽器在名冊上算 1 個人'
            : '用驗證碼啟用，或直接用密碼登入'}
        </span>
        {state.status === 'verified' && (
          <button
            type="button"
            onClick={signOut}
            disabled={!canSignOut(state)}
            className="ml-auto rounded-md border border-zinc-700 px-2.5 py-1 text-xs text-zinc-300 transition hover:bg-zinc-800 disabled:opacity-50"
          >
            簽出
          </button>
        )}
      </div>

      {open && (
        <div className="space-y-4 border-t border-zinc-800 px-4 py-3">
          {sections.has('signIn') && (
            <>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => setMode('code')}
                  className={`rounded-md px-2.5 py-1 ${state.mode === 'code' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-800/60'}`}
                >
                  驗證碼啟用
                </button>
                <button
                  type="button"
                  onClick={() => setMode('password')}
                  className={`rounded-md px-2.5 py-1 ${state.mode === 'password' ? 'bg-zinc-800 text-zinc-100' : 'text-zinc-400 hover:bg-zinc-800/60'}`}
                >
                  密碼登入
                </button>
              </div>

              <label className={labelClass} htmlFor="account-address">
                信箱地址
                <input
                  id="account-address"
                  type="text"
                  inputMode="email"
                  autoComplete="email"
                  value={state.address}
                  onChange={(event) => setAddress(event.target.value)}
                  placeholder="you@example.com"
                  className={inputClass}
                />
              </label>

              {state.mode === 'code' ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    confirm();
                  }}
                  className="flex flex-wrap items-end gap-2"
                >
                  <label className="basis-32 text-xs text-zinc-400" htmlFor="account-code">
                    驗證碼
                    <input
                      id="account-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      value={state.code}
                      onChange={(event) => setCode(event.target.value)}
                      placeholder="6 位數字"
                      className={inputClass}
                    />
                  </label>
                  <div className="flex gap-2">
                    <button type="button" onClick={request} disabled={!canRequest(state)} className={secondaryClass}>
                      {state.status === 'requested' ? '再申請 1 次' : '申請驗證碼'}
                    </button>
                    <button type="submit" disabled={!canConfirm(state)} className={primaryClass}>
                      確認
                    </button>
                  </div>
                </form>
              ) : (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    login();
                  }}
                  className="flex flex-wrap items-end gap-2"
                >
                  <label className={labelClass} htmlFor="account-password">
                    密碼
                    <input
                      id="account-password"
                      type="password"
                      autoComplete="current-password"
                      value={state.password}
                      onChange={(event) => setPasswordDraft(event.target.value)}
                      className={inputClass}
                    />
                  </label>
                  <button type="submit" disabled={!canLogin(state)} className={primaryClass}>
                    登入
                  </button>
                </form>
              )}
            </>
          )}

          {sections.has('setPassword') && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                savePassword();
              }}
              className="space-y-2 rounded-lg border border-amber-900 bg-amber-950/40 p-3"
            >
              <p className="text-sm text-amber-200">設定密碼後才可以用密碼登入</p>
              <label className="block text-xs text-zinc-400" htmlFor="account-new-password">
                新密碼（至少 {String(PASSWORD_MIN_LENGTH)} 個字元，空白也算在內）
                <input
                  id="account-new-password"
                  type="password"
                  autoComplete="new-password"
                  value={state.newPassword}
                  onChange={(event) => setNewPasswordDraft(event.target.value)}
                  className={inputClass}
                />
              </label>
              <div className="flex items-center gap-3">
                <button type="submit" disabled={!canSetPassword(state)} className={primaryClass}>
                  儲存密碼
                </button>
                <span className="text-xs text-zinc-500">
                  {String(countChars(state.newPassword))} / {String(PASSWORD_MIN_LENGTH)} 以上
                </span>
              </div>
            </form>
          )}

          {sections.has('managePassword') && (
            <>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  savePassword();
                }}
                className="flex flex-wrap items-end gap-2"
              >
                <label className={labelClass} htmlFor="account-current">
                  目前密碼
                  <input
                    id="account-current"
                    type="password"
                    autoComplete="current-password"
                    value={state.currentPassword}
                    onChange={(event) => setCurrentDraft(event.target.value)}
                    className={inputClass}
                  />
                </label>
                <label className={labelClass} htmlFor="account-new-2">
                  新密碼
                  <input
                    id="account-new-2"
                    type="password"
                    autoComplete="new-password"
                    value={state.newPassword}
                    onChange={(event) => setNewPasswordDraft(event.target.value)}
                    className={inputClass}
                  />
                </label>
                <button type="submit" disabled={!canSetPassword(state)} className={secondaryClass}>
                  變更密碼
                </button>
              </form>

              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-xs font-medium text-zinc-300">我的憑證</h2>
                  <button type="button" onClick={credentials.refresh} className="text-xs text-zinc-500 hover:text-zinc-300">
                    重新整理
                  </button>
                  {credentials.loading && <span className="text-xs text-zinc-600">讀取中…</span>}
                </div>
                <ul className="mt-1 space-y-1">
                  {credentials.rows.map((row) => (
                    <li key={row.handle} className="flex items-center gap-3 text-xs text-zinc-400">
                      <code className="text-zinc-300">{row.handle}</code>
                      <span>建立於 {formatClock(row.createdAt)}</span>
                      <span>剩 {String(daysLeft(row.expiresAt, Date.now()))} 天</span>
                      {row.current ? (
                        <span className="text-emerald-400">這一份</span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => credentials.revoke(row.handle)}
                          className="ml-auto rounded border border-zinc-700 px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
                        >
                          撤銷
                        </button>
                      )}
                    </li>
                  ))}
                  {credentials.rows.length === 0 && !credentials.loading && (
                    <li className="text-xs text-zinc-600">讀不到清單，可能是憑證已過期</li>
                  )}
                </ul>
              </div>
            </>
          )}

          {sections.has('admin') && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                credentials.resetAddress(resetAddress);
              }}
              className="space-y-2 rounded-lg border border-rose-900 bg-rose-950/30 p-3"
            >
              <p className="text-xs text-rose-200">管理者：重設他人的密碼（會撤銷對方所有憑證）</p>
              <div className="flex flex-wrap items-end gap-2">
                <label className={labelClass} htmlFor="account-reset-address">
                  對方地址
                  <input
                    id="account-reset-address"
                    type="text"
                    inputMode="email"
                    value={resetAddress}
                    onChange={(event) => setResetAddress(event.target.value)}
                    placeholder="someone@example.com"
                    className={inputClass}
                  />
                </label>
                <button type="submit" disabled={resetAddress.trim().length === 0} className={secondaryClass}>
                  重設
                </button>
              </div>
              {credentials.resetNotice !== null && (
                <p className="text-xs text-zinc-400">{credentials.resetNotice}</p>
              )}
            </form>
          )}

          <p className="text-xs text-zinc-500" aria-live="polite">
            {notice !== null ? (
              <span className="text-amber-300">{notice}</span>
            ) : credentials.notice !== null ? (
              <span className="text-amber-300">{credentials.notice}</span>
            ) : null}
          </p>
          {sections.has('signIn') && state.mode === 'code' && (
            <p className="text-xs text-zinc-600">開發環境下驗證碼不會真的寄出，它印在伺服端的輸出裡。</p>
          )}
        </div>
      )}
    </section>
  );
}
