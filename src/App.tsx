export default function App() {
  return (
    <main className="flex h-full items-center justify-center bg-zinc-950 p-6 text-zinc-100">
      <div className="w-full max-w-md rounded-xl border border-zinc-800 bg-zinc-900 p-6 shadow-lg">
        <h1 className="text-2xl font-semibold tracking-tight">tell</h1>
        <p className="mt-1 text-sm text-zinc-400">工具鏈骨架已就緒</p>

        <dl className="mt-5 space-y-2 text-sm">
          <Row label="React 渲染" value="OK" note="這行文字由元件輸出" />
          <Row label="Tailwind" value="OK" note="紫色來自 Tailwind 類別" />
          <Row label="即時伺服器" value="步驟 3" note="尚未接上" />
        </dl>
      </div>
    </main>
  );
}

function Row({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="flex items-baseline gap-3 border-b border-zinc-800 pb-2 last:border-0">
      <dt className="w-28 shrink-0 text-zinc-400">{label}</dt>
      <dd className="font-mono text-violet-400">{value}</dd>
      <dd className="ml-auto text-xs text-zinc-500">{note}</dd>
    </div>
  );
}
