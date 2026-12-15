import type { Member } from '../../shared/protocol';
import { senderColor } from '../lib/format';

export function PresenceList({ members, myId }: { members: Member[]; myId: string | null }) {
  return (
    <aside className="hidden w-44 shrink-0 border-l border-zinc-800 bg-zinc-900/60 p-4 sm:block">
      <h2 className="text-xs font-semibold tracking-wide text-zinc-500 uppercase">
        在場 {String(members.length)} 人
      </h2>
      <ul className="mt-3 space-y-1.5 text-sm">
        {members.map((member) => (
          <li key={member.id} className="flex items-center gap-2 truncate">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ backgroundColor: senderColor(member.id) }}
            />
            <span className="truncate text-zinc-300">{member.name}</span>
            {member.id === myId && <span className="text-xs text-zinc-600">（你）</span>}
          </li>
        ))}
      </ul>
    </aside>
  );
}
