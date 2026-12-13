/** Private synthetic-only evaluation. No renderer, real user history, plugins or delivery. */
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CanonExperienceError } from "../../src/main/canon-experience/types";
import type { ChatRequest, ChatResponse } from "../../src/main/orchestrator/vendors/types";
import { runToneReview } from "../../src/main/orchestrator/tone-review";
import { createLiveCaller, readExperimentJson, validateReportDestination, writeExperimentReport } from "./canon-experience.ts";
import { buildEvaluationPrompt, createEvaluationPromptLoader } from "./companion-multiturn-evaluation.ts";
import { CONTINUITY_SCENARIOS, prepareContinuityTurn, type ContinuityScenario } from "./cyrene-continuity-cases";
import { TRANSFER_SCENARIOS } from "./cyrene-transfer-cases";
import { EVERYDAY_SCENARIOS } from "./cyrene-everyday-cases";
import { CROSS_DAY_SCENARIOS } from "./cyrene-cross-day-cases";
import { FRESH_SCENARIOS } from "./cyrene-fresh-cases";
import { WISH_SCENARIOS } from "./cyrene-wish-cases";
import { SHARING_SCENARIOS } from "./cyrene-sharing-cases";
import { GROWING_SCENARIOS } from "./cyrene-growing-cases";
import { NOVEL_SCENARIOS } from "./cyrene-novel-cases";
import { HORIZON_SCENARIOS } from "./cyrene-horizon-cases";
import { combineVotes, DIALOGUE_RUBRIC, dialoguePair, readVote } from "./cyrene-dialogue-review";
import { contactStudy, LIFE_SAMPLES, prepareLifeTurn } from "./cyrene-life-study";
import { IMPROVISED_SCENES, PARTNER_PROMPT, IMPROV_JUDGE, playImprovised, validPartnerMessage } from "./cyrene-improv";
import { MONTH_SCENES } from "./cyrene-month-cases";

const decks = { daily: CONTINUITY_SCENARIOS, transfer: TRANSFER_SCENARIOS, everyday: EVERYDAY_SCENARIOS, across: CROSS_DAY_SCENARIOS, fresh: FRESH_SCENARIOS, wishes: WISH_SCENARIOS, sharing: SHARING_SCENARIOS, growing: GROWING_SCENARIOS, novel: NOVEL_SCENARIOS, horizon: HORIZON_SCENARIOS };
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = (suffix:string):never => { throw new CanonExperienceError("E_CANON_STUDY_"+suffix); };
const openDecks = { improv:IMPROVISED_SCENES, month:MONTH_SCENES };
type Suite = keyof typeof decks | keyof typeof openDecks | "life";
const openSuite = (name:string): name is keyof typeof openDecks => Object.hasOwn(openDecks,name);
type Loader = ReturnType<typeof createEvaluationPromptLoader>["load"];
type Prepared = ReturnType<typeof buildEvaluationPrompt>;
type StudyCaller = Pick<ReturnType<typeof createLiveCaller>,"call"|"model"|"modelFingerprint">;
type Answer = {key:string; requestSha256:string; text:string; input?:number; output?:number; cached?:number};
type Phase = "preview" | "running" | "limit" | "complete" | "failed" | "cancelled";
interface StudyRecord {
  schema:1;
  isolatedExperiment:true;
  kind:"cyrene-synthetic-study";
  fingerprint:string;
  salt:string;
  status:Phase;
  invocations:number;
  answers:Answer[];
  results:unknown[];
  sent:0;
}

const booleans = ["--compare","--tone","--judge","--live","--resume","--reuse-prefix"];
const valued = ["--suite","--case","--max-calls","--output","--settings","--profile","--model","--api-key-env","--timeout-ms"];
export function studyOptions(argv:string[]) {
  const args = new Map<string,string>();
  for(let i=0;i<argv.length;i++){
    const key=argv[i];
    if(args.has(key)) fail("ARGUMENT");
    if(booleans.includes(key)) args.set(key,"yes");
    else if(valued.includes(key) && argv[i+1]?.trim() && !argv[i+1].startsWith("--")) args.set(key,argv[++i]);
    else fail("ARGUMENT");
  }
  const suite = (args.get("--suite") ?? "everyday") as Suite;
  if (suite !== "life" && !openSuite(suite) && !Object.hasOwn(decks,suite)) fail("SUITE");
  const live = args.has("--live"), compare=args.has("--compare"), tone=args.has("--tone"), judge=args.has("--judge");
  const resume=args.has("--resume");
  const reusePrefix=args.has("--reuse-prefix");
  if (reusePrefix && (!compare || openSuite(suite) || suite==="life")) fail("ARGUMENT");
  if (suite==="life" && (compare || tone || judge) || openSuite(suite) && tone || judge && !compare && !tone) fail("ARGUMENT");
  if (!live && (resume || valued.slice(4).some(k=>args.has(k)) || args.has("--max-calls"))) fail("LIVE_REQUIRED");
  if (live && (!args.has("--output") || !args.has("--settings") || !args.has("--max-calls"))) fail("LIVE_ARGUMENTS");
  const number = (key:string,fallback:number,min:number,max:number)=>{
    const raw=args.get(key);
    if(raw===undefined)return fallback;
    if(!/^[1-9][0-9]*$/u.test(raw)||Number(raw)<min||Number(raw)>max)fail("LIMIT");
    return Number(raw);
  };
  const cases = args.get("--case")?.split(",");
  if (cases && (new Set(cases).size!==cases.length || cases.some(id=>!/^[-A-Za-z0-9_]{1,50}$/u.test(id)))) fail("CASE");
  return {
    suite,cases,live,compare,tone,judge,resume,reusePrefix,limit:number("--max-calls",0,1,512),
    timeout:number("--timeout-ms",120000,1000,300000),output:args.get("--output"),settings:args.get("--settings"),
    profile:args.get("--profile"),model:args.get("--model"),keyEnv:args.get("--api-key-env"),
  };
}

