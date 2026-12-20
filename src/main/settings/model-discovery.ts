import { createHash } from "node:crypto";
import { isLocalModelUrl, isModelAddress, type CatalogModel, type ModelCatalogQuery, type ModelCatalogResult } from "../../shared/model-discovery";
import { normalizeResponsesClient, usesCodexResponsesClient } from "../../shared/responses-client";
import { imageEndpoint, imageResponsesClient } from "../../shared/image-generation";
import { authHeaderFor } from "../orchestrator/vendors/auth";
import { getCapabilityOrOpenAI } from "../orchestrator/vendors/capabilities";
import { providerMessage, readErrorBody } from "../orchestrator/vendors/provider-message";
import { resolveResponsesClientHeaders } from "../orchestrator/vendors/responses-client-headers";

type CatalogTarget = { url: string; protocol: "vendor" | "google" | "ollama" };
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_MODELS = 2000;
const reserved = new Set([...Object.getOwnPropertyNames(Object.prototype), "prototype"]);
const object = (x: unknown): Record<string,unknown> | undefined =>
  x && typeof x === "object" && !Array.isArray(x) ? x as Record<string,unknown> : undefined;

function modelId(value: unknown): string {
  if (typeof value !== "string" || value.length > 256) return "";
  const id = value.trim();
  return reserved.has(id) || /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>"\\]/u.test(id) || /^(?:sk-|Bearer |https?:\/\/)/i.test(id) ? "" : id;
}

/** Interpret identifiers, never catalog instructions, auth hints or provider-supplied links. */
export function parseCatalog(data: unknown, google = false): CatalogModel[] | undefined {
  const body = object(data);
  const inner = object(body?.data);
  const list = [data, body?.data, body?.models, inner?.models, inner?.data, body?.items].find(Array.isArray);
  if (!list) return;
  const result = new Map<string,CatalogModel>();
  for (const raw of list) {
    const item = object(raw);
    if (item?.supported_in_api === false || item?.disabled === true || item?.available === false
      || item?.visibility === "hide" || item?.visibility === "hidden") continue;
    let id = modelId(typeof raw === "string" ? raw : item?.slug ?? item?.id ?? item?.model ?? item?.name);
    if (google) id = id.replace(/^models\//, "");
    if (!modelId(id) || result.has(id)) continue;
    const model: CatalogModel = { id };
    const context = item?.context_window ?? item?.context_length ?? item?.inputTokenLimit ?? item?.max_input_tokens;
    if (typeof context === "number" && Number.isSafeInteger(context) && context >= 4096 && context <= 100_000_000) model.contextWindowTokens = context;
    const modalities = item?.input_modalities ?? object(item?.architecture)?.input_modalities;
    if (Array.isArray(modalities) && modalities.length) model.multimodal = modalities.includes("image");
    result.set(id,model);
    if (result.size > MAX_MODELS) break;
  }
  return Array.from(result.values());
}

export function catalogTargets(input: ModelCatalogQuery): CatalogTarget[] {
  const base = new URL(input.baseUrl.trim());
  const path = base.pathname.replace(/\/+$/, "");
  const prefix = path.replace(/\/(?:chat\/completions|responses|messages|models|images(?:\/(?:edits|generations))?|audio\/(?:transcriptions|speech|translations)|embeddings|completions)$/i, "");
  const local = isLocalModelUrl(base.href) || input.allowAnonymous;
  const targets: CatalogTarget[] = [];
  function add(p: string, protocol: CatalogTarget["protocol"] = "vendor") {
    const endpoint = new URL(base.href);
    endpoint.pathname = p;
    if (!targets.some(t => t.url === endpoint.href)) targets.push({url:endpoint.href,protocol});
  }
  if (base.hostname === "generativelanguage.googleapis.com" && /^\/v1(?:beta|alpha)?(?:\/openai)?$/i.test(prefix)) {
    add(prefix.replace(/\/openai$/i,"")+"/models", "google");
    if (prefix.endsWith("/openai")) add(prefix+"/models");
    return targets;
  }
  if (local && /\/api\/(?:tags|chat|generate)$/i.test(path)) {
    add(path.replace(/\/(?:tags|chat|generate)$/i,"/tags"), "ollama");
    return targets;
  }
  const anthropic = input.transport === "anthropic";
  if (anthropic && !/\/(?:v\d+|messages|models)$/i.test(path)) add(prefix+"/v1/models");
  if (!path && base.hostname === "api.openai.com") add("/v1/models");
  add(prefix+"/models");
  if (!prefix) add("/v1/models");
  if (/\/anthropic(?:\/v1)?$/i.test(prefix)) add(prefix.replace(/\/anthropic(?:\/v1)?$/i,"")+"/v1/models");
  if (local && /^(?:\/v1)?$/.test(prefix)) add("/api/tags","ollama");
  return targets;
}

async function readCatalog(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) return;
      text += decoder.decode(value, {stream:true});
    }
    try { return JSON.parse(text + decoder.decode()); } catch { return; }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function cursorFor(data: unknown) {
  const body = object(data);
  const token = body?.nextPageToken;
  const id = body?.last_id;
  if (typeof token === "string" && token && token.length <= 2048) return ["pageToken", token] as const;
  if (body?.has_more === true && typeof id === "string" && id && id.length <= 256) return ["after_id", id] as const;
}

