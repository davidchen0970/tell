import type { TimelineRow } from '../lib/socket-machine';
import { formatClock, senderColor } from '../lib/format';

export function MessageBubble({ row }: { row: TimelineRow }) {
  if (row.kind === 'system') {
    return (
      <li className="flex justify-center py-1">
        <span className="rounded-full bg-zinc-800/80 px-3 py-0.5 text-xs text-zinc-400">
          {row.text}
          <span className="ml-2 text-zinc-600">{formatClock(row.sentAt)}</span>
        </span>
      </li>
    );
  }

  // 「這句是我講的嗎」只有 1 個答案，而且是狀態機在收到那 1 刻算好的（row.mine）。在這裡重算 1 次就會
  // 出現 2 個真相：在場名單上的識別符是每個處理序現場發的，重啟之後會換人，於是從前收到的 1 列會在
  // 某次重新渲染時突然變成「我」講的，氣泡跟著換邊。名稱與所屬都是收下的當時就定下來的事。
  const mine = row.mine;
  const stateHint =
    row.state === 'sending'
      ? '送出中…'
      : row.state === 'failed'
        ? (row.error ?? '發送失敗')
        : null;

  return (
    <li className={`flex ${mine ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[80%] ${mine ? 'items-end' : 'items-start'} flex flex-col`}>
        <div className="mb-0.5 flex items-baseline gap-2 px-1">
          <span className="text-xs font-medium" style={{ color: senderColor(row.senderId) }}>
            {mine ? '我' : row.senderName}
          </span>
          <span className="text-xs text-zinc-600">{formatClock(row.sentAt)}</span>
        </div>
        <div
          className={`break-anywhere rounded-2xl px-3.5 py-2 text-sm leading-relaxed ${
            row.state === 'failed'
              ? 'bg-rose-950 text-rose-200 ring-1 ring-rose-800'
              : mine
                ? 'bg-violet-600 text-white'
                : 'bg-zinc-800 text-zinc-100'
          }`}
        >
          {row.text}
        </div>
        {stateHint !== null && (
          <span
            className={`mt-0.5 px-1 text-xs ${row.state === 'failed' ? 'text-rose-400' : 'text-zinc-500'}`}
          >
            {stateHint}
          </span>
        )}
      </div>
    </li>
  );
}
