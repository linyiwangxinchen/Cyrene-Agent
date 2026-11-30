/** Windows Shell 沙箱状态；只传固定诊断，不包含命令、环境变量或原始异常。 */
export type SandboxDiagnosticCode =
  | "module_unavailable" | "binary_missing" | "not_provisioned" | "credentials_missing"
  | "wfp_missing" | "wfp_fence_inactive" | "wfp_verify_inconclusive" | "port_unavailable"
  | "acl_failed" | "workspace_unavailable" | "install_failed" | "initialization_failed"
  | "wrap_failed" | "cancelled" | "busy" | "environment_disabled" | "unsupported_platform";

export interface SandboxStatus {
  state: "unsupported" | "disabled" | "not_installed" | "repair_required" | "available" | "ready" | "failed" | "cancelled";
  code?: SandboxDiagnosticCode;
  stage?: "load" | "status" | "install" | "initialize" | "wrap";
  userProvisioned?: boolean;
  credentialsPresent?: boolean;
  networkFilter?: "installed" | "absent" | "cannot-read";
}
