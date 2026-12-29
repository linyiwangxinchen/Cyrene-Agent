import type { ProfileSelection } from "./profile-selection";

export const approvals = ["send", "delete", "pay"] as const;
export type ApprovalKind = (typeof approvals)[number];
export type FreefallPrefs = Record<ApprovalKind, boolean> &
  ProfileSelection & {
    execution: "foreground" | "background";
    tools: boolean;
    browserHelp: boolean;
    allowPaintFocus: boolean;
    generateReference: boolean;
    source: "cyrene" | "profile";
    language: "zh" | "en";
    activation: "text" | "voice";
    shortcut: string;
  };
export const freefallDefaults: FreefallPrefs = {
  execution: "background",
  source: "cyrene",
  language: "zh",
  activation: "text",
  shortcut: "Ctrl+Shift+K",
  send: true,
  delete: true,
  pay: true,
  tools: false,
  browserHelp: true,
  allowPaintFocus: false,
  generateReference: false,
};
export type FreefallRuntime = {
  version?: string;
  installed: boolean;
  compatible: boolean;
};
export type FreefallRecord = { id: string; title: string; steps: string[]; status: string };
export type FreefallDesktopReply = {
  drawing?: boolean;
  retryForeground?: boolean;
  kind: "done" | "error" | "stopped";
  text: string;
  steps?: number;
  summary?: string;
};
export type TargetApp = { id: string; name: string; title: string };
export type FreefallState = {
  target?: TargetApp;
  prefs: FreefallPrefs;
  runtime: FreefallRuntime;
  phase:
    | "choosing"
    | "text"
    | "starting"
    | "listening"
    | "acting"
    | "waiting_approval"
    | "paused"
    | "stopped"
    | "error";
  message: string;
  reply?: FreefallDesktopReply;
  replyAbove?: boolean;
  approval?: { id: string; kinds: ApprovalKind[]; why: string; target: string };
  shortcutError?: string;
  windowNotice?: string;
};
export type FreefallAction =
  | { op: "overlayReady" | "compatText" }
  | { op: "status" | "detect" | "drawingOptions" | "records" | "clear" }
  | { op: "show" | "text" | "voice" | "stop" | "pause" | "hide" | "edit" }
  | { op: "replyHover"; inside: boolean }
  | { op: "replyHeight"; height: number }
  | { op: "copyReply"; selection?: string }
  | { op: "followUp" | "retryForeground" }
  | { op: "pencil"; reference: boolean; color?: boolean }
  | { op: "openDrawing" }
  | { op: "transcribe"; pcm: Uint8Array }
  | { op: "approve"; id: string; allow: boolean }
  | { op: "configure"; key: keyof FreefallPrefs; value: string | boolean }
  | { op: "task"; task: string; session?: string };
export type FreefallReply = {
  state: FreefallState;
  records?: FreefallRecord[];
  error?: string;
  result?: string;
  messageId?: string;
};
export type FreefallApi = {
  run(action: FreefallAction): Promise<FreefallReply>;
  subscribe(onState: (state: FreefallState) => void): () => void;
};
export const running = (phase: FreefallState["phase"]) =>
  ["starting", "listening", "acting", "waiting_approval"].includes(phase);
