export type BackupDomain = "memory" | "personal-life" | "relationship";
export type BackupCounts = {
  added: number;
  skipped: number;
  merged: number;
  conflicts: number;
  removed: number;
  pending: number;
};
export type BackupSummary = Record<BackupDomain, BackupCounts>;
export type BackupRequest =
  | { op: "status" }
  | { op: "export"; password: string; incremental: boolean }
  | { op: "read"; token: string; offset: number }
  | { op: "saved" | "cancel"; token: string }
  | { op: "upload"; token?: string; offset: number; data: string }
  | { op: "preview"; token: string; password: string }
  | { op: "apply"; token: string; digest: string; keepCopies: boolean }
  | { op: "pending"; offset: number }
  | { op: "inspect" | "discard"; id: string };
export interface BackupReply {
  token?: string;
  digest?: string;
  summary?: BackupSummary;
  data?: string;
  bytes?: number;
  exportedAt?: number;
  baseline?: string;
  pending?: number;
  revision?: number;
  workCount?: number;
  storage?: { bytes: number; archived: number; archivedBytes: number };
  records?: Array<{ id: string; kind: string; at: number }>;
  detail?: string;
}
export interface OwnerBackupApi {
  run(input: BackupRequest): Promise<BackupReply>;
}
