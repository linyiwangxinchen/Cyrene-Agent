import { describe,expect,it } from "vitest";
import { privateConversationAttention } from "../orchestrator/conversation-attention";
import { DAY,type SharedTurn } from "../relationship/continuity/shared";

const now=Date.parse("2026-11-09T20:00:00+08:00");
const invitation="今晚想听你讲一件在翁法罗斯的日常小事。";
const classroom="本来想偷偷学会占卜，给大家一个惊喜。白厄一眼就认出了我看的书。";
const bug="一只若虫停在倒伏的麦穗上，太阳一照，亮晶晶的。";
const ask=(text:string,turns:SharedTurn[]=[],visible:SharedTurn[]=[],settings:Record<string,boolean>={})=>{
  const messages=visible.flatMap(t=>[{role:"user",content:t.user},{role:"assistant",content:t.assistant}]);
  return privateConversationAttention({text,messages:[...messages,{role:"user",content:text}]},{
    memory:settings.memory!==false,now,conversationId:"c",storyRecall:settings.global,
    view:{turns,enabled:true,habits:true,tastes:[],storyRecall:settings.story!==false,spontaneous:false},
  });
};
const pair=(days:number,assistant:string,user=invitation):SharedTurn=>({at:now-days*DAY,user,assistant,conversation:"c",id:"q"+days});
const first=pair(4,classroom),second=pair(3,bug);
describe("a story she has already told this person",()=>{
  it("on separate evenings defaults to an untold moment, and honours an explicit request to hear it again",()=>{
    expect(ask(invitation)).toContain("偷学占卜");
    expect(ask(invitation,[first])).toContain("麦穗上的若虫");
    expect(ask(invitation,[first,second])).toContain("秋千边的落叶");
    expect(ask("上次你讲的那件往事，再讲一遍吧。",[first,second])).toContain("麦穗上的若虫");
    expect(ask("想再听一次你以前讲的偷学占卜那件事。",[first,second])).toContain("偷学占卜");
    expect(ask("说说迷迷偷学占卜的时候。",[first,second])).toContain("偷学占卜");
    expect(ask("你小时候的事，再讲一段吧。",[first,second])).toContain("秋千边的落叶");
  });
  it("keeps the latest specific detail and the next requested story stable as visible turns commit",()=>{
    const more={...second,at:first.at+60_000,user:"再讲一个吧。"};
    expect(ask("后来是谁撞见的？",[first],[first])).toContain("偷学占卜");
    expect(ask("后来谁看到了？",[first,second],[second])).toContain("麦穗上的若虫");
    expect(ask("再讲一个吧。",[first],[first])).toContain("麦穗上的若虫");
    expect(ask("再讲一个吧。",[first,more],[first,more])).toContain("秋千边的落叶");
    expect(ask(invitation,[first,more])).toContain("秋千边的落叶");
    expect(ask(invitation,[first,{...more,at:second.at}])).toContain("麦穗上的若虫");
    expect(ask(invitation,[{...first,position:2},{...more,position:5}])).toContain("麦穗上的若虫");
    expect(ask("再讲一个吧。",[first,second])).not.toContain("昔涟的往事");
    expect(ask("说点别的。",[first,second],[second])).not.toContain("昔涟的往事");
  });
  it("uses a verified reply only to select a canon note after an invitation, never to expand the event",()=>{
    const bad=pair(2,classroom+"那天我还得到了一只会说话的小青蛙。");
    const p=ask("你之前给我讲过的那段往事，还想听一遍。",[bad]);
    expect(p).toContain("占卜");
    expect(p).not.toContain("青蛙");
    for(const turn of [pair(2,classroom,"午饭吃了啥？"),pair(2,"讲的是一只小青蛙。"),
      pair(2,"偷偷学占卜这件事我想不起来。"),pair(2,"我还想给你讲偷学占卜的事。下次吧。"),
      pair(2,classroom,"不要讲你在翁法罗斯的往事。"),pair(2,classroom,"咱俩编个你在翁法罗斯的故事吧。"),
      pair(2,classroom,"你上次说的海边车票呢？"),{...first,conversation:"d"},{...first,at:now-100*DAY},
      {...first,at:now+DAY}]) {
      expect(ask(invitation,[turn]),turn.user+turn.assistant).toContain("偷学占卜");
    }
    expect(ask(invitation,[first],[],{memory:false})).toContain("偷学占卜");
    for(const settings of [{global:false},{story:false}]) expect(ask(invitation,[first],[],settings)).not.toContain("昔涟的往事");
    expect(ask("想听上回那件往事，再讲一遍吧。")).not.toContain("偷学占卜");
    expect(ask("那本书我想再看一次。",[first])).not.toContain("昔涟的往事");
  });
});