function reference(input: Parameters<typeof buildEvaluationPrompt>[0]) {
  // Same code and Soul with the dynamic attention cue removed. This comparison
  // does not pretend to be an older release or to turn off other memory layers.
  return buildEvaluationPrompt({...input,attention:false});
}

function selectStudy(options:ReturnType<typeof studyOptions>,load:Loader) {
  const selected=options.cases && new Set(options.cases);
  const wanted=({id}:{id:string})=>!selected || selected.has(id);
  const scenarios:ContinuityScenario[]=options.suite==="life" || openSuite(options.suite) ? [] : decks[options.suite].filter(wanted);
  const improv=openSuite(options.suite) ? openDecks[options.suite].filter(wanted) : [];
  const contacts=options.suite==="life" ? contactStudy(load).filter(wanted) : [];
  const life=options.suite==="life" ? LIFE_SAMPLES.map((s,i)=>({...s,index:i})).filter(wanted) : [];
  if (selected && selected.size!==scenarios.length+improv.length+contacts.length+life.length) fail("CASE");
  const preview = [
    ...[...scenarios,...improv].map(s=>{
      const current=prepareContinuityTurn(s,[],load);
      const comparison=prepareContinuityTurn(s,[],load,reference);
      if(current.stablePrefixSha256!==comparison.stablePrefixSha256) fail("PREFIX");
      return {id:s.id,turns:s.turns.length,archived:s.archived?.length??0,visible:s.visible?.length??0,
        stable:current.stablePrefixSha256,first:current.promptSha256,reference:comparison.promptSha256};
    }),
    ...life.map(s=>({id:s.id,turns:s.steps.length,first:prepareLifeTurn(load,s.index,[]).promptSha256})),
    ...contacts.map(c=>({id:c.id,blocked:c.blocked,turns:0,first:c.blocked ? null : digest(c.plan)})),
  ];
  const turns = preview.reduce((n,item)=>n+item.turns,0);
  const pairs = (scenarios.length+improv.length)*(Number(options.compare)+Number(options.tone));
  const dynamic=improv.reduce((n,s)=>n+s.turns.filter(t=>!t).length,0);
  const maximumCalls = (turns+dynamic)*(1+Number(options.compare)+3*Number(options.tone))
    + 2*contacts.filter(c=>!c.blocked).length + (options.judge ? 2*pairs : 0);
  return {scenarios,improv,life,contacts,preview,turns,maximumCalls};
}

const capacity = Symbol("capacity");

/** An immutable request prefix makes a short run resumable, even partway through
 * a rewrite or the second (order-swapped) rating. No provider payloads are saved. */
