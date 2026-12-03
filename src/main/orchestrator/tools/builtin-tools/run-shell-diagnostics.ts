/** Only OS launch/stat errors are classified. A child exit code or arbitrary
 * stderr cannot prove which inner command failed or that ACLs caused it. */
export interface ShellExecutionDiagnostic {
  code: "executable_not_found" | "launch_access_denied" | "invalid_executable" | "launch_failed"
    | "cwd_not_found" | "cwd_access_denied" | "cwd_not_directory" | "cwd_unavailable";
  target: "shell" | "sandbox_launcher" | "working_directory";
  osCode?: string;
}
export function diagnoseShellOsError(error: unknown, target: ShellExecutionDiagnostic["target"]): ShellExecutionDiagnostic {
  const raw = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  const osCode = typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,32}$/u.test(raw) ? raw : undefined;
  const directory = target === "working_directory";
  const code = osCode === "ENOENT" ? (directory ? "cwd_not_found" : "executable_not_found")
    : osCode === "EACCES" || osCode === "EPERM" ? (directory ? "cwd_access_denied" : "launch_access_denied")
      : directory && osCode === "ENOTDIR" ? "cwd_not_directory"
        : !directory && osCode === "ENOEXEC" ? "invalid_executable"
          : directory ? "cwd_unavailable" : "launch_failed";
  return { code, target, ...(osCode ? { osCode } : {}) };
}
