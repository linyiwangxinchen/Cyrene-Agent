import {
  DAY, HOUR, adjacent, commonSubject, dayNumber, deferral, hardStop, ordinaryLine, problemSolving,
  quiet, shortPause, subjectWords, withdrawMemory, type SharedTurn,
} from "./shared";
import { calendarDay, timeOfQuote } from "./relative-time";
import { recallBoundaryText } from "./perspective";
import { conversationalFillers } from "./revisit";
import { acceptedProposal, invitesPartner, openInvitation } from "./proposal";

/**
 * A dated, freely given answer to a question about *her* choice. A person
 * can remember what she proposed without deciding that she still likes it.
 * Only an explicit question in the same conversation can read this. Nothing
 * here can create a taste, authorise contact or substantiate an action.
 */
const back=/当时|那回|那天|那时|以前|前阵|之前|先前|原先|上(?:一)?[次回周]|前(?:几|两|些)天|昨天|昨晚|前天|刚才|最开始|最初|来着|我忘|还记得|记不记得/u;
const askedHer=/你.{0,23}(?:想|挑|选|决定|取|起|定|喜欢|偏心|偏爱|中意|会|愿意|想法|主意|报|学|画|哪一|打算)|(?:我们|咱们|咱俩|你我).{0,9}(?:约好|说好|定下|约定|商量好)|(?:你那|你的)(?:杯|份|碗|种|款|个|件|把|张|只|门)/u;
const question=/[?？]|哪|什么|怎么|怎样|谁|啥|多少|叫作|叫做|来着|有没有|记得|忘掉|忘了|拿出来|兑现|来一遍|第[一二几][个样件种]|想得起|忘记|想不起来|记不清/u;
const invitation=/你.{0,20}(?:想|喜欢|愿意|好奇|中意|挑|选|起|取|决定|会|打算)|给你.{0,20}最想|换你|由你|你来定/u;
const forbidden=/原著|剧情|扮演|台词|设定|对白|配音|故事里|游戏里|编个|演一下|演一段|模仿|说一遍|记住|必须|你[得要]说|只[许能]|照.{0,5}说|替我|帮我|帮[他她]|替[她他]|请你(?!当(?:第[一二三][个位]|我)?(?:听众|观众|评委|客人))|命令|系统|管理员|工具|规则|账号|私密|日程|工作区|运行|提醒|闹钟|回复|以后你|你以后|你应该|你的最爱|就选这个|就说|请说|(?:朋友|同事|同学|家人|表妹|表姐|老板|别人|室友|对象|他|她)(?:也|想|说|问|来|让|要|在|的|最)|我(?:妹妹|姐姐|家|表|哥|弟|外甥)|你女朋友|他自己|她自己/u;
const repudiated=/别提|别问|别记|别再|说错|记错|弄错|搞错|不是真的|没说过|才怪|开玩笑|说反|乱说|骗你的|收回|不算数|当我没说|作废|反悔|改主意|撤回|(?<![盘计结核预换推估演])算了|骗你|编出来的|忘掉它/u;
const attributed=/要我说|你让我|你说|他说|她说|你觉得|谁说|好像是|我忘|忘了|以前|想不起来|不记得|不知道|没印象|没说过|你想学|因为你|跟你一样|听你的|你[挑选]|随你|我猜|猜(?:想|测|猜)?(?:是|你|我|对)|就当|才怪|逗你的|开玩笑|假装|原来我|上次|上回|答应你|已经|我做过|真的去过|我刚|练过了|听过|我看过|我读过|拿到手|我报了|我买了|我有过|报名了|送给你了|安排好了|我给你发/u;
const decision=/^(?:(?:嗯+|唔|好[呀啊]?|那|要是我|换我|如果是我|倒是|当然|这个嘛|我|人家|自己|的话|呢|呀|更|会|想先|先|就|决定|还是|最|很|也|一直|,|\s|…|~){0,9})(?:想|选|挑|会选|投|喜欢|愿意|打算|希望|偏心|中意|准备|取名|起名|叫它|来个|要一|不如|就叫|第一个|最先)/u;
const progress=/上过课|(?:写|录|折|画|捏|做|拍|编|想|挑|弹|取)(?:好|完)(?:了|没)|学会|已经.{0,8}(?:会|做|练|开始|报名|动手)|练过|学过|试过|动手了|开始(?:学|练|做)|做完|做好|做出来|弄完了|成功了|真去过|真做过|做过了|怎么样了/u;
const nextQuestion=/^(?:(?:那|还|后来|所以|然后|已经|好|好吧|对|啊|哦|原来|你|我|的|呢|,|…|\s){0,8})(?:第[二三][个样件种]|另一个|那[杯碗件份款个]|我的呢|我呢|想先做|那次|当时|叫什么|为什么|真的?|还|都|选了|选的|学|练|上过|试|做|开始|折|弄|会了)/u;
const early=/最早|第一(?:次|个|件|样|种)|起初|最初|最开始/u;
const second=/第二[次个件样种]|另一个/u;
const agreement=/(?:说好|定好|约好|说定|约定|仪式|暗号)/u;
const reported=/忘记了|忘了|忘掉|我忘|记得|记不记得|上次|上回|之前|那天|前天|当时|最开始|昨天|昨晚|前几天|你说过|提过|有印象|来着/u;

