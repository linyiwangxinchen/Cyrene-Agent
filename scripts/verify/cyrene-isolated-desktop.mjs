import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { _electron as electron } from "playwright";

const root=path.resolve(import.meta.dirname,"../..");
const require=createRequire(import.meta.url);

export const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export const get=(page,open=false)=>page.evaluate(async open=>window.companion.getPersonalLife(open),open);
export const edit=(page,action)=>page.evaluate(async action=>{
  const api=window.companion,view=await api.getPersonalLife(false);
  return api.changePersonalLife({...action,revision:view.revision});
},action);

export function respond(input,res,text){
  const msg={type:"message",id:"msg_fixture",role:"assistant",status:"completed",content:[{type:"output_text",text,annotations:[]}]};
  const base={object:"response",id:"resp_fixture",model:input.model,created_at:1};
  res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache"});
  const push=(type,data)=>res.write("event: "+type+"\ndata: "+JSON.stringify({type,...data})+"\n\n");
  push("response.created",{response:{...base,status:"in_progress",output:[]}});
  push("response.output_item.added",{output_index:0,item:{...msg,status:"in_progress",content:[]}});
  push("response.content_part.added",{item_id:msg.id,output_index:0,content_index:0,part:{...msg.content[0],text:""}});
  push("response.output_text.delta",{item_id:msg.id,output_index:0,content_index:0,delta:text});
  push("response.output_text.done",{item_id:msg.id,output_index:0,content_index:0,text});
  push("response.content_part.done",{item_id:msg.id,output_index:0,content_index:0,part:msg.content[0]});
  push("response.output_item.done",{output_index:0,item:msg});
  push("response.completed",{response:{...base,status:"completed",output:[msg],usage:{
    input_tokens:222,input_tokens_details:{cached_tokens:50},output_tokens:28,total_tokens:250}}});
  res.end();
}

/** Use a disposable directory, separate processes and only a random loopback credential in the application. */
export async function isolatedDesktop({fixture,model,version,context=1000000},run){
  const parent=await fs.realpath(os.tmpdir());
  const tmp=await fs.mkdtemp(path.join(parent,"cyrene-windows-life-"));
  const paths=Object.fromEntries(["home","appData","userData","logs","sessionData","desktop","documents","downloads",
    "pictures","music","videos","temp"].map(k=>[k,path.join(tmp,k)]));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(path|systemroot|windir|comspec|pathext|systemdrive|number_of_processors|processor_architecture)$/i.test(key)));
  Object.assign(env,{APPDATA:paths.appData,LOCALAPPDATA:paths.appData,USERPROFILE:paths.home,HOME:paths.home,TEMP:paths.temp,TMP:paths.temp,
    CYRENE_PROMPT_DUMP:"0",CYRENE_DATA_DIR:paths.userData,CYRENE_APP_ROOT:root});
  const entry=path.join(tmp,"entry.cjs");
  async function launch(){
    const app=await electron.launch({executablePath:require("electron"),args:[entry,"--user-data-dir="+paths.userData,
      "--disable-background-networking","--disable-gpu"],env,timeout:55000});
    try{
      let page;
      for(let k=0;k<240 && !page;k++){
        page=app.windows().find(w=>w.url().includes("/react/index.html"));
        if(!page)await delay(150);
      }
      assert.ok(page,"desktop chat window");
      page.setDefaultTimeout(20000);
      await page.waitForFunction(()=>typeof window.companion?.getPersonalLife==="function");
      assert.equal(await app.evaluate(({app})=>app.getPath("userData")),paths.userData);
      return {app,page};
    }catch(e){await app.close();throw e;}
  }
  const credential=randomUUID();
  const server=createServer(async(req,res)=>{
    if(req.method!=="POST" || req.url!=="/v1/responses" || req.headers.authorization!=="Bearer "+credential){
      res.writeHead(403).end();return;
    }
    try{
      const chunks=[];
      let size=0;
      for await(const piece of req){
        size+=piece.length;
        if(size>4*1024*1024)throw Error("LIFE_OVERSIZE");
        chunks.push(piece);
      }
      const input=JSON.parse(Buffer.concat(chunks).toString("utf8"));
      await fixture(input,res,req.headers.version);
    }catch{
      if(!res.headersSent)res.writeHead(400);
      res.end();
    }
  });
  try {
    for(const dir of Object.values(paths))await fs.mkdir(dir);
    await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
    const profile={id:"only",provider:"ChatGPT（OpenAI）",displayName:"本机离线测试",apiKey:credential,
      baseUrl:"http://127.0.0.1:"+server.address().port+"/v1",explicitTransport:"responses",responsesClient:{mode:"codex",version},
      contextWindowTokens:context,model,models:[model]};
    const seed=(name,value)=>fs.writeFile(path.join(paths.userData,name),JSON.stringify(value));
    await seed("app-settings.json",{petVisible:false,launchAtLogin:false,language:"zh-CN",proactiveChatMode:"off",
      momentsEnabled:false,cyreneMomentsPostingEnabled:false,cyreneMomentsReactionsEnabled:false,momentsCharacterReactionsEnabled:false,
      stickerEnabled:false,chatToolsEnabled:false,chatToneReviewEnabled:false,plugins:{},
      disclaimerAcceptedVersion:require(path.join(root,"dist/main/shared/disclaimer.js")).CURRENT_DISCLAIMER_VERSION});
    await seed("model-settings.json",{...profile,modelProfiles:[profile],defaultModelProfileId:profile.id,memoryMode:"summary",runtimeSync:"off"});
    await fs.writeFile(path.join(paths.userData,"gpu-acl-ok"),"fixture");
    await fs.writeFile(entry,`const {app,globalShortcut,session,dialog}=require("electron");
      dialog.showErrorBox=(title,message)=>{console.error(title,message);app.exit(2);};
      dialog.showMessageBox=async()=>({response:0,checkboxChecked:false});
      for(const [key,value] of Object.entries(${JSON.stringify(paths)}))app.setPath(key,value);
      app.setAppPath(${JSON.stringify(root)});
      app.setLoginItemSettings=()=>{};
      app.setAsDefaultProtocolClient=()=>false;
      globalShortcut.register=()=>true;
      app.on("browser-window-created",(_,w)=>{w.hide();w.show=w.showInactive=w.focus=()=>{};});
      const block=url=>/^https?:/i.test(url) && new URL(url).hostname!=="127.0.0.1";
      const localFetch=globalThis.fetch;
      globalThis.fetch=(url,init)=>block(url.url??url)?Promise.reject(new Error("offline")):localFetch(url,init);
      app.whenReady().then(()=>session.defaultSession.webRequest.onBeforeRequest((details,cb)=>cb({cancel:block(details.url)})));
      require(${JSON.stringify(path.join(root,"dist/main/main/index.js"))});`);
    return await run({launch});
  }finally{
    server.closeAllConnections();server.close();
    assert.ok(path.dirname(tmp)===parent && path.basename(tmp).startsWith("cyrene-windows-life-") &&
      await fs.realpath(tmp)===tmp && !(await fs.lstat(tmp)).isSymbolicLink());
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:250});
  }
}
