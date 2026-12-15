import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Select } from "antd";
import { ListFilter, RefreshCw } from "lucide-react";
import {
  isLocalModelUrl, isModelAddress, orderCatalog,
  type CatalogModel, type ModelCatalogQuery, type ModelCatalogResult,
} from "../../../../shared/model-discovery";
import { useTranslation } from "../../i18n";
import "./ModelCatalogPicker.css";

type Props = {
  query: ModelCatalogQuery;
  /** Uses the same image account for the tool model and its Responses host model. */
  onPick: (model: CatalogModel) => void;
  onPickHost?: (model: CatalogModel) => void;
  configured?: string[];
};

type Snapshot = { query: ModelCatalogQuery; result?: ModelCatalogResult; blocked?: boolean };

export function useModelCatalog(input: ModelCatalogQuery) {
  const { purpose, baseUrl, apiKey, provider, transport, imageProfileId, allowAnonymous } = input;
  const mode = input.responsesClient?.mode;
  const version = input.responsesClient?.version;
  const query = useMemo<ModelCatalogQuery>(() => ({
    purpose, baseUrl: baseUrl.trim(), apiKey: apiKey?.trim(), provider, transport, imageProfileId, allowAnonymous,
    responsesClient: mode ? {mode,version} : undefined,
  }), [purpose,baseUrl,apiKey,provider,transport,imageProfileId,allowAnonymous,mode,version]);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [manual, setManual] = useState<{query:ModelCatalogQuery}>();
  const previous = useRef<{key:string;origin:string} | undefined>(undefined);
  const canFetch = isModelAddress(query.baseUrl) && Boolean(query.apiKey || imageProfileId || allowAnonymous || isLocalModelUrl(query.baseUrl));
  const discover = window.settings?.discoverModels;
  useEffect(() => {
    if (!query.apiKey) previous.current = undefined;
    if (!canFetch || !discover) return;
    const origin = new URL(query.baseUrl).origin;
    const refresh = manual?.query === query;
    if (query.apiKey && !refresh && previous.current?.key === query.apiKey && previous.current.origin !== origin) {
      setSnapshot({query,blocked:true});
      return;
    }
    if (query.apiKey) previous.current = {key:query.apiKey,origin};
    let active=true;
    const timer = window.setTimeout(async () => {
      setSnapshot({query});
      try {
        const result = await discover({...query, refresh});
        if (active) setSnapshot({query,result});
      } catch {
        if (active) setSnapshot({query,result:{ok:false,reason:"network"}});
      }
    }, refresh ? 0 : 1100);
    return () => {active=false;window.clearTimeout(timer);};
  }, [canFetch,discover,manual,query]);
  const current = snapshot?.query === query ? snapshot : undefined;
  return {
    available: Boolean(discover), canFetch, loading: Boolean(current && !current.result && !current.blocked),
    result:current?.result, blocked:current?.blocked, refresh:()=>setManual({query}),
  };
}

const labelKey = {
  text:"modelList", image:"imageGenerationModel", vision:"visionModel",
  transcription:"catalogAsr", speech:"catalogSpeech",
};

export function ModelCatalogPicker({query,onPick,onPickHost,configured}:Props) {
  const { t } = useTranslation();
  const {available,canFetch,loading,result,blocked,refresh}=useModelCatalog(query);
  const choices = result?.ok ? result.models : undefined;
  const [chooser,hostChooser]=useMemo(() => {
    const known = new Set(configured);
    const options = (items:CatalogModel[]) => items.map(item=>({
      value:item.id, label: known.has(item.id) ? item.id + " · " + t("settingsPage.modelSettings.catalogConfigured") : item.id,
      model:item,
    }));
    return [options(orderCatalog(choices ?? [],query.purpose)),onPickHost ? options(orderCatalog(choices ?? [],"text")) : []];
  },[choices,configured,query.purpose,!!onPickHost,t]);
  if (!available) return null;
  const scope = t("settingsPage.modelSettings."+labelKey[query.purpose]);
  const message = (key:string,params?:Record<string,string|number>) => t("settingsPage.modelSettings.catalog"+key,params);
  const info = !canFetch ? message("Waiting") : blocked ? message("Changed")
    : loading ? message("Loading")
    : result?.ok ? choices?.length ? message(result.truncated?"Partial":"Ready",{count:choices.length}) : message("Empty")
    : result ? [result.status && "HTTP "+result.status,message(result.reason==="unsupported"?"Unsupported":result.reason==="timeout"?"Timeout":"Failed"),result.detail].filter(Boolean).join(" · ")
    : message("Waiting");
  const picker = (host:boolean) => {
    const target = host ? t("settingsPage.modelSettings.imageGenerationResponsesModel") : scope;
    const placeholder = query.purpose === "text" ? message("Add") : message("Select",{target});
    return <Select
      aria-label={placeholder} className="cy-catalog-select" value={undefined}
      showSearch optionFilterProp="value" placeholder={placeholder}
      options={host ? hostChooser : chooser} suffixIcon={<ListFilter size={15} aria-hidden="true" />}
      onSelect={(_value,option)=>{ (host ? onPickHost : onPick)?.(option.model); }}
    />;
  };
  return <div className="cy-model-catalog" data-purpose={query.purpose}>
    <div className="cy-model-catalog__status">
      <span role="status" aria-busy={loading} className={blocked || result?.ok === false ? "is-muted" : undefined}>{info}</span>
      <Button type="text" size="small" icon={<RefreshCw size={14} aria-hidden="true" />}
        aria-label={message("ReloadScope",{target:scope})} loading={loading} disabled={!canFetch}
        onClick={refresh}>{message("Refresh")}</Button>
    </div>
    {Boolean(choices?.length) && <div className="cy-model-catalog__options">{picker(false)}{onPickHost && picker(true)}</div>}
  </div>;
}
