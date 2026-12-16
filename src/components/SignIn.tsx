import { useEffect, useRef } from 'react';
import { PASSWORD_MIN_LENGTH, VERIFY_CODE_LENGTH } from '../../shared/protocol';
import { useVerification } from '../hooks/useVerification';
import { canConfirm, canLogin, canRequest } from '../lib/verification';
import type { VerificationNotice } from '../lib/verification';

const NOTICE_TEXT: Record<VerificationNotice, string> = {
  invalid_address: '請輸入可用的信箱地址',
  invalid_code: `驗證碼是 ${String(VERIFY_CODE_LENGTH)} 位數字`,
  invalid_credentials: '地址或密碼不對',
  invalid_request: '這個請求不被接受，重新整理頁面通常就能恢復',
  rate_limited: '申請太頻繁，請稍後再試',
  weak_password: `密碼至少 ${String(PASSWORD_MIN_LENGTH)} 個字元`,
  forbidden: '這個動作需要有效的憑證',
  network: '連不上伺服端，確認它是否在跑',
};

const inputClass =
  'mt-1 w-full rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-zinc-100 outline-none placeholder:text-zinc-600 focus:border-violet-500';
const labelClass = 'block text-xs text-zinc-400';
const primaryClass =
  'mt-4 w-full rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700';

export function SignIn({ onSignedIn }: { onSignedIn: () => void }) {
  const { state, setAddress, setCode, setPasswordDraft, setMode, request, confirm, login } = useVerification();
  const byPassword = state.mode === 'password';

  /**
   * 「登入完成了」這件事要講 1 次，而且只在跨進 verified 那 1 刻講。
   *
   * 依賴陣列裡放 callback 本身是這條鏈斷掉的地方：父層每次渲染都重建 `actions`，`onSignedIn` 每 1 次都是
   * 不同的識別，於是這個 effect 每渲染 1 次就再跑 1 次 → 再刷 1 次 session → 父層再渲染 → 無限迴圈。
   * 而每次刷新都會取消上 1 次還沒回來的請求，所以「已經驗證」這個答案永遠進不了狀態，畫面上就是驗證碼
   * 輸完之後整頁卡住、不往下走。
   *
   * callback 改放 ref：effect 只認 status 的變化，而叫到的永遠是最後 1 次渲染的那個 callback。
   */
  const notify = useRef(onSignedIn);
  useEffect(() => {
    notify.current = onSignedIn;
  });

  const notified = useRef(false);
  useEffect(() => {
    if (state.status !== 'verified') {
      notified.current = false;
      return;
    }
    if (notified.current) {
      return;
    }
    notified.current = true;
    notify.current();
  }, [state.status]);

  const notice = state.notice === null ? null : NOTICE_TEXT[state.notice];

  return (
    <div className="rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-lg">
      <h2 className="text-lg font-semibold">先登入</h2>
      <p className="mt-1 text-sm text-zinc-400">
        房間清單屬於帳號，所以未登入時看不到任何房間。沒有帳號就選下方「用驗證碼登入」，收到驗證碼即完成註冊。
      </p>

      <label className={`${labelClass} mt-5`} htmlFor="sign-in-address">
        信箱地址
      </label>
      <input
        id="sign-in-address"
        autoFocus
        value={state.address}
        onChange={(event) => setAddress(event.target.value)}
        placeholder="you@example.com"
        className={inputClass}
      />

      {byPassword ? (
        <>
          <label className={`${labelClass} mt-4`} htmlFor="sign-in-password">
            密碼
          </label>
          <input
            id="sign-in-password"
            type="password"
            value={state.password}
            onChange={(event) => setPasswordDraft(event.target.value)}
            className={inputClass}
          />
          <button
            type="button"
            disabled={!canLogin(state)}
            onClick={login}
            className={primaryClass}
          >
            {state.busy === 'login' ? '登入中…' : '登入'}
          </button>
          <button
            type="button"
            onClick={() => setMode('code')}
            className="mt-3 w-full text-center text-xs text-zinc-500 underline-offset-2 hover:underline"
          >
            用驗證碼登入（首次註冊也用這個）
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            disabled={!canRequest(state)}
            onClick={request}
            className={primaryClass}
          >
            {state.retryAfterMs > 0
              ? `請等 ${String(Math.ceil(state.retryAfterMs / 1000))} 秒`
              : state.busy === 'request'
                ? '發送中…'
                : '送驗證碼到我的信箱'}
          </button>
          <p className="mt-2 text-xs text-zinc-500">
            開發環境不會真的發信，驗證碼寫在伺服端的終端輸出裡。
          </p>

          <label className={`${labelClass} mt-4`} htmlFor="sign-in-code">
            驗證碼
          </label>
          <div className="flex gap-2">
            <input
              id="sign-in-code"
              value={state.code}
              onChange={(event) => setCode(event.target.value)}
              inputMode="numeric"
              placeholder="6 位數字"
              className={inputClass}
            />
            <button
              type="button"
              disabled={!canConfirm(state)}
              onClick={confirm}
              className="mt-1 shrink-0 rounded-lg bg-violet-600 px-4 py-2 text-sm font-medium text-white transition disabled:cursor-not-allowed disabled:bg-zinc-700"
            >
              {state.busy === 'confirm' ? '確認中…' : '確認'}
            </button>
          </div>
          <button
            type="button"
            onClick={() => setMode('password')}
            className="mt-3 w-full text-center text-xs text-zinc-500 underline-offset-2 hover:underline"
          >
            已經有密碼了，改用密碼登入
          </button>
        </>
      )}

      {notice !== null && <p className="mt-4 text-sm text-rose-300">{notice}</p>}
    </div>
  );
}