type Options = { fetcher?: typeof fetch; signal?: AbortSignal; timeoutMs?: number; storedImage?: { baseUrl?: string; apiKey?: string } };
async function lookup(input: ModelCatalogQuery, apiKey: string, options: Options): Promise<ModelCatalogResult> {
  const signal = AbortSignal.timeout(options.timeoutMs ?? 12_000);
  const combined = options.signal ? AbortSignal.any([signal,options.signal]) : signal;
  const fetcher = options.fetcher ?? fetch;
  const version = usesCodexResponsesClient(input.baseUrl,input.responsesClient)
    ? await resolveResponsesClientHeaders(input,combined) : {};
  const targets = catalogTargets(input);
  const capability = getCapabilityOrOpenAI(input.provider ?? "");
  const transport = input.transport ?? "openai";
  const vendorHeaders = transport === "anthropic" && capability.id === "unknown" && apiKey
    ? { "x-api-key": apiKey } : authHeaderFor(capability, apiKey, transport);
  let last: ModelCatalogResult = {ok:false,reason:"unsupported"};
  for (const target of targets) {
    const url = new URL(target.url);
    const headers: Record<string,string> = {Accept:"application/json", ...version};
    if (target.protocol === "google") headers["x-goog-api-key"] = apiKey;
    else if (url.hostname.endsWith(".openai.azure.com")) headers["api-key"] = apiKey;
    else {
      Object.assign(headers, vendorHeaders);
      if (transport === "anthropic") headers["anthropic-version"] = "2023-06-01";
    }
    if (version.version) url.searchParams.set("client_version",version.version);
    const seen = new Set<string>();
    const models = new Map<string,CatalogModel>();
    for (let page = 0; page < 5; page++) {
      combined.throwIfAborted();
      const response = await fetcher(url.href,{ method:"GET", headers, redirect:"manual", credentials:"omit", signal:combined });
      if (!response.ok) {
        const status = response.status;
        const detail = providerMessage(await readErrorBody(response), apiKey)?.slice(0,480);
        if (models.size) return {ok:true,models:[...models.values()],truncated:true};
        // A relay can expose a versioned Responses endpoint but a plain OpenAI catalog.
        // Keep the same credentials and client, and never retry access or rate errors.
        if (page === 0 && url.searchParams.has("client_version") && [400,404,422].includes(status)) {
          url.searchParams.delete("client_version");
          page--;
          continue;
        }
        if (status === 404 || status === 405 || status === 501) {
          last = {ok:false,reason:"unsupported",status,detail};
          break;
        }
        return {ok:false,reason:"http",status,detail};
      }
      const data = await readCatalog(response);
      const items = parseCatalog(data,target.protocol === "google");
      if (!items) {
        if (models.size) return {ok:true,models:[...models.values()],truncated:true};
        const error = object(data)?.error;
        if (error) return {ok:false,reason:"http",status:response.status,detail:providerMessage(error,apiKey)?.slice(0,480)};
        last = {ok:false,reason:"invalid"};
        break;
      }
      for (const model of items) {
        if (apiKey && (model.id===apiKey || (apiKey.length>=6 && model.id.includes(apiKey)))) continue;
        if (models.size >= MAX_MODELS) return {ok:true,models:[...models.values()],truncated:true};
        models.set(model.id,model);
      }
      const cursor=cursorFor(data);
      if (!cursor) return {ok:true,models:[...models.values()]};
      if (seen.has(cursor[1]) || page===4) return {ok:true,models:[...models.values()],truncated:true};
      url.searchParams.set(cursor[0],cursor[1]);
      seen.add(cursor[1]);
    }
  }
  return last;
}

