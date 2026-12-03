import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { OwnerIdentityStore } from "./owner-identity-store";
import { createOwnerIdentityApi } from "./owner-identity-links";
import type { ExternalChannelChat } from "./conversation-binding-store";
import type { OwnerIdentityLink } from "../../shared/channel-identity";
vi.mock("electron", () => ({ app: { getPath: () => os.tmpdir() } }));
vi.mock("./manager", () => ({ channelManager: { getAdapter: () => undefined } }));
const roots: string[] = [];
const peer = (letter: string) => `peer:${letter.repeat(64)}`;
function fixture() { const directory = mkdtempSync(path.join(os.tmpdir(), "cyrene-identity-")); roots.push(directory); const file = path.join(directory, "links.json"); return { file, store: new OwnerIdentityStore(file) }; }
function link(sessionId = "wechat-self", scope = peer("a")): OwnerIdentityLink { return { sessionId, peerScope: scope, channel: "wechat", accountId: "bot-1", chatId: "me", label: "本人", sharing: { facts: true, relationship: false, addressing: true, expression: false }, updatedAt: 1 }; }
afterEach(() => { for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true }); });
describe("explicit owner identity sharing", () => {
  it("isolates contacts by default and shares each selected dimension in both directions after restart", () => {
    const { file, store } = fixture();
    expect(store.resolve(peer("a")).scopes.facts).toEqual([peer("a")]);
    store.save(link());
    const restarted = new OwnerIdentityStore(file);
    expect(restarted.resolve("owner").scopes).toEqual({ facts: ["owner", peer("a")], relationship: ["owner"], addressing: ["owner", peer("a")], expression: ["owner"] });
    expect(restarted.resolve(peer("a")).scopes.facts).toEqual([peer("a"), "owner"]);
    expect(restarted.resolve(peer("b")).scopes.facts).toEqual([peer("b")]);
  });
  it("revokes access and invalidates an in-flight read without moving source memory", () => {
    const { file, store } = fixture(); store.save(link()); const admitted = store.resolve(peer("a"));
    expect(store.isCurrent(admitted)).toBe(true); store.revoke("wechat-self");
    expect(store.isCurrent(admitted)).toBe(false);
    expect(new OwnerIdentityStore(file).resolve("owner").scopes.facts).toEqual(["owner"]);
    expect(new OwnerIdentityStore(file).requiresRecipientIsolation(peer("a"))).toBe(true);
    expect(store.resolve(peer("a")).sourceScope).toBe(peer("a"));
  });
  it("does not upgrade a new account or group into the owner; confirmation and four booleans are required", () => {
    const { store } = fixture(); let account = "bot-1";
    const chats: ExternalChannelChat[] = [{ sessionId: "self", channel: "wechat", accountId: "bot-1", chatId: "me", chatType: "private", recipientScope: peer("a"), lastAt: 1 },
      { sessionId: "group", channel: "wechat", accountId: "bot-1", chatId: "group", chatType: "group", recipientScope: peer("b"), lastAt: 1 }];
    const api = createOwnerIdentityApi({ store, chats: () => chats, account: () => account });
    expect(api.list().candidates.map(value => value.sessionId)).toEqual(["self"]);
    expect(api.save({ sessionId: "self", sharing: link().sharing }).ok).toBe(false);
    expect(api.save({ sessionId: "group", confirmSelf: true, sharing: link().sharing }).ok).toBe(false);
    expect(api.save({ sessionId: "self", confirmSelf: true, sharing: { facts: true } }).ok).toBe(false);
    expect(api.save({ sessionId: "self", confirmSelf: true, sharing: link().sharing }).ok).toBe(true);
    account = "bot-2"; expect(api.list().candidates).toEqual([]);
    expect(api.save({ sessionId: "self", confirmSelf: true, sharing: link().sharing }).ok).toBe(false);
    expect(store.resolve(peer("b")).scopes.facts).toEqual([peer("b")]);
    expect(api.revoke("self").ok).toBe(true);
  });
  it("keeps consent closed on corruption and does not overwrite the invalid file", () => {
    const { file } = fixture(); writeFileSync(file, "broken"); const store = new OwnerIdentityStore(file);
    expect(() => store.resolve("owner")).toThrow(); expect(() => store.save(link())).toThrow();
  });
  it("notifies synchronously after durable changes and invalidates only changed read scopes", () => {
    const { file, store } = fixture(); store.save(link());
    const ownerRead = store.resolve("owner"), unrelatedRead = store.resolve(peer("c"));
    const events: boolean[] = [];
    const unsubscribe = store.subscribe(() => events.push(new OwnerIdentityStore(file).list().links.length === 0));
    store.revoke("wechat-self");
    expect(events).toEqual([true]); expect(store.isCurrent(ownerRead)).toBe(false); expect(store.isCurrent(unrelatedRead)).toBe(true);
    unsubscribe(); store.save(link()); expect(events).toEqual([true]);
  });
});
