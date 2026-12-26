import type { ChatPagePanel } from "./ChatPageNavigation";
import { lazy, Suspense } from "react";

const MomentsPanel = lazy(() => import("../../moments/MomentsPanel").then(m => ({ default: m.MomentsPanel })));
const ScheduledTasksPanel = lazy(() => import("../../scheduler/ScheduledTasksPanel").then(m => ({ default: m.ScheduledTasksPanel })));

export function ChatPagePanelHost({
  panel,
  onPickWorkspace,
  onOpenSession,
}: {
  panel: ChatPagePanel;
  onPickWorkspace: () => Promise<{ ok: boolean; path?: string; displayName?: string; error?: string }>;
  onOpenSession: (sessionId: string) => void;
}) {
  return <Suspense fallback={<div className="cy-panel-placeholder" role="status" aria-busy="true" />}>
    {panel === "moments" && <MomentsPanel />}
    {panel === "scheduledTasks" && <ScheduledTasksPanel onPickWorkspace={onPickWorkspace} onOpenSession={onOpenSession} />}
  </Suspense>;
}
