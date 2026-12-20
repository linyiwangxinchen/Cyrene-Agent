import { readFileSync } from "node:fs";
import path from "node:path";
import { app } from "electron";
import { createIpcScope, type IpcScope } from "../application/ipc-scope";
import { IPC } from "../../shared/ipc-channels";
import type {
  DeviceElevationRequest,
  OwnerCapability,
  OwnerSecurityState,
  RemoteOwnerSecurityContext,
} from "../../shared/owner-capabilities";

type SecurityContext = RemoteOwnerSecurityContext | { kind: "local" } | undefined;

function isRemoteOwner(value: unknown): value is RemoteOwnerSecurityContext {
  if (!value || typeof value !== "object") return false;
  const context = value as Partial<RemoteOwnerSecurityContext>;
  return context.kind === "web-owner" && Number.isFinite(context.issuedAt)
    && [context.username, context.deviceId, context.sessionHash, context.clientHash]
      .every(item => typeof item === "string" && item.trim().length > 0);
}

/** A renderer dialog can be forwarded to a remote browser. Device operations
 * stay unavailable until a trusted host can confirm and verify each action. */
export class OwnerSecurityManager {
  private readonly pendingRestart: OwnerSecurityState["pendingRestart"];

  constructor(root = app.getPath("userData")) {
    try {
      const value = JSON.parse(readFileSync(path.join(root, "security", "restart-intent.json"), "utf8"));
      if (typeof value?.requestId === "string" && Number.isFinite(value.requestedAt)
        && ["requested", "reconnected", "unknown"].includes(value.status)) {
        // Legacy versions wrote "reconnected" on process start, without boot evidence.
        this.pendingRestart = { requestId: value.requestId, requestedAt: value.requestedAt, status: "unknown" };
      }
    } catch {
      // No usable restart record.
    }
  }

  state(context?: SecurityContext): OwnerSecurityState {
    const remote = isRemoteOwner(context);
    if (!remote && (context?.kind !== "local" || process.env.CYRENE_HEADLESS === "1")) {
      return { authenticated: false, capabilities: [] };
    }
    return {
      authenticated: true,
      ...(remote ? { username: context.username, deviceId: context.deviceId } : { deviceId: "local" }),
      capabilities: ["owner_safe", "owner_sensitive"],
      ...(!remote && this.pendingRestart ? { pendingRestart: { ...this.pendingRestart } } : {}),
    };
  }

  hasCapability(context: SecurityContext, capability: OwnerCapability): boolean {
    return this.state(context).capabilities.includes(capability);
  }

  async ensureElevation(_context: SecurityContext, request: DeviceElevationRequest): Promise<boolean> {
    if (request.signal?.aborted) throw Object.assign(new Error("DEVICE_ELEVATION_CANCELLED"), { code: "DEVICE_ELEVATION_CANCELLED" });
    return false;
  }

  async restart(_context: SecurityContext, _input: { runId?: string; conversationId?: string; delaySeconds?: number }) {
    return { ok: false, error: "DEVICE_RESTART_UNSUPPORTED" };
  }

  async runAsAdmin(_context: SecurityContext, _input: { command: string; runId?: string; conversationId?: string }) {
    return { ok: false, exitCode: null, output: "", error: "DEVICE_ELEVATION_UNSUPPORTED" };
  }
}

let singleton: OwnerSecurityManager | undefined;
export function getOwnerSecurityManager(): OwnerSecurityManager {
  return singleton ??= new OwnerSecurityManager();
}

export function securityContextFromSender(sender: unknown): SecurityContext {
  if (!sender || typeof sender !== "object") return undefined;
  if ("securityContext" in sender) return isRemoteOwner(sender.securityContext) ? sender.securityContext : undefined;
  return process.env.CYRENE_HEADLESS === "1" ? undefined : { kind: "local" };
}

export function registerOwnerSecurityIpc(ipcOption?: IpcScope): void {
  const ipc = ipcOption ?? createIpcScope();
  const manager = getOwnerSecurityManager();
  ipc.handle(IPC.SECURITY_GET_STATE, event => manager.state(securityContextFromSender(event.sender)));
  ipc.handle(IPC.SECURITY_REQUEST_ELEVATION, () => ({ ok: false, error: "DEVICE_ELEVATION_UNSUPPORTED" }));
  ipc.handle(IPC.SECURITY_REVOKE_ELEVATION, event => ({ ok: manager.state(securityContextFromSender(event.sender)).authenticated }));
  ipc.handle(IPC.SECURITY_RESTART, event => manager.restart(securityContextFromSender(event.sender), {}));
}

export type { SecurityContext };
