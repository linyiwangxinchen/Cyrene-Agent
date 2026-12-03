import type { CompanionSourceAuthority, CompanionSourceState } from "../../shared/companion-sources";
import { getConversationDatabase } from "../storage/conversation-database-client";

/** The same CTA adapter is used by desktop, headless core and standalone server. */
export function createCompanionSourceAuthority(root: string): CompanionSourceAuthority {
  return { checkMany: sources => getConversationDatabase(root).call<CompanionSourceState[]>("memory.companionSources", sources) };
}