/** Short-lived, per-credential results. No secret is included in a cache key, persisted or logged. */
export function createModelCatalog() {
  const pending = new Map<string,Promise<ModelCatalogResult>>();
  const cache = new Map<string,{until:number; value:ModelCatalogResult}>();
  return async function discover(request: ModelCatalogQuery, options: Options = {}): Promise<ModelCatalogResult> {
    if (!request || typeof request.baseUrl !== "string" || !isModelAddress(request.baseUrl)
        || !["text","vision","image","transcription","speech"].includes(request.purpose)) return {ok:false,reason:"address"};
    const baseUrl = request.baseUrl.trim();
    let apiKey = typeof request.apiKey === "string" ? request.apiKey.trim() : "";
    if (apiKey === "__CYRENE_LOCAL_NO_AUTH__") apiKey = "";
    if (!apiKey && request.purpose === "image" && request.imageProfileId && options.storedImage?.baseUrl?.trim() === baseUrl) {
      apiKey = options.storedImage.apiKey?.trim() ?? "";
    }
    if ((!apiKey && !request.allowAnonymous && !isLocalModelUrl(baseUrl)) || /[\r\n]/.test(apiKey) || apiKey.length > 8192)
      return {ok:false,reason:"key"};
    let responsesClient = normalizeResponsesClient(request.responsesClient);
    if (request.purpose === "image") {
      responsesClient = request.transport === "responses" || imageEndpoint(baseUrl)?.kind === "responses"
        ? imageResponsesClient(responsesClient) : { mode: "standard" };
    }
    const input: ModelCatalogQuery = {
      baseUrl, purpose: request.purpose, provider: typeof request.provider === "string" ? request.provider : "",
      transport: request.transport === "anthropic" || request.transport === "responses" ? request.transport : "openai",
      responsesClient, allowAnonymous: request.allowAnonymous === true,
    };
    const id = createHash("sha256").update(JSON.stringify([input,apiKey])).digest("hex");
    const cached = cache.get(id);
    if (!options.signal && !request.refresh && cached && cached.until > Date.now()) return cached.value;
    if (!options.signal && pending.has(id)) return pending.get(id)!;
    if (pending.size >= 6) return {ok:false,reason:"busy"};
    const result = lookup(input,apiKey,options).catch((error):ModelCatalogResult =>
      ({ok:false,reason: error?.name === "TimeoutError" || error?.name === "AbortError" ? "timeout":"network"}));
    if (options.signal) return result;
    pending.set(id,result);
    try {
      const value = await result;
      if (value.ok) {
        if (cache.size >= 24) cache.delete(cache.keys().next().value!);
        cache.set(id,{until:Date.now()+120_000,value});
      } else cache.delete(id);
      return value;
    } finally {
      pending.delete(id);
    }
  };
}
