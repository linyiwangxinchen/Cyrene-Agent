/** Windows Shell 沙箱状态；只传固定诊断，不包含命令、环境变量或原始异常。 */
export type SandboxDiagnosticCode =
  | "module_unavailable" | "binary_missing" | "not_provisioned" | "credentials_missing"
  | "wfp_missing" | "wfp_fence_inactive" | "wfp_verify_inconclusive" | "port_unavailable"
  | "acl_failed" | "workspace_unavailable" | "install_failed" | "initialization_failed"
  | "wrap_failed" | "cancelled" | "busy" | "environment_disabled" | "unsupported_platform" | "write_boundary_unverified"
  | "worktree_read_only" | "worktree_shell_unsupported";

export interface SandboxStatus {
  state: "unsupported" | "disabled" | "not_installed" | "repair_required" | "available" | "ready" | "failed" | "cancelled";
  code?: SandboxDiagnosticCode;
  stage?: "load" | "status" | "install" | "initialize" | "wrap";
  userProvisioned?: boolean;
  credentialsPresent?: boolean;
  networkFilter?: "installed" | "absent" | "cannot-read";
}

export interface SandboxRuntimeDirectory { id: string; path: string; createdAt: number; available: boolean }
export interface SandboxRuntimeDirectories { directories: SandboxRuntimeDirectory[]; loadError?: "settings_unreadable" }

/** Bundled MXC capability only; available does not certify a particular command or dependency. */
export type WorktreeSandboxDiagnosticCode = "unsupported_platform" | "helper_missing" | "helper_unreadable"
  | "probe_failed" | "probe_invalid" | "unsupported_policy";
export interface WorktreeSandboxStatus {
  state: "unsupported" | "available" | "failed";
  code?: WorktreeSandboxDiagnosticCode;
}
export type SandboxRuntimeDirectoryError = "cancelled" | "invalid_directory" | "broad_directory" | "overlapping_directory" | "busy" | "cleanup_failed" | "save_failed" | "not_found" | "unsupported_platform";
export type SandboxRuntimeDirectoryResult = SandboxRuntimeDirectories & ({ ok: true } | { ok: false; code: SandboxRuntimeDirectoryError });
