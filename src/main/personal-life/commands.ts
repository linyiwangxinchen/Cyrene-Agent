import { randomUUID } from "node:crypto";
import type { LifeDeskCommand, LifeDeskResult } from "../../shared/personal-life";
import { safeText } from "./activity";
import { dependencies } from "./practice";
import { MAX_EDITIONS, MAX_READINGS, MAX_WORKS, validPolicy, type DeskData } from "./store";

/** Only explicit owner actions. Neither conversation text nor a background generation can change controls. */
export function editDesk(data: DeskData, command: LifeDeskCommand, at: number): LifeDeskResult["error"] {
  switch (command.type) {
    case "configure": {
      if (!command.patch || typeof command.patch !== "object" || Array.isArray(command.patch)) return "invalid";
      const policy = { ...data.policy, ...command.patch };
      if (!validPolicy(policy)) return "invalid";
      if (!data.policy.includeConversations && policy.includeConversations) data.conversationsFrom = at;
      if (!policy.includeConversations) {
        data.works = data.works.filter(w => !w.room);
        delete data.conversationsFrom;
      }
      if(data.policy.studyReading && !policy.studyReading)data.works=data.works.filter(w=>!w.sources.some(id=>id.startsWith("exercise:")));
      if(policy.learnFromChoices===false)delete data.inquiry;
      data.policy = policy;
      break;
    }
    case "stop": break;
    case "add_reading": {
      const title = safeText(command.title, 48), text = safeText(command.text, 1800);
      if (!title || !text || /[\r\n]/.test(title)) return "invalid";
      if (data.readings.length >= MAX_READINGS) return "capacity";
      data.readings.push({id:randomUUID(), title, text, at});
      break;
    }
    case "reply": {
      const work = data.works.find(w => w.id === command.workId && !w.withdrawn && !w.sources.some(s=>s.startsWith("exercise:")));
      const text = safeText(command.text, 800);
      if (!text) return "invalid";
      if (!work || work.origin==="story" || !work.editions.some(e => e.id === command.editionId && e.by === "her")) return "missing";
      const id = randomUUID();
      if(work.origin==="self" && !work.room){
        if(data.works.length>=MAX_WORKS)return "capacity";
        // Her own draft remains available for a solo visit. Point at the exact page, not an editable copy.
        const branch=randomUUID();
        data.works.push({id:branch,title:work.title,origin:"reader",state:"open",createdAt:at,changedAt:at,
          sources:[work.id,"note:"+branch],responseTo:{workId:work.id,editionId:command.editionId},
          editions:[{id,at,by:"owner",kind:"reply",note:text,basedOn:command.editionId,reach:"private"}]});
        break;
      }
      if (work.editions.length >= MAX_EDITIONS-1) return "capacity";
      // Keep the original versions exactly as authored, including the one the owner is replying to.
      work.editions.push({ id, at, by:"owner", kind:"reply", note:text, basedOn:command.editionId, reach:"private" });
      if(!work.sources.includes("note:"+work.id))work.sources.push("note:"+work.id);
      work.changedAt = at;
      break;
    }
    case "withdraw": {
      const work = data.works.find(w => w.id === command.workId);
      if (!work) return "missing";
      const ids=dependencies(data.works,work.id);
      const withheld=new Set(data.works.filter(w=>ids.has(w.id)).flatMap(w=>w.editions.map(p=>p.id)));
      for (const item of data.works) {
        for(const e of item.editions)if(e.influence?.choice==="leave" && withheld.has(e.influence.from))delete e.influence;
        if (ids.has(item.id)) {
          item.withdrawn=true;
          for (const page of item.editions) page.reach="private";
        }
      }
      break;
    }
    case "remove": {
      if (typeof command.id !== "string" || !command.id ||
        ![...data.works,...data.readings].some(e=>e.id===command.id)) return "missing";
      const ids=dependencies(data.works,command.id);
      const deleted=new Set(data.works.filter(w=>ids.has(w.id)).flatMap(w=>w.editions.map(p=>p.id)));
      data.works=data.works.filter(w=>!ids.has(w.id));
      for(const w of data.works)for(const e of w.editions){
        if(e.trial && deleted.has(e.trial.from))delete e.trial;
        if(e.influence && deleted.has(e.influence.from))delete e.influence;
      }
      data.readings=data.readings.filter(m=>m.id!==command.id);
      break;
    }
    case "clear_press":
      delete data.press;
      break;
    case "clear_garden":
      delete data.garden;
      break;
    case "clear": {
      delete data.press;
      delete data.garden;
      data.works = []; data.readings = [];
      data.policy.automatic = false;
      if (data.policy.includeConversations) data.conversationsFrom=at;
      delete data.inquiry;delete data.ponderedAt;
      delete data.last;
      break;
    }
    default: return "invalid";
  }
  if(data.inquiry && data.inquiry.from.some(ref=>!data.works.some(w=>w.id===ref.workId && !w.withdrawn)))
    delete data.inquiry;
  if (data.inFlight && command.type!=="clear") data.last = {at,outcome:"interrupted"};
  delete data.inFlight;
  return;
}
