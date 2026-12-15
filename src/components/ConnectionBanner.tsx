import type { MachinePhase } from '../lib/socket-machine';

const PHASE_LABEL: Record<MachinePhase, string> = {
  idle: '尚未連線',
  connecting: '連線中…',
  registering: '進入房間中…',
  ready: '已連線',
  reconnecting: '與伺服器失聯，自動重連中…',
};

const PHASE_TONE: Record<MachinePhase, string> = {
  idle: 'bg-amber-950 text-amber-200 border-amber-900',
  connecting: 'bg-amber-950 text-amber-200 border-amber-900',
  registering: 'bg-amber-950 text-amber-200 border-amber-900',
  ready: 'bg-emerald-950 text-emerald-200 border-emerald-900',
  reconnecting: 'bg-rose-950 text-rose-200 border-rose-900',
};

export function ConnectionBanner({
  phase,
  queuedCount,
  lastError,
}: {
  phase: MachinePhase;
  queuedCount: number;
  lastError: string | null;
}) {
  if (phase === 'ready' && queuedCount === 0 && lastError === null) {
    return null;
  }

  return (
    <div
      className={`flex items-center gap-3 border-b px-4 py-2 text-sm ${PHASE_TONE[phase]}`}
      role="status"
    >
      <span>{PHASE_LABEL[phase]}</span>
      {queuedCount > 0 && (
        <span className="text-xs opacity-80">等待送出 {String(queuedCount)} 則</span>
      )}
      {lastError !== null && <span className="ml-auto truncate text-xs opacity-80">{lastError}</span>}
    </div>
  );
}
