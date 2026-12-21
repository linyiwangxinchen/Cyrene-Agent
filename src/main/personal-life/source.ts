import { createHash } from "node:crypto";
import type { LifeSourceRef } from "../../shared/companion-sources";

export const digest = (...parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
export const pairProof = (id:string,at:number,user:string,assistant:string) => digest("evidence",id,at,user,assistant);

/** Runs inside the transcript worker. Only equality leaves the worker, never the pair. */
export function sameLifePair(ref:LifeSourceRef, question?:string, response?:string) {
  if(typeof question!=="string" || typeof response!=="string")return false;
  const user=question.replace(/\s+/gu," ").trim(),assistant=response.replace(/\s+/gu," ").trim();
  if(!user || !assistant || user.length>500 || assistant.length>500)return false;
  const id=JSON.stringify([ref.conversationId,ref.userEntryId,ref.assistantEntryId]);
  return pairProof(id,ref.at,user,assistant)===ref.key;
}