export async function runStudy(options: ReturnType<typeof studyOptions>, root: string, caller?:StudyCaller, signal?:AbortSignal, revision="direct") {
  if (!!caller!==options.live) fail("LIVE_REQUIRED");
  const prompts=createEvaluationPromptLoader(root);
  const {scenarios,improv,life,contacts,preview,turns,maximumCalls}=selectStudy(options,prompts.load);
  const setup={suite:options.suite,compare:options.compare,tone:options.tone,judge:options.judge,revision,preview,
    ...(options.reusePrefix && {reusePrefix:true}),
    promptSources:prompts.sources(),modelFingerprint:caller?.modelFingerprint};
  const fingerprint=digest({setup,scenarios,life,
    ...(improv.length && {improv,partner:PARTNER_PROMPT,review:IMPROV_JUDGE}),rubric:options.judge ? DIALOGUE_RUBRIC : undefined});
  const file=options.output && path.resolve(options.output);
  // A content digest catches a truncated or manually changed last answer even
  // when there is no later request in the file to reveal a history mismatch.
  const seal=(r:StudyRecord)=>digest([r.schema,r.fingerprint,r.salt,r.invocations,r.answers,r.status,r.sent]);
  let saved=options.resume && file && fs.existsSync(file) ? digest(readExperimentJson(file)) : undefined;
  const validate=()=>{
    if(!file) return;
    validateReportDestination(file,options.settings ? [options.settings] : [],[],false);
    if(fs.existsSync(file)){
      const prior=readExperimentJson(file);
      if (!saved || digest(prior)!==saved) fail("OUTPUT_CHANGED");
      if(prior.kind!=="cyrene-synthetic-study" || prior.fingerprint!==fingerprint || prior.salt!==report.salt)
        fail("DIFFERENT_RUN");
    } else if(saved) {
      fail("OUTPUT_CHANGED");
    }
  };
  if(!options.resume && file && fs.existsSync(file)) fail("OUTPUT_EXISTS");
  if(options.resume && (!file || !fs.existsSync(file))) fail("NO_CHECKPOINT");
  const report:StudyRecord = options.resume ? readExperimentJson(file!) : {
    schema:1, isolatedExperiment:true, kind:"cyrene-synthetic-study", fingerprint, salt:randomBytes(20).toString("hex"),
    status:caller?"running":"preview",invocations:0,answers:[],results:[],sent:0,
  };
  validate();
  if (options.resume && (report as StudyRecord & {checkpoint?:string}).checkpoint!==seal(report)) fail("CHECKPOINT");
  if (report.schema!==1 || report.isolatedExperiment!==true || !/^[a-f0-9]{40}$/u.test(report.salt)
    || !Number.isSafeInteger(report.invocations) || report.invocations<0 || report.sent!==0 || !Array.isArray(report.answers)
    || report.answers.length>maximumCalls || report.answers.some(a=>!a || typeof a.text!=="string" || !a.text.trim()
      || a.text.length>64000 || typeof a.key!=="string" || !/^[a-f0-9]{64}$/u.test(a.requestSha256))) fail("CHECKPOINT");
  let used=0,cursor=0;
  const save=(status:Phase)=>{
    report.status=status;
    if (file) {
      const payload={...report,setup,checkpoint:seal(report)};
      writeExperimentReport(file,payload,validate);
      saved=digest(payload);
    }
    return {status,suite:options.suite,selected:preview.map(p=>p.id),turns,maximumCalls,calls:used,
      completed:report.results.length,sent:0,totalCalls:report.invocations,fingerprint};
  };
  if (!caller) return save("preview");
  if (!options.resume) save("running");
  report.results=[];
  let failure:unknown;
  const request = async (key:string, req:ChatRequest, cancel:AbortSignal|undefined=signal):Promise<ChatResponse>=>{
    if (signal?.aborted || cancel?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
    const body={...req,model:caller.model,stream:true};
    const requestSha256=digest(body);
    let entry=report.answers[cursor];
    if(entry) {
      if(entry.key!==key || entry.requestSha256!==requestSha256) fail("REQUEST_DRIFT");
    } else {
      if(used>=options.limit) throw capacity;
      validate();
      used++; report.invocations++;
      const response=await caller.call(body,cancel);
      if(signal?.aborted || cancel?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
      if(!response.text.trim() || response.text.length>64000 || response.toolCalls.length || response.refusal) fail("RESPONSE");
      if(key.includes("/partner/") && !validPartnerMessage(response.text)) fail("PARTNER");
      if(key.includes("/judge/")) {
        try {readVote(response.text);} catch {fail("INVALID_VOTE");}
      }
      entry={key,requestSha256,text:response.text,input:response.usage?.input,output:response.usage?.output,cached:response.usage?.cachedInput};
      report.answers.push(entry);
      save("running");
    }
    cursor++;
    return {text:entry.text,assistantMessage:{role:"assistant",content:entry.text},toolCalls:[],finishReason:"stop",raw:null};
  };
  const chat=(p:Prepared):ChatRequest=>({model:caller.model,messages:p.messages,promptLayers:p.metadata,stream:true,maxTokens:4096});
  const compare=async(s:ContinuityScenario,left:string[],right:string[],name:string)=>{
    if(!options.judge) return;
    if(left.every((value,i)=>value===right[i])) return {unchanged:true};
    const scores=[];
    for(const [i,pair] of dialoguePair(s,left,right,report.salt).entries()){
      const answer=await request(s.id+"/"+name+"/judge/"+i,{model:caller.model,messages:pair.messages,stream:true,maxTokens:4096});
      const vote=readVote(answer.text);
      scores.push({leftIsA:pair.leftIsA,vote});
    }
    return {picks:combineVotes(scores),scores};
  };
  async function dialogue(s:ContinuityScenario){
    const current:string[]=[], control:string[]=[], reviewed:string[]=[];
    const reviewStatus:string[]=[];
    let shared=0;
    let sharedHistory=true;
    for(const [i,text] of s.turns.entries()){
      const turn=s.id+"/"+i;
      const baseline=options.compare ? chat(prepareContinuityTurn(s,control,prompts.load,reference)) : undefined;
      const earlier=baseline && await request(turn+"/control",baseline);
      if (earlier) control.push(earlier.text);
      const prompt=chat(prepareContinuityTurn(s,current,prompts.load));
      // A different random sample of the very same request can influence
      // every subsequent answer. Share only an identical, unbroken prefix.
      const reuse=options.reusePrefix && shared===i && baseline && digest(baseline)===digest(prompt);
      const draft=reuse && earlier ? earlier : await request(turn+"/current",prompt);
      if (reuse) shared++;
      current.push(draft.text);
      if(options.tone){
        // After a rewrite, the following turn must see what this arm actually said.
        const next=sharedHistory ? prompt : chat(prepareContinuityTurn(s,reviewed,prompts.load));
        const candidate=sharedHistory ? draft : await request(turn+"/tone-draft",next);
        let stage=0;
        const tone=await runToneReview({request:next,draft:candidate,currentUserText:text,timeoutMs:options.timeout,signal,
          generate:async(req,{signal:local})=>{
            const cancel=signal ? AbortSignal.any([signal,local]) : local;
            try {return await request(turn+"/tone/"+stage++,req,cancel);}
            catch (err) {failure=err;throw err;}
          }});
        // The application falls back silently. An experiment should instead preserve
        // its checkpoint and distinguish model failure from an unchanged review.
        if(failure) throw failure;
        if(signal?.aborted) throw new CanonExperienceError("E_CANON_CANCELLED");
        if(tone.status==="timed_out") fail("REVIEW_TIMEOUT");
        reviewStatus.push(tone.status);
        reviewed.push(tone.text);
        sharedHistory=sharedHistory && tone.text===draft.text;
      }
    }
    return {id:s.id,family:s.family,user:s.turns,current,
      ...(options.reusePrefix && {shared}),
      ...(s.returns && {returns:s.returns}),
      ...(options.compare && {control,attentionVotes:await compare(s,control,current,"attention")}),
      ...(options.tone && {reviewed,reviewStatus,toneVotes:await compare(s,current,reviewed,"tone")})};
  }
  try {
    for(const s of scenarios) report.results.push(await dialogue(s));
    for(const s of improv) report.results.push(await playImprovised(s,{
      model:caller.model,request,compare:options.compare,judge:options.judge,salt:report.salt,
      prepare:(scene,replies,old)=>chat(prepareContinuityTurn(scene,replies,prompts.load,old?reference:buildEvaluationPrompt)),
    }));
    for(const s of life) {
      const answers:string[]=[];
      for(const [i] of s.steps.entries()){
        const prompt=prepareLifeTurn(prompts.load,s.index,answers);
        answers.push((await request(s.id+"/"+i,chat(prompt))).text);
      }
      report.results.push({id:s.id,user:s.steps,current:answers});
    }
    for(const contact of contacts){
      if(contact.blocked){report.results.push({id:contact.id,blocked:true});continue;}
      const plan = contact.parsePlan((await request(contact.id+"/plan",{
        model:caller.model,stream:true,maxTokens:8192,messages:contact.plan,
      })).text);
      const preview = plan.kind==="send" ? contact.parseReply((await request(contact.id+"/compose",{
        model:caller.model,stream:true,maxTokens:8192,messages:contact.compose(plan.text),
      })).text) : undefined;
      report.results.push({id:contact.id,plan,preview});
    }
    if(cursor!==report.answers.length) fail("REQUEST_DRIFT");
    return save("complete");
  }catch(error){
    if(error===capacity) return save("limit");
    if(error instanceof CanonExperienceError && error.code==="E_CANON_STUDY_REQUEST_DRIFT") throw error;
    if(signal?.aborted) return save("cancelled");
    if(used) save("failed");
    throw error;
  }
}

export async function runStudyCli(argv:string[],root:string,revision:string) {
  const options=studyOptions(argv);
  const caller=options.live ? createLiveCaller(options.settings!,options.profile,options.timeout,8192,
    options.model,undefined,undefined,options.keyEnv) : undefined;
  const abort=new AbortController();
  const cancel=()=>abort.abort();
  process.once("SIGINT",cancel);
  process.once("SIGTERM",cancel);
  try { return await runStudy(options,root,caller,abort.signal,revision); }
  finally {
    process.removeListener("SIGINT",cancel);
    process.removeListener("SIGTERM",cancel);
  }
}
