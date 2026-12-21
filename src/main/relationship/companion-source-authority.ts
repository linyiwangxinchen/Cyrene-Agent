import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import type { CompanionPairState, CompanionSourceAuthority, CompanionSourceState } from "../../shared/companion-sources";
import { getConversationDatabase } from "../storage/conversation-database-client";
import { memorySourceKey } from "../memory/memory-source-policy";

/** Only read the forget markers of this profile. Never initialise or migrate memory on a read. */
function withdrawnSources(root: string) {
  const file = path.join(root, "memory.json");
  let signature: string | undefined;
  let keys = new Set<string>();
  return async () => {
    const info = await stat(file, { bigint: true }).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== "ENOENT") throw err;
      return undefined;
    });
    if (!info) { signature = undefined; return new Set<string>(); }
    const next = [info.ino, info.mtimeNs, info.ctimeNs, info.size].join("/");
    if (next !== signature) {
      const { forgetting } = JSON.parse(await readFile(file, "utf8"));
      const withdrawn = [forgetting?.sourceKeys ?? [], forgetting?.derivedSourceKeys ?? []];
      if (!withdrawn.every(Array.isArray)) throw new Error("COMPANION_FORGET_MARKERS_INVALID");
      keys = new Set<string>(withdrawn.flat());
      signature = next;
    }
    return keys;
  };
}

/** The same CTA adapter is used by desktop, headless core and standalone server. */
export function createCompanionSourceAuthority(root: string): CompanionSourceAuthority {
  const withdrawn = withdrawnSources(root);
  return {
    checkMany: sources => getConversationDatabase(root).call<CompanionSourceState[]>("memory.companionSources", sources),
    checkLifeSources: async sources => {
      if(!sources.length)return [];
      const current=await getConversationDatabase(root).call<boolean[]>("memory.lifeSources",sources);
      if(current.length!==sources.length)return [];
      const revoked=await withdrawn();
      return sources.map(({conversationId,userEntryId,assistantEntryId},i)=>current[i]===true &&
        ![userEntryId,assistantEntryId].some(messageId=>revoked.has(memorySourceKey({conversationId,messageId}))));
    },
    checkPairs: async (sources, web) => {
      if (!sources.length) return [];
      // Standalone web has mutable session messages, no CTA. Never substitute one source for another.
      const current = web ? sources.map(source => source.webRunId ? web(source) : false as const)
        : await getConversationDatabase(root).call<CompanionPairState[]>("memory.companionPairs", sources);
      const revoked = await withdrawn();
      if (current.length !== sources.length) return [];
      return sources.map(({ conversationId, userEntryId, assistantEntryId }, index) =>
        ![userEntryId, assistantEntryId].some(messageId => revoked.has(memorySourceKey({ conversationId, messageId }))) && current[index]);
    },
  };
}
