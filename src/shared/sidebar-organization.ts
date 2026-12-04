/** Persistent project/group organization for the Work and Code sidebar. */
export interface SidebarProject {
  id: string;
  workspaceRoot: string;
  hidden: boolean;
}

/** Compare canonical workspace paths in desktop and Web renderers alike. */
export function sidebarWorkspaceKey(root: string): string {
  const windows = /^[a-z]:[\\/]|^[\\/]{2}/iu.test(root);
  const normalized = (windows ? root.replace(/\\/g, "/") : root).replace(/\/+$/, "") || "/";
  return windows ? normalized.toLocaleLowerCase("en-US") : normalized;
}

export type SidebarProjectRegistrationResult =
  | { ok: true; path: string; snapshot: SidebarOrganizationSnapshot }
  | { ok: false; error: string };

export interface SidebarProjectCategory {
  id: string;
  title: string;
  color: string;
}

export interface SidebarGroup {
  id: string;
  title: string;
  color: string;
}

export type SidebarTopLevelItem =
  | { type: "group"; groupId: string }
  | { type: "session"; sessionId: string };

export interface SidebarOrganizationSnapshot {
  version: 1;
  revision: number;
  projects: SidebarProject[];
  projectOrder: string[];
  projectCategories: SidebarProjectCategory[];
  projectCategoryMembers: Record<string, string[]>;
  groups: SidebarGroup[];
  topLevelOrder: SidebarTopLevelItem[];
  groupMembers: Record<string, string[]>;
}

export type SidebarOrganizationDraft = Omit<SidebarOrganizationSnapshot, "version" | "revision">;

export type SidebarOrganizationResult =
  | { ok: true; snapshot: SidebarOrganizationSnapshot }
  | { ok: false; reason: "conflict" | "invalid" | "write-failed"; snapshot: SidebarOrganizationSnapshot };
