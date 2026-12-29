import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath } from "node:fs/promises";
import { basename, join } from "node:path";
import type { FreefallDesktopReply, FreefallPrefs } from "../../shared/freefall";
import { createSession, getSessionRecord, setWorkspaceBinding } from "../chats/chats-store";
import { ConversationJournalService } from "../orchestrator/conversation-journal-service";
import { getConversationTranscriptStore } from "../orchestrator/conversation-transcript-store";
import type { Endpoint } from "../freefall/freefall-runtime";
import type { Context, Goal } from "./model";
import type { DesktopPlanRequest } from "./work-planner";

export interface DesktopThread {
  id?: string;
  root?: string;
  lastTask?: string;
}

export type SearchAccess = { browser: boolean; api: boolean };
export interface DesktopWork {
  open(task: string, endpoint: Endpoint, signal: AbortSignal): Promise<void>;
  access(): Promise<SearchAccess>;
  plan(ctx: Context, request: DesktopPlanRequest): Promise<Goal | undefined>;
  finish(reply: FreefallDesktopReply): Promise<void>;
}

// A thread belongs to the overlay, never to whichever conversation happens to
// be selected in the renderer. Each submission gets a separate journal turn.
export function desktopWorkTurn(
  thread: DesktopThread,
  prefs: FreefallPrefs,
  data: string,
  documents: string,
  access: DesktopWork["access"],
  changed: () => void,
): DesktopWork {
  const runId = "desktop-" + randomUUID();
  const previousTask = thread.lastTask;
  let journal: ConversationJournalService | undefined;
  let id: string | undefined;
  let root: string | undefined;
  let revision = 0;
  const notes: string[] = [];
  return {
    access,
    async open(task, endpoint, signal) {
      signal.throwIfAborted();
      if (thread.id && thread.root) {
        const record = await getSessionRecord(thread.id);
        if (
          record?.mode !== "work" ||
          record.workspaceBinding?.workspaceRoot !== thread.root ||
          (await realpath(thread.root).catch(() => undefined)) !== thread.root
        )
          throw Error("原桌面任务或工作目录已变更，请重新唤起后开始新任务");
        root = thread.root;
        id = thread.id;
      } else {
        const parent = join(documents, "Cyrene", "桌面操控");
        await mkdir(parent, { recursive: true });
        if ((await realpath(parent)) !== join(await realpath(documents), "Cyrene", "桌面操控"))
          throw Error("桌面任务目录指向其他位置，请检查文档目录");
        signal.throwIfAborted();
        const stamp = new Date().toISOString().slice(0, 10);
        root = await realpath(await mkdtemp(join(parent, stamp + "-")));
        const session = await createSession({
          mode: "work",
          title: "桌面操控 · " + task.replace(/\s+/g, " ").slice(0, 36),
          ...(prefs.source === "profile" ? { modelProfileId: prefs.profileId, model: endpoint.model } : {}),
        });
        id = session.id;
        if (
          !(await setWorkspaceBinding(id, {
            workspaceRoot: root,
            displayName: basename(root),
            boundAt: Date.now(),
          }))
        )
          throw Error("无法绑定桌面任务工作目录");
        thread.id = id;
        thread.root = root;
      }
      const writer = new ConversationJournalService(getConversationTranscriptStore(data));
      await writer.appendUser(id, { turnId: randomUUID(), runId, text: task });
      journal = writer;
      thread.lastTask = task;
      changed();
    },
    async plan(ctx, request) {
      if (!id || !root || !journal) return;
      const { planWithWork } = await import("./work-planner.js");
      request.signal.throwIfAborted();
      const goal = await planWithWork({
        ...request,
        context: ctx,
        previousTask,
        id,
        root,
        runId: runId + "-" + ++revision,
      });
      if (goal) {
        if (!ctx.goal) notes.push("核对目标 · " + goal.checks.join("、"));
        notes.push((revision === 1 ? "做法" : "调整") + " · " + goal.approach);
      }
      return goal;
    },
    async finish(reply) {
      if (!journal || !id) return;
      const state = reply.kind === "done" ? "已完成" : reply.kind === "stopped" ? "已停止" : "未完成";
      const text = [
        "桌面操控 · " + state + " · " + (reply.steps ?? 0) + " 步",
        ...notes,
        reply.summary && "最近步骤 · " + reply.summary,
        reply.text,
      ]
        .filter(Boolean)
        .join("\n\n");
      await journal.appendBridgeNotification(id, { runId, assistantTurnId: randomUUID(), text });
      changed();
    },
  };
}
