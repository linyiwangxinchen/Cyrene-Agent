// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelCatalogQuery, ModelCatalogResult } from "../../../../shared/model-discovery";
import { useModelCatalog } from "./ModelCatalogPicker";

const base: ModelCatalogQuery = {purpose:"text", baseUrl:"https://first.invalid/v1", apiKey:"old"};
const success=(id:string):ModelCatalogResult=>({ok:true,models:[{id}]});
const discoverModels=vi.fn(async (_query:ModelCatalogQuery) => success("final"));
let state:ReturnType<typeof useModelCatalog>;
let root:Root;
const original=window.settings;

function Probe({query}:{query:ModelCatalogQuery}) {
  state=useModelCatalog(query);
  return null;
}
const render = (change:Partial<ModelCatalogQuery> = {}) =>
  act(async()=>{root.render(createElement(Probe,{query:{...base,...change}}));});
const tick = (ms=1200)=>act(async()=>{await vi.advanceTimersByTimeAsync(ms);});

beforeEach(()=>{
  vi.useFakeTimers();
  discoverModels.mockClear();
  Object.assign(globalThis,{ IS_REACT_ACT_ENVIRONMENT:true });
  Object.assign(window,{settings:{discoverModels}});
  root=createRoot(document.createElement("div"));
});
afterEach(async()=>{
  await act(async()=>{root.unmount();});
  Object.assign(window,{settings:original});
  vi.useRealTimers();
});

it("waits for both fields to settle, including key edits and manual refresh",async()=>{
  await render({apiKey:""});
  await tick();
  await render({baseUrl:"https://",apiKey:"present"});
  await tick();
  await render();
  await tick(1050);
  expect(discoverModels).not.toHaveBeenCalled();
  await render({apiKey:"final-key"});
  await tick(1000);
  expect(discoverModels).not.toHaveBeenCalled();
  await tick(100);
  expect(discoverModels).toHaveBeenCalledTimes(1);
  expect(discoverModels.mock.calls[0][0]).toMatchObject({apiKey:"final-key",refresh:false});
  expect(state.result).toEqual(success("final"));
  await act(async()=>{state.refresh();});
  await tick(0);
  expect(discoverModels.mock.calls[1][0].refresh).toBe(true);
  await render({apiKey:" "});
  expect(state.canFetch).toBe(false);
  expect(state.result).toBeUndefined();
});

it("discards stale responses when users switch accounts",async()=>{
  let resolve!:(r:ModelCatalogResult)=>void;
  discoverModels.mockImplementationOnce(()=>new Promise(r=>{resolve=r;}));
  await render();
  await tick();
  expect(state.loading).toBe(true);
  await render({baseUrl:"https://new.invalid",apiKey:"new"});
  await tick();
  expect(state.result).toEqual(success("final"));
  await act(async()=>{resolve(success("wrong"));});
  expect(state.result).toEqual(success("final"));
});

it("does not send an unchanged key to a new host during typing or after a load",async()=>{
  await render();
  await render({baseUrl:"https://second.invalid/v1"});
  await tick();
  expect(state.blocked).toBe(true);
  expect(discoverModels).not.toHaveBeenCalled();
  await act(async()=>{state.refresh();});
  await tick(0);
  expect(discoverModels).toHaveBeenCalledTimes(1);
  await render();
  await tick();
  expect(state.blocked).toBe(true);
  expect(discoverModels).toHaveBeenCalledTimes(1);
});

it("can list a masked image account and a keyless local endpoint, and clears failed requests",async()=>{
  discoverModels.mockRejectedValueOnce(new Error("unavailable"));
  await render({purpose:"image",imageProfileId:"b",apiKey:""});
  await tick();
  expect(discoverModels.mock.calls[0][0].imageProfileId).toBe("b");
  expect(state.result).toEqual({ok:false,reason:"network"});
  await render({purpose:"transcription",baseUrl:"http://127.0.0.1:9999",apiKey:""});
  await tick();
  expect(state.result).toEqual(success("final"));
  expect(state.loading).toBe(false);
});
