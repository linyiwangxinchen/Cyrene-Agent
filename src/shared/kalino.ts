import type { ProfileSelection } from "./profile-selection";

export const approvals = ["send", "delete", "pay"] as const;
export type ApprovalKind = (typeof approvals)[number];
export type KalinoPrefs = Record<ApprovalKind, boolean> & ProfileSelection & {
  tools: boolean;
  source: "cyrene" | "profile" | "local";
  language: "zh" | "en";
  activation: "text" | "voice";
  shortcut: string;
};
export const kalinoDefaults: KalinoPrefs = {
  source: "cyrene",
  language: "zh",
  activation: "text",
  shortcut: "Ctrl+Shift+K",
  send: true,
  delete: true,
  pay: true,
  tools: false,
};
export type KalinoRuntime = {
  path?: string;
  version?: string;
  installed: boolean;
  compatible: boolean;
  voice: boolean;
  configured: boolean;
  bridge: boolean;
};
export type KalinoRecord = { id: string; title: string; steps: string[]; status: string };
export type KalinoDesktopReply = {
  kind: "done" | "error" | "stopped";
  text: string;
  steps?: number;
  summary?: string;
};
export type KalinoState = {
  prefs: KalinoPrefs;
  runtime: KalinoRuntime;
  phase:
    | "text"
    | "starting"
    | "listening"
    | "acting"
    | "waiting_approval"
    | "paused"
    | "stopped"
    | "error"
    | "voice_prompt";
  voice: boolean;
  message: string;
  reply?: KalinoDesktopReply;
  replyAbove?: boolean;
  approval?: { id: string; kinds: ApprovalKind[]; why: string; target: string };
  installing?: "voice" | "program";
  logs: string[];
  shortcutError?: string;
  update?: string;
};
export type KalinoAction =
  | { op: "status" | "detect" | "update" | "cancelInstall" | "records" | "clear" }
  | { op: "show" | "text" | "voice" | "stop" | "pause" | "hide" | "edit" }
  | { op: "replyHover"; inside: boolean }
  | { op: "replyHeight"; height: number }
  | { op: "copyReply"; selection?: string }
  | { op: "followUp" }
  | { op: "install"; what: "program" | "voice" }
  | { op: "approve"; id: string; allow: boolean }
  | { op: "configure"; key: keyof KalinoPrefs; value: string | boolean }
  | { op: "task"; task: string; session?: string };
export type KalinoReply = {
  state: KalinoState;
  records?: KalinoRecord[];
  error?: string;
  result?: string;
  messageId?: string;
};
export type KalinoApi = {
  run(action: KalinoAction): Promise<KalinoReply>;
  subscribe(onState: (state: KalinoState) => void): () => void;
};
export const running = (phase: KalinoState["phase"]) =>
  ["starting", "listening", "acting", "waiting_approval"].includes(phase);
