import type { ReactNode } from 'react';

const pageClass = 'h-full bg-zinc-950 text-zinc-100';

export function PageShell({ children, layout = 'reading' }: { children: ReactNode; layout?: 'reading' | 'fill' }) {
  if (layout === 'fill') {
    return <main className={`${pageClass} flex flex-col overflow-hidden`}>{children}</main>;
  }

  return (
    <main className={`${pageClass} overflow-y-auto`}>
      <div className="mx-auto w-full max-w-2xl space-y-6 p-6">{children}</div>
    </main>
  );
}
