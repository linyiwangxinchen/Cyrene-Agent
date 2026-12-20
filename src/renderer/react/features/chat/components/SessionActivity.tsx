export function SessionActivity({ runningLabel, unread }: { runningLabel?: string; unread?: boolean }) {
  if (runningLabel) return <span className="cy-session-running" role="img" aria-label={runningLabel} title={runningLabel} />;
  return unread ? <span className="cy-session-unread-dot" /> : null;
}
