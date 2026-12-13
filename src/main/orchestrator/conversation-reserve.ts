import type { SpeakingTurn } from "./conversation-evidence-core";
import { DAY,HOUR,adjacent,ordinaryLine,problemSolving,recentExchanges,shortPause,type SharedTurn } from "../relationship/continuity/shared";

// A request for a little space can change *how* she listens. It is never
// evidence of distress, a hidden motive, or a long-term preference.
const partial = /(?:不想|还没想好|不打算|不太想|不愿意|暂时不)(?:跟你|对你|跟别人|和你|把事情|一下子|现在)?(?:全说|说全|全讲|全告诉|说完|细说|细讲|说太多|说太清楚|说得太细|告诉.{0,3}全部|讲完|讲全|解释|说原因)|(?:只想|就想|只愿意|只敢|只能)(?:跟你|和你|先)?(?:讲|说|聊|提)(?:这么多|一点|一半)|先别(?:急着)?问(?:我|是谁|原因|为什么|那么多)/u;
const opensUp = /可以问|可以说|可以告诉|想说完|想好了|说完了|都告诉|问吧|问我吧|你猜|你觉得|要你猜|你先说|我想听|告诉我|你呢|你自己|你来说|听听你|撒娇|亲亲|抱抱|爱我|换个|另一个|另一件|换话题|别的事|说到这|不聊|不用等|别再|忘掉|你说说|怎么做|怎么想|[?？]/u;
const returns = /(?:又|再一次|重新|这次|照旧|还是|上次|那天|昨天).{0,10}(?:来|去|走|到|路过|经过|站|坐|等|那个|那家|那里|那间|那个地方|听|看到|看见|拿|遇见|碰见)/u;
const continues = /^(?:嗯|没啦|没什么|倒是|这回|今天|那|也|现在|可是|不过|不是|这次|但|只|其实|然后|我|,){1,5}/u;
const sameSetting=(s:string,u:string)=>{
  const anchor=u.replace(/今天|昨天|刚才|上次|那个|这个|时候|现在|又一次|一下|没什么|一个人/gu," ");
  for (const m of anchor.matchAll(/(?=([\p{Script=Han}]{3}))/gu)) {
    if (s.includes(m[1]) && !/又来到|又走到|我又在|我又到|我又来|我还是|在那里|老地方|走到了|回到了|跟你说|遇到了/u.test(m[1])) return true;
  }
  return false;
};
const quietReply="【他留的空白】对方只想说一部分，就让他留白。哪一个细节让我心里动了一下？轻轻接那一点，也可以只有一句。不追问谁或为什么，不替他补心理过程，也不要求他证实我的猜想。";

export function respectWhatIsUnsaid(u:string,recent:readonly SpeakingTurn[], personal?:{
  turns:readonly SharedTurn[]; conversation:string; now:number;
}) {
  if(shortPause.test(u) || problemSolving.test(u) || u.length>128) return "";
  if(partial.test(u) && !/可以问|尽管问|你来问|你猜|猜猜|我想听|帮我|怎么做/u.test(u)) {
    return "他正在挑自己愿意说的那一点。给他时间，不急着替他补上原因，别要求他说全，可以只应一声。";
  }
  if(opensUp.test(u)) return "";
  const last=recent.at(-1)?.user;
  const previous=last && ordinaryLine(last,135);
  if(previous && partial.test(previous)) return quietReply;
  if(!personal) return "";
  const returning=returns.test(u) ? u : previous && continues.test(u) && returns.test(previous) ? previous : "";
  if(!returning) return "";
  const local=recentExchanges(personal.turns,personal.now).filter(t=>t.conversation===personal.conversation && personal.now-t.at<=3*DAY);
  for(let i=local.length-1;i>=0;i--){
    const t=local[i];
    if(/忘掉|别记|删除|不准提|别再提|换话题|可以问|可以说|问我吧|问吧|说完了/u.test(t.user)) break;
    const line=ordinaryLine(t.user,130);
    if(!line || !partial.test(line)) continue;
    const prior=local[i-1];
    const before=prior && adjacent(prior,t,HOUR/2) ? ordinaryLine(prior.user,130) : undefined;
    // The old text never enters the response prompt. Only the user can
    // reopen the subject and only this concrete return gets a listening cue.
    if(sameSetting(line,returning) || before && sameSetting(before,returning)) {
      return quietReply+" 今天他又提到熟悉的地方或事情。听听今天变了什么，给眼前的小事添一点我的感受。无需宣告会陪他或等他开口。";
    }
  }
  return "";
}
