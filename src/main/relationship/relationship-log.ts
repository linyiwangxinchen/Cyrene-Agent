import { app } from "electron"
import path from "node:path"
import { RelationshipLogStore as CoreStore, type RelationshipTurnInput, type RelationshipLogEntry } from "./relationship-log-core"
import type { CompanionEvent } from "../../shared/companion-events"
import type { CompanionReference } from "../../shared/companion-references"
import type { CompanionIdentityReadScopes, CompanionPreferenceContext } from "../../shared/companion"
import { createCompanionSourceAuthority } from "./companion-source-authority"
export type { CompanionFeedbackInput, RelationshipChannel, RelationshipTurnInput, RelationshipLogEntry, RelationshipDailySummary, RelationshipPreferencesPatch } from "./relationship-log-core"

export class RelationshipLogStore extends CoreStore {
  constructor(filePath = path.join(app.getPath("userData"), "relationship-log.json")) {
    super(filePath, { sourceAuthority: createCompanionSourceAuthority(path.dirname(filePath)) })
  }
}

let defaultStore: RelationshipLogStore | null = null
let defaultPath = ""
export function getRelationshipStore(): RelationshipLogStore {
  const filePath = path.join(app.getPath("userData"), "relationship-log.json")
  if (!defaultStore || defaultPath !== filePath) { defaultPath = filePath; defaultStore = new RelationshipLogStore(filePath) }
  return defaultStore
}
export function recordRelationshipTurn(input: RelationshipTurnInput): Promise<RelationshipLogEntry | null> {
  return getRelationshipStore().recordTurn(input)
}
export function buildRelationshipContext(conversationId?: string, privateContext = true, currentUserText?: string, useLearnedStyle = false, includeTaskLedger = true, speechScope = "owner",
  onReference?: (reference: CompanionReference) => void, preferenceContext?: CompanionPreferenceContext, identityScopes?: CompanionIdentityReadScopes): Promise<string> {
  return getRelationshipStore().buildContext(conversationId, privateContext, currentUserText, useLearnedStyle, includeTaskLedger, speechScope, onReference, preferenceContext, identityScopes)
}
export function recordCompanionEvent(event: CompanionEvent) {
  return getRelationshipStore().recordCompanionEvent(event)
}
