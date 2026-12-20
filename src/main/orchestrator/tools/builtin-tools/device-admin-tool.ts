import type { ToolDefinition } from "../registry/tool-registry";
import type { ToolContext } from "../registry/tool-context";
import { getOwnerSecurityManager } from "../../../security/owner-security";

function denied(): string {
  return JSON.stringify({ success: false, errorCode: "DEVICE_ELEVATION_DENIED", category: "permission_denied", stderr: "设备级权限未获批准。" });
}

export const runAsAdminTool: ToolDefinition = {
  id: "run_as_admin",
  name: "管理员命令",
  description: "在用户明确确认并通过 Windows UAC 后，以管理员身份执行一条命令。仅用于确实需要设备级权限的操作。",
  catalogHint: "需要设备级权限时请求 UAC 并运行管理员命令",
  category: "system",
  capability: "device_elevated",
  enabled: true,
  risk: "shell",
  requiresApproval: true,
  requiresDeviceElevation: true,
  needsContext: true,
  effectKind: "external_side_effect",
  verificationPolicy: "unknown",
  inputSchema: {
    type: "object",
    properties: {
      command: { type: "string", description: "要执行的完整命令，必须说明用途" },
    },
    required: ["command"],
  },
  execute: async (args: Record<string, unknown>, ctx?: ToolContext) => {
    const command = typeof args.command === "string" ? args.command.trim() : "";
    if (!command) return denied();
    if (!ctx?.ensureDeviceElevation || !await ctx.ensureDeviceElevation({ reason: "以管理员身份执行命令", command })) return denied();
    const result = await getOwnerSecurityManager().runAsAdmin(ctx.securityContext, {
      command, runId: ctx.runId, conversationId: ctx.conversationId,
    });
    return JSON.stringify({ ...result, category: result.ok ? "success" : "permission_denied" });
  },
};

export const deviceRestartTool: ToolDefinition = {
  id: "device_restart",
  name: "重启设备",
  description: "在本人明确确认并通过设备级权限确认后重启设备。重启前会写入恢复标记，重连后报告状态。",
  catalogHint: "确认后重启这台设备并在重连后恢复状态",
  category: "system",
  capability: "device_elevated",
  enabled: true,
  risk: "shell",
  requiresApproval: true,
  requiresDeviceElevation: true,
  needsContext: true,
  effectKind: "external_side_effect",
  verificationPolicy: "unknown",
  inputSchema: {
    type: "object",
    properties: {
      delay_seconds: { type: "number", description: "重启前等待秒数，范围 0 到 60", default: 5 },
    },
  },
  execute: async (args: Record<string, unknown>, ctx?: ToolContext) => {
    if (!ctx?.ensureDeviceElevation || !await ctx.ensureDeviceElevation({ reason: "重启这台设备" })) return denied();
    const result = await getOwnerSecurityManager().restart(ctx.securityContext, {
      delaySeconds: Number(args.delay_seconds ?? 5), runId: ctx.runId, conversationId: ctx.conversationId,
    });
    return JSON.stringify(result);
  },
};
