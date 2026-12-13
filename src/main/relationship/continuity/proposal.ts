import { HOUR, adjacent, ordinaryLine, type SharedTurn } from "./shared";

// A personal plan can include someone else. Remember the invitation as
// hers until the next real speaker accepts it. Only use short, complete,
// unqualified answers. Quoting a prefix would lose "……才怪" or a veto.
export function invitesPartner(s:string):boolean {
  return /(?:我|人家|想|要|等|就|会|准备|打算|不如|一起).{0,50}(?:请(?:你|小橘)(?:来|当|听|看|做|陪|尝)|邀请(?:你|小橘)|让(?:你|小橘)当|第一[个位]听众|(?:跟|和|同|约)(?:你|小橘)(?:一块儿?|一起|去|去看|看|聊|听|去试|吃|做|玩)|(?:咱俩|咱们|我们(?:俩)?).{0,6}(?:一起|一块儿?)|带(?:你|小橘)(?:一起|去))/u.test(s);
}

const assent=/^(?:那|就|咱们|咱俩|我们|行|嗯|好[呀啊啦]?|说好|,|\s){0,7}(?:这么说?定|这样说?定|说定|说好|一言为定|约好|成交)(?:了|啦|咯|呀|啊)?[~!。♪\s]*(?:[,。!](?:以后(?:(?:遇到|碰到|有)(?:好事|喜事|好消息|开心的事))?就(?:用|这么办|这么做|照办)(?:它|这个)?|我答应(?:你)?(?:了)?|我愿意|我很期待|我也想(?:和你)?一起|咱俩一起|一言为定|就这么说定了)[呀啊啦哦]?[~!。♪\s]*)?$/u;

export function acceptedProposal(proposal:SharedTurn, reply?:SharedTurn):string | undefined {
  if(!reply || !adjacent(proposal,reply,HOUR/2))return;
  const answer=ordinaryLine(reply.user,60);
  if(answer && assent.test(answer))return reply.user.trim();
}

export const openInvitation="我那时想邀请对方，这段话没有记下他答应。要是我还期待，可以说我自己的打算或心愿。把他来不来留给他，不替他安排，也不用向他声明还没约定。";