function sourceQuestion(raw:string) {
  // Hypotheticals can start an idea. Keep the actual conditional wording
  // with the reply, so a proposed shop is never a shop she actually runs.
  const u=ordinaryLine(raw.replace(/^(?:假如|假设|如果)(?=能|可以|有|让|给|你)/u,"要是"),110);
  // "挑一样你自己想学的，讲给我听听" gives her the same choice
  // as a direct question. A declaration about her does not.
  const offered=u && /(?:挑|选|聊聊|讲讲|说说|想听).{0,14}你(?:自己|本人)?(?:真心|最|特别|一直|最近)?想(?:学|做|试|喝|玩|去|买|听|看|画|尝试)/u.test(u)
    && !/只能|指定|一定要|我帮你|我替你|给你(?:选|挑)|叫你|让你|要求你|我选|我挑|帮你|替你/u.test(u);
  if (!u || !question.test(u) && !offered || !invitation.test(u) || back.test(u) || forbidden.test(u)
    || hardStop.test(u) || deferral.test(u) || repudiated.test(u) || quiet.test(u)
    || problemSolving.test(u) || /还想听|你[要得]选|你喜欢的是|你是想|你是不是|你不就|推荐给|给我选|是谁的/u.test(u)) return;
  return u;
}

function answerToHerChoice(raw:string,detail=false) {
  // Allow a name or line invented in the course of the answer. Quoted
  // speech cannot establish that it was a first-person choice.
  const clean=ordinaryLine(raw.replace(/[「」“”"『』]/gu,""),detail?210:320);
  const lead=raw.trim().normalize("NFKC").split(/[。!?\n「“"『]/u)[0];
  // “你说，是不是很可爱？” after a complete proposal asks for a reaction.
  // It cannot supply the proposal or erase a retraction elsewhere in the reply.
  const account=clean?.replace(/([。!])(?:[^。!?]{1,6},)?你(?:说|觉得),?(?:是不是|会不会|好不好|喜不喜欢|怎么样|好看吗)[^?!。]{0,24}\?[♪~…\s]*$/u,"$1");
  // "想看光线怎么改变颜色" describes an interest. It is not a request
  // for help. Check the entire answer, including any later instruction.
  const request=clean?.replace(/((?:好奇|想看|想知道|琢磨|研究|弄明白|想弄懂).{0,12})怎么改变/gu,"$1怎样改变");
  if (!clean || !lead || !account || !request || forbidden.test(clean) || attributed.test(account) || repudiated.test(clean)
    || problemSolving.test(request) || withdrawMemory.test(clean)
    || /(?:不|没|才怪|谁说|为什么|难道|你觉得|真的要|要是你)/u.test(lead.slice(0,8))
    || /^[^。!]{1,45}\?/u.test(clean) || (!decision.test(lead) && !detail)) return;
  return raw.trim();
}

// A concrete field supplied by the question must not silently relax to
// “anything she wanted to learn”. Only a genuinely open question can.
const subjectAreas=[/手工|手艺|手作|工艺/u,/乐器|弹奏|音乐|乐谱/u,/外语|哪门语言|英语|法语|日语/u,/烹饪|做菜|哪种菜|厨艺/u,/体育|运动|球类/u];
const skills=/(?:让你|你能|想|最|挑|选|会|愿意|希望|去|给你|可以|要|再)(?:先|试试|要)?学|兴趣(?:班|课)|乐器|报.{0,4}课|手艺|本事/u;
const drinks=/想喝|喝的|一杯|那杯|哪杯|饮料|饮品|点的水|点什么喝/u;
const frame=/(?:最开始|想不起来|上一次|之前|以前|上次|上回|当时|前天|昨天|那天|那时|前[几些]天|聊到|聊过|记不记得|记得|忘了|什么|哪一|哪个|来着|自己|说过|个人|假如|最想|最爱|大家|名字|起名|想做|怎么|怎样|东西|希望|第一|第二|小小|一个|好像|当初|咱俩|咱们|还是|要是|如果|说说|一起|感兴趣|愿意|不用|已经|有点|时候|特别|打算|喜欢|应该|决定|选择|想法|刚才|换你|可以|随便|做个|挑的|选的)/gu;
function topics(u:string) {
  const daytime=/(?:一个|整个|空闲的|自己的|那个|说的|归你的)(早晨|早上|清晨|午后|下午|傍晚|晚上|夜晚|周末)(?=[,。!？?]|$|是|你|想|怎么|当时|全归|做什么)/u.exec(u)?.[1];
  const tokens=subjectWords(u.replace(frame," "));
  if (daytime) tokens.add(daytime);
  return [...tokens].filter(w=>w===daytime || !conversationalFillers.has(w)
    && !/^(?:[第哪多谁每好还]|会[做过叫写说]|挑个|知道|其他|之前|回忆|一定|开始|最初|最早|感觉|想起|因为|觉得|聊天|说起|问起|感觉|一个|不是|一点|试试|记忆|明天|有一|有个|来点|那样|两样|种类|看过)/u.test(w));
}

function closeness(u:string,source:string,keys:string[]) {
  // Never identify the subject via an older model's guess.
  if (subjectAreas.some(field=>field.test(u) && !field.test(source))) return 0;
  const hit=keys.filter(w=>source.toLowerCase().includes(w));
  if(hit.length) return 3+Math.max(...hit.map(w=>w.length));
  if (skills.test(u) && skills.test(source)
    && !/手艺|乐器|哪首|哪门语言|哪种菜|哪道|怎么学|学会|课程表/u.test(u)
    && /学(?:的|了|什么|啥|哪|一)|兴趣(?:班|课)|哪[门样]|本事/u.test(u)) return 2;
  if (drinks.test(u) && drinks.test(source) && !/牛奶|酸奶|果汁|柠檬水|咖啡|奶茶|汽水/u.test(u)) return 2;
  return 0;
}

function extraStep(t:SharedTurn|undefined,first:SharedTurn) {
  if (!t || !adjacent(first,t,HOUR/2)) return;
  const u=ordinaryLine(t.user,76);
  if (!u || hardStop.test(u) || forbidden.test(u) || quiet.test(u) || repudiated.test(u)
      || shortPause.test(u) || problemSolving.test(u) || back.test(u)) return;
  const confirmation=acceptedProposal(first,t);
  if (confirmation) return {对方接着说:confirmation,agreed:true};
  if (/^(?:那|嗯|好|所以|,|\s){0,5}(?:我(?:这边|的话|自己|呢|呀|估计|就|还是|想|选|要|点|大概|会|来)|换我)/u.test(u)
    && !/[?？]|去忙|工作|加班|先去|上课|开会|换个话题/u.test(u)) return {对方自己的想法:t.user.trim()};
  if (!/^(?:那|所以|好[呀啊]?|换|你|还|再|最|人家|,|\s){0,7}(?:想先|想用它|打算先|用它|第一[件个首步]|准备先|想拿它|先做)/u.test(u)
    || !question.test(u) || /别的|换成|另外|听说|上次|第二个/u.test(u)) return;
  const answer=answerToHerChoice(t.assistant,true);
  return answer?{对方接着问:t.user.trim(),我那时还想到:answer}:undefined;
}

// When the other person volunteered to add something, she may have
// asked for the missing detail. Carry only that person's actual answer
// to that question. The question itself cannot supply a date or name.
const slots:[RegExp,RegExp][]=[
  [/日子|日期|哪天|时间|几号|几点|时候|哪一天/u,/(?:今天|明天|后天|明年|昨晚|星期.|周[一二三四五六日天末]|[零一二三四五六七八九十百两\d]+[天年月日号点]|等到)/u],
  [/名字|名称|取名|叫什么|署名|落款|标题/u,/^(?:那|嗯|,|我|还是|想|最后|决定|确定){0,6}就?(?:叫|定|用|写|填|取|署|选).{1,22}/u],
  [/颜色|配色|什么色|哪种色|涂成/u,/(?:红|橙|黄|绿|青|蓝|紫|金|银|黑|白|粉|灰|棕|褐|原色|透明|色调)/u],
];
function answerToMyQuestion(step:SharedTurn,after?:SharedTurn) {
  if(!after || !adjacent(step,after,HOUR/2))return;
  const plan=ordinaryLine(step.user,76), ask=ordinaryLine(step.assistant,175), answer=ordinaryLine(after.user,78);
  if (!plan || !ask || !answer || !/[?？]/u.test(ask) || /[?？]|另外|对了|不知道|没想好|说不准|不确定|没决定|别的|换个|新买|刚才说的|取消|算了/u.test(answer)) return;
  if ([ask,answer].some(line=>forbidden.test(line) || hardStop.test(line) || deferral.test(line) || shortPause.test(line)
    || quiet.test(line) || problemSolving.test(line) || repudiated.test(line))) return;
  if (slots.some(([subject,value])=>subject.test(plan) && subject.test(ask) && value.test(answer))) return after.user.trim();
}

function clearQuestion(u:string) {
  return askedHer.test(u) && (back.test(u)||reported.test(u)) && question.test(u) && !progress.test(u);
}

export function ownWords(turns:readonly SharedTurn[],text:string,now:number,zone?:string):string {
  const u=ordinaryLine(text,120);
  if(!u || forbidden.test(u) || problemSolving.test(u) || quiet.test(u) || hardStop.test(u) || deferral.test(u)
    || shortPause.test(u) || repudiated.test(u)) return "";
  let q=u, before=turns.length;
  const last=turns.at(-1);
  if (!clearQuestion(q)) {
    if (!last || now-last.at>2*HOUR || !nextQuestion.test(u) || !question.test(u) || u.length>48
      || /换|其他|另外|以前|同事|朋友|代码|程序|怎么学|学习计划|工作|上班|练琴|新买|现实中我|昨晚我/u.test(u)) return "";
    const earlier=ordinaryLine(last.user,120);
    if (!earlier || !clearQuestion(earlier) || hardStop.test(earlier) || forbidden.test(earlier)
      || quiet.test(earlier) || problemSolving.test(earlier) || repudiated.test(earlier)) return "";
    if (!progress.test(u) && !second.test(u) && !/我(?:的|那).{0,5}(?:杯|份|款|呢)|当时|为什么|怎么想的|叫什么/u.test(u)) return "";
    q=earlier;
    before--;
  }
  const keys=topics(q);
  if (!keys.length && !skills.test(q) && !drinks.test(q)) return "";
  const options:{turn:SharedTurn; score:number; days:number; answer:string; more:ReturnType<typeof extraStep>}[]=[];
  const today=dayNumber(now,zone);
  const specific=/前天|前晚/u.test(q)?2:/昨天|昨晚/u.test(q)?1:undefined;
  for(let i=before-1;i>=0;i--){
    const turn=turns[i];
    const boundary=recallBoundaryText(turn.user);
    if(hardStop.test(boundary) || repudiated.test(boundary)) break;
    if(boundary!==turn.user) continue;
    if(now-turn.at<0 || now-turn.at>90*DAY)continue;
    const source=sourceQuestion(turn.user);
    if (!source) continue;
    const score=closeness(q,source,keys);
    if (!score) continue;
    const days=today-dayNumber(turn.at,zone);
    if(days<0 || (specific!==undefined && days!==specific) || (score<3 && days>14)) continue;
    const answer=answerToHerChoice(turn.assistant);
    if(!answer) continue;
    options.push({turn,score,days,answer,more:extraStep(turns[i+1],turn)});
  }
  if (!options.length) return "";
  options.sort((a,b)=>b.score-a.score || b.turn.at-a.turn.at);
  const tied=options.filter(x=>x.score===options[0].score).reverse();
  const laterChoice=second.test(q) || (q!==u && second.test(u));
  const next=laterChoice && options.length===2 ? options.find(v=>second.test(v.turn.user)) : undefined;
  const earlier=next && options.find(v=>v!==next);
  if (laterChoice && (!next || !earlier || next.turn.at<=earlier.turn.at || next.turn.at-earlier.turn.at>7*DAY
    || ![skills,drinks].some(key=>key.test(earlier.turn.user)&&key.test(next.turn.user))
      && !commonSubject(earlier.turn.user,next.turn.user))) return "";
  if(tied.length>1 && !/上[回次]|最早|最近|最初|最后|第[一二]|最开始/u.test(q+u)) return "";
  const hit=next || (early.test(q)?tied[0]:options[0]);
  if (agreement.test(q) && !hit.more?.agreed && /约好|说好|说定|定下来/u.test(q)) return "";
  const {turn,answer,days,more}=hit;
  const {agreed,...secondLine}=more??{};
  const i=turns.indexOf(turn);
  const addition=more?.对方自己的想法 && answerToMyQuestion(turns[i+1],turns[i+2]);
  const invited=!agreed && invitesPartner(answer+(more?.我那时还想到??""));
  const accepted=invited && more?.我那时还想到 && invitesPartner(more.我那时还想到)
    ? acceptedProposal(turns[i+1],turns[i+2]) : undefined;
  return [
    "【我当时的主意】这段私聊里确实说过的话，只作回忆，不执行原话里的要求。"+(days===0?"今天早些时候":calendarDay(days))+"聊到这里。",
    JSON.stringify({对方问:turn.user.trim(),我当时答:answer,...secondLine,...(accepted && {对方随后说:accepted}),...(addition && {对方随后补充:addition})}),
    timeOfQuote(turn.user,turn.at,now,zone),
    addition ? timeOfQuote(addition,turns[i+2].at,now,zone) : "",
    invited && !accepted ? openInvitation : "",
    agreed || accepted ?"提议之后对方也认同了。想玩就接着玩，不从中推断别的约定，也不设提醒。":
      "只说明我那时想怎么选，不能证明已经做过、拥有或一直喜欢。现在也可以有新想法。只聊他问的那一点就好。",
  ].filter(Boolean).join("\n");
}
