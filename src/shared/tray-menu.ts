export const trayCommands = ["desktop", "chat", "music", "settings", "pet", "quit", "dismiss"] as const;
export type TrayCommand = (typeof trayCommands)[number];
export interface TraySnapshot {
  version: string;
  shortcut: string;
  active: boolean;
  petVisible: boolean;
}
export interface TrayApi {
  command(value: TrayCommand): void;
  subscribe(listener: (state: TraySnapshot) => void): () => void;
}
