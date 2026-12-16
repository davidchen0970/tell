import type { MachinePhase } from '../lib/socket-machine';

// 這裡刻意沒有 ready 這 1 項：連線就緒且沒有遺留錯誤時，整條狀態條不畫，其餘的就緒只留下最後
// 1 個錯誤。留 1 個永遠畫不出來的字，等於留 1 句誰也守不住的宣稱。
const PHASE_LABEL: Partial<Record<MachinePhase, string>> = {
  idle: '尚未連線',
  connecting: '連線中…',
  registering: '進入房間中…',
  reconnecting: '與伺服器失聯，自動重連中…',
  refused: '無法進入這個房間',
};

const PHASE_TONE: Record<MachinePhase, string> = {
  idle: 'bg-amber-950 text-amber-200 border-amber-900',
  connecting: 'bg-amber-950 text-amber-200 border-amber-900',
  registering: 'bg-amber-950 text-amber-200 border-amber-900',
  ready: 'bg-emerald-950 text-emerald-200 border-emerald-900',
  reconnecting: 'bg-rose-950 text-rose-200 border-rose-900',
  refused: 'bg-rose-950 text-rose-200 border-rose-900',
};

export function ConnectionBanner({
  phase,
  lastError,
}: {
  phase: MachinePhase;
  lastError: string | null;
}) {
  const label = PHASE_LABEL[phase];

  if (phase === 'ready' && lastError === null) {
    return null;
  }

  return (
    <div
      className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${PHASE_TONE[phase]}`}
      role="status"
    >
      {label !== undefined && <span>{label}</span>}
      {lastError !== null && <span className="ml-auto truncate text-xs opacity-80">{lastError}</span>}
    </div>
  );
}
