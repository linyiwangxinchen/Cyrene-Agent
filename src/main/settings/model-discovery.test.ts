import { describe, it, expect, vi } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { catalogTargets, createModelCatalog, parseCatalog } from "./model-discovery";
import { isModelAddress, orderCatalog, type ModelCatalogQuery } from "../../shared/model-discovery";
import { PROVIDER_CAPABILITIES } from "../orchestrator/vendors/capabilities";

const q: ModelCatalogQuery = { baseUrl:"https://gateway.test/api/v1", apiKey:"unit-secret", purpose:"text" };
const found = {data:[{id:"main"},{id:"second"}]};
const request = (path: string, extra: Partial<ModelCatalogQuery> = {}) =>
  catalogTargets({...q,baseUrl:"https://gateway.test"+path,...extra}).map(t=>new URL(t.url).pathname);
describe("provider catalog discovery",()=>{
  it.each([
    ["/v1/chat/completions","/v1/models"],["/api/v3/responses/","/api/v3/models"],["/images/edits","/models"],
    ["/v1/images/generations","/v1/models"],["/v1/audio/transcriptions","/v1/models"],["/v1/audio/speech","/v1/models"],
    ["/anthropic/v1/messages","/anthropic/v1/models"],["/compatible-mode/v1","/compatible-mode/v1/models"],["/v4/models","/v4/models"],
  ])("removes only the service suffix of %s",(path,models)=>expect(request(path)[0]).toBe(models));
  it("understands OpenAI, Codex, native models and local aliases without guessing missing capabilities",()=>{
    expect(parseCatalog({models:[{slug:"gpt-custom",context_window:128000,input_modalities:["text","image"]},{slug:"hidden",visibility:"hide"},{slug:"not-api",supported_in_api:false},{slug:"gpt-custom"}]}))
      .toEqual([{id:"gpt-custom",contextWindowTokens:128000,multimodal:true}]);
    expect(parseCatalog({data:{models:["a/b:latest",{model:"custom"}, {name:"llama:instruct"}]}})).toEqual([{id:"a/b:latest"},{id:"custom"},{id:"llama:instruct"}]);
    expect(parseCatalog(["__proto__","  ","bad\nid","constructor","<html>",{id:5},{display_name:"no"},{id:"x",disabled:true}])).toEqual([]);
    expect(orderCatalog([{id:"text"},{id:"gpt-image-x"},{id:"private"}],"image").map(x=>x.id)).toEqual(["gpt-image-x","text","private"]);
  });
  it("uses the selected transport's real auth, sends the configured Responses version and avoids completions",async()=>{
    const fetcher=vi.fn(async (_url: string | URL | Request,_init?:RequestInit)=>Response.json(found));
    await createModelCatalog()({...q,transport:"responses",responsesClient:{mode:"codex",version:"2.3.4"}},{fetcher});
    const [url,init]=fetcher.mock.calls[0];
    expect(String(url)).toBe(q.baseUrl+"/models?client_version=2.3.4");
    expect(init).toMatchObject({method:"GET",headers:{Authorization:"Bearer unit-secret",version:"2.3.4"},redirect:"manual"});
    expect(init?.body).toBeUndefined();
    const profile=PROVIDER_CAPABILITIES.find(p=>p.id==="claude")!;
    await createModelCatalog()({...q,provider:profile.displayName,transport:"anthropic"},{fetcher});
    expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({"x-api-key":"unit-secret","anthropic-version":"2023-06-01"});
  });
  it("handles strict relays and never changes identity after a refused catalog",async()=>{
    const input = {...q,transport:"responses",responsesClient:{mode:"codex",version:"2.3.4"}} as const;
    const fetcher=vi.fn(async (_url:string|URL|Request,_init?:RequestInit)=>Response.json(found));
    fetcher.mockResolvedValueOnce(new Response("unknown query parameter",{status:422}));
    expect(await createModelCatalog()(input,{fetcher})).toMatchObject({ok:true,models:found.data});
    expect(fetcher.mock.calls.map(c=>c[0])).toEqual([q.baseUrl+"/models?client_version=2.3.4",q.baseUrl+"/models"]);
    expect(fetcher.mock.calls[0][1]?.headers).toEqual(fetcher.mock.calls[1][1]?.headers);
    for (const status of [401,403,429]) {
      fetcher.mockClear().mockResolvedValueOnce(new Response("denied",{status}));
      expect(await createModelCatalog()(input,{fetcher})).toMatchObject({ok:false,status});
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
  });
  it("uses image Responses compatibility across hosts without changing text or Images discovery", async () => {
    const fetcher=vi.fn(async (_url:string|URL|Request,_init?:RequestInit)=>Response.json(found));
    const discover=createModelCatalog();
    const request={...q,baseUrl:q.baseUrl+"/pictures/responses/",transport:"responses",responsesClient:{mode:"standard",version:"2.3.4"}} as const;
    await discover({...request,purpose:"image"},{fetcher});
    expect(String(fetcher.mock.calls[0][0])).toBe(q.baseUrl+"/pictures/models?client_version=2.3.4");
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({version:"2.3.4",Originator:"Codex Desktop",
      "User-Agent":expect.stringContaining("Codex Desktop/2.3.4 ("),Authorization:"Bearer unit-secret"});
    await discover({...request,purpose:"image",baseUrl:q.baseUrl},{fetcher});
    expect(String(fetcher.mock.calls[1][0])).toBe(q.baseUrl+"/models?client_version=2.3.4");
    await discover({...request,purpose:"image",transport:undefined},{fetcher});
    expect(fetcher.mock.calls[2][1]?.headers).toMatchObject({version:"2.3.4",Originator:"Codex Desktop"});
    await discover(request,{fetcher});
    await discover({...q,purpose:"image",responsesClient:{mode:"codex",version:"2.3.4"}},{fetcher});
    for (const [url,init] of fetcher.mock.calls.slice(3)) {
      expect(String(url)).not.toContain("client_version");
      expect(init?.headers).not.toHaveProperty("x-codex-window-id");
    }
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it("keeps pagination on the same origin and handles Gemini resource names",async()=>{
    const fetcher=vi.fn(async (_url:string|URL|Request,_init?:RequestInit)=>Response.json({models:[{name:"models/gemini-flash",inputTokenLimit:65536}]}));
    fetcher.mockResolvedValueOnce(Response.json({models:[{name:"models/first"}],nextPageToken:"https://other.invalid/p?a=b"}));
    const result=await createModelCatalog()({...q,baseUrl:"https://generativelanguage.googleapis.com/v1beta/openai"},{fetcher});
    expect(result).toEqual({ok:true,models:[{id:"first"},{id:"gemini-flash",contextWindowTokens:65536}]});
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({"x-goog-api-key":"unit-secret"});
    expect(new URL(String(fetcher.mock.calls[1][0])).origin).toBe("https://generativelanguage.googleapis.com");
  });
  it("falls back only for compatible routes and does not forward a key across redirects",async()=>{
    const routes:string[]=[];
    const srv=createServer((req,res)=>{
      routes.push(req.url!);
      if(req.url==="/models") return res.writeHead(404).end();
      if(req.url==="/v1/models") return res.writeHead(200).end(JSON.stringify(found));
      res.writeHead(302,{location:"/v1/models"}).end();
    }).listen(0,"127.0.0.1");
    await once(srv,"listening");
    try {
      const baseUrl="http://127.0.0.1:"+(srv.address() as {port:number}).port;
      expect(await createModelCatalog()({...q,baseUrl})).toMatchObject({ok:true,models:found.data});
      expect(await createModelCatalog()({...q,baseUrl:baseUrl+"/proxy"})).toMatchObject({ok:false,status:302});
      expect(routes).toEqual(["/models","/v1/models","/proxy/models"]);
    } finally {srv.closeAllConnections();srv.close();}
  });
  it("supports Ollama with no API key and treats the local sentinel as empty",async()=>{
    const fetcher=vi.fn(async(_url:string|URL|Request,_init?:RequestInit)=>Response.json({models:[{name:"local:7b"}]}));
    fetcher.mockResolvedValueOnce(new Response("",{status:404}));
    const r=await createModelCatalog()({...q,baseUrl:"http://127.0.0.1:11434/v1",apiKey:"__CYRENE_LOCAL_NO_AUTH__"},{fetcher});
    expect(r).toMatchObject({ok:true,models:[{id:"local:7b"}]});
    expect(fetcher.mock.calls[1][0]).toBe("http://127.0.0.1:11434/api/tags");
    expect(fetcher.mock.calls[1][1]?.headers).not.toHaveProperty("Authorization");
  });
  it("never substitutes a text key for the masked image key or reuses it on a new URL",async()=>{
    const request:ModelCatalogQuery={...q,apiKey:"",purpose:"image",imageProfileId:"a"};
    const fetcher=vi.fn(async(_url:string|URL|Request,_init?:RequestInit)=>Response.json(found));
    const opts={fetcher,storedImage:{baseUrl:q.baseUrl,apiKey:"private-image"}};
    const service=createModelCatalog();
    expect((await service(request,opts)).ok).toBe(true);
    expect(fetcher.mock.calls[0][1]?.headers).toMatchObject({Authorization:"Bearer private-image"});
    expect((await service({...request,baseUrl:q.baseUrl+"/changed"},opts)).ok).toBe(false);
    expect((await service({...request,purpose:"text"},opts)).ok).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("deduplicates in-flight calls and successful results per key, but respects refresh",async()=>{
    const service=createModelCatalog(),fetcher=vi.fn(async()=>Response.json(found));
    await Promise.all([service(q,{fetcher}),service(q,{fetcher})]);
    await service(q,{fetcher});expect(fetcher).toHaveBeenCalledTimes(1);
    await service({...q,apiKey:"another"},{fetcher});await service({...q,refresh:true},{fetcher});
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it("keeps diagnostics, redacts echoes, and does not retry hard errors",async()=>{
    const service=createModelCatalog(),fetcher=vi.fn(async()=>new Response("Forbidden",{status:403}));
    expect(await service(q,{fetcher})).toMatchObject({ok:false,status:403,detail:"Forbidden"});
    expect(fetcher).toHaveBeenCalledTimes(1);
    fetcher.mockResolvedValueOnce(new Response("denied unit-secret",{status:401}));
    expect(JSON.stringify(await service(q,{fetcher}))).not.toContain("unit-secret");
    fetcher.mockResolvedValueOnce(Response.json({data:[{id:"unit-secret"}]}));
    expect(JSON.stringify(await service(q,{fetcher}))).not.toContain("unit-secret");
  });
  it("rejects unsafe addresses, cancellation and oversized data without throwing to settings",async()=>{
    expect(["file:///test","https://me:secret@host/api","https://host/?token=t","javascript:void(0)"].some(isModelAddress)).toBe(false);
    const fetcher=vi.fn(async()=>new Response(" ".repeat(2097153)));
    expect(await createModelCatalog()(q,{fetcher,signal:AbortSignal.abort()})).toEqual({ok:false,reason:"timeout"});
    expect(fetcher).not.toHaveBeenCalled();
    expect(await createModelCatalog()(q,{fetcher})).toMatchObject({ok:false,reason:"invalid"});
  });
});
