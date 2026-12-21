import type { LifePageReference, SharedLifePage } from "../../shared/personal-life";
import { isCompanionReferenceList } from "../../shared/companion-references";
import type { ContinuityView } from "../relationship/continuity/view";
import { suppressed, type LifeCue } from "./chat";
import { mentioned,withheld } from "./response";

export type ResolveLifePage=(reply:string)=>LifePageReference|undefined;

/** Only the item the prompt actually used. Ignoring it, declining or keeping it to herself must not produce a link. */
export function pageInReply(page:LifeCue,conversationId:string,current:()=>boolean):ResolveLifePage|undefined {
  if(!page.creation || page.creation.type==="reading" || page.created==null)return;
  const pointer:LifePageReference={kind:"life-page",conversationId,pageId:page.id};
  if(!isCompanionReferenceList([pointer]))return;
  return reply=>{
    if(!reply || withheld(reply))return;
    if(!mentioned(page,reply) || !current())return;
    return pointer;
  };
}

/** No lookup by title and no substitution of a newer revision, even if titles coincide. */
export function resolveSharedPage(ref:LifePageReference,view:ContinuityView):SharedLifePage|null {
  const desk=view.desk;
  if(!view.enabled || !view.spontaneous || !desk || desk.conversation!==ref.conversationId ||
    view.current?.()!==true || !desk.current())return null;
  const page=desk.items.find(p=>p.id===ref.pageId);
  if(!page?.creation || page.creation.type==="reading" || page.created==null ||
    suppressed(page,view.turns.filter(t=>t.conversation===ref.conversationId)))return null;
  return {title:page.title,at:page.created,creation:structuredClone(page.creation)};
}
