const clock = new Intl.DateTimeFormat('zh-TW', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatClock(millis: number): string {
  return clock.format(new Date(millis));
}

export function hueOf(id: string): number {
  let hash = 0;
  for (const char of id) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) % 360;
  }
  return hash;
}

export function senderColor(id: string): string {
  return `hsl(${String(hueOf(id))} 65% 72%)`;
}
