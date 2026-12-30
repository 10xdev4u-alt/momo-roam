import { useEffect, useState } from 'react';

function elapsedLabel(startedAt: number, now: number): string {
  const seconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** One muted working line with a small comet — no spinner, no glow. */
export function WorkingTicker({ label, startedAt }: { label: string; startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="working-ticker" role="status" aria-live="polite">
      <span className="comet" aria-hidden="true" />
      <span className="working-label">{label}</span>
      <span className="working-elapsed">{elapsedLabel(startedAt, now)}</span>
    </div>
  );
}
