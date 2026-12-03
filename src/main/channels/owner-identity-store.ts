import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { renameWithRetrySync } from "../storage/rename-with-retry";
import { IDENTITY_SHARING_DIMENSIONS, type IdentitySharingPreferences, type IdentitySharingResolution, type OwnerIdentityLink } from "../../shared/channel-identity";

interface State { version: 1; revision: number; links: OwnerIdentityLink[]; isolatedScopes?: string[] }
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0 && value.length <= 256;
export function isIdentitySharing(value: unknown): value is IdentitySharingPreferences {
  return Boolean(value && typeof value === "object" && IDENTITY_SHARING_DIMENSIONS.every(key => typeof (value as Record<string, unknown>)[key] === "boolean"));
}
function validLink(value: unknown): value is OwnerIdentityLink {
  const item = value as OwnerIdentityLink;
  return Boolean(item && isText(item.sessionId) && /^peer:[a-f0-9]{64}$/.test(item.peerScope)
    && isText(item.channel) && isText(item.accountId) && isText(item.chatId) && isText(item.label)
    && isIdentitySharing(item.sharing) && Number.isFinite(item.updatedAt));
}
const clone = (link: OwnerIdentityLink): OwnerIdentityLink => ({ ...link, sharing: { ...link.sharing } });

/** No memory is moved or copied. Revocation removes read sharing immediately. */
export class OwnerIdentityStore {
  private state: State | undefined;
  private readonly listeners = new Set<() => void>();
  constructor(private readonly filePath: string) {}
  private load(): State {
    if (this.state) return this.state;
    if (!existsSync(this.filePath)) return this.state = { version: 1, revision: 0, links: [] };
    // Corrupt consent must never silently authorize sharing or be overwritten as empty.
    const parsed = JSON.parse(readFileSync(this.filePath, "utf8")) as State;
    if (parsed.version !== 1 || !Number.isSafeInteger(parsed.revision) || parsed.revision < 0
      || !Array.isArray(parsed.links) || !parsed.links.every(validLink)
      || (parsed.isolatedScopes !== undefined && (!Array.isArray(parsed.isolatedScopes) || !parsed.isolatedScopes.every(scope => /^peer:[a-f0-9]{64}$/.test(scope))))
      || new Set(parsed.links.map(item => item.sessionId)).size !== parsed.links.length
      || new Set(parsed.links.map(item => item.peerScope)).size !== parsed.links.length) throw new Error("本人关联记录损坏，请检查数据后重试");
    return this.state = parsed;
  }
  private persist(next: State): void {
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, JSON.stringify(next, null, 2), { encoding: "utf8", mode: 0o600 });
    renameWithRetrySync(temporary, this.filePath);
    this.state = next;
    for (const listener of this.listeners) { try { listener(); } catch { /* Other live turns must still receive revocation. */ } }
  }
  list(): { revision: number; links: OwnerIdentityLink[] } {
    const state = this.load();
    return { revision: state.revision, links: state.links.map(clone) };
  }
  save(link: OwnerIdentityLink): void {
    if (!validLink(link)) throw new Error("本人关联参数无效");
    const state = this.load();
    this.persist({ version: 1, revision: state.revision + 1,
      isolatedScopes: [...new Set([...(state.isolatedScopes ?? []), ...state.links.map(item => item.peerScope), link.peerScope])],
      links: [...state.links.filter(item => item.sessionId !== link.sessionId && item.peerScope !== link.peerScope), clone(link)] });
  }
  revoke(sessionId: string): void {
    const state = this.load();
    if (!state.links.some(item => item.sessionId === sessionId)) return;
    this.persist({ version: 1, revision: state.revision + 1,
      isolatedScopes: [...new Set([...(state.isolatedScopes ?? []), ...state.links.map(item => item.peerScope)])],
      links: state.links.filter(item => item.sessionId !== sessionId) });
  }
  resolve(sourceScope: string): IdentitySharingResolution {
    const state = this.load();
    const own = state.links.find(item => item.peerScope === sourceScope);
    const scopes = Object.fromEntries(IDENTITY_SHARING_DIMENSIONS.map(dimension => [dimension,
      sourceScope === "owner" || own?.sharing[dimension]
        ? [...new Set([sourceScope, "owner", ...state.links.filter(item => item.sharing[dimension]).map(item => item.peerScope)])]
        : [sourceScope],
    ])) as IdentitySharingResolution["scopes"];
    return { revision: state.revision, sourceScope, scopes };
  }
  isCurrent(resolution: IdentitySharingResolution): boolean {
    if (resolution.revision < 0) return false;
    const current = this.resolve(resolution.sourceScope);
    return IDENTITY_SHARING_DIMENSIONS.every(key => JSON.stringify([...current.scopes[key]].sort()) === JSON.stringify([...resolution.scopes[key]].sort()));
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
  requiresRecipientIsolation(scope: string): boolean {
    const state = this.load();
    return Boolean(state.isolatedScopes?.includes(scope) || state.links.some(item => item.peerScope === scope));
  }
}
