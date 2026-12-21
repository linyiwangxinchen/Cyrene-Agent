import { useEffect, useState } from "react";
import { Modal, Spin } from "antd";
import type { LifePageReference, SharedLifePage } from "../../../../../shared/personal-life";
import { useTranslation } from "../../../i18n";
import { LifeCreationView } from "../../settings/LifeCreationView";
import "../../settings/personal-life.css";

export default function SharedLifePageDialog({reference,close}:{reference:LifePageReference;close:()=>void}){
  const { locale }=useTranslation();
  const [page,setPage]=useState<SharedLifePage|null>();
  const {conversationId,pageId}=reference;
  useEffect(()=>{
    let active=true;
    const stop=()=>{active=false;close();};
    const hidden=()=>{if(document.hidden)stop();};
    window.addEventListener("blur",stop);
    document.addEventListener("visibilitychange",hidden);
    // No call on chat load, and no replacement with the current draft if this link has expired.
    void (async()=>{
      try{
        const value=await window.companion?.getSharedLifePage?.({kind:"life-page",conversationId,pageId});
        if(active)setPage(value??null);
      }catch{if(active)setPage(null);}
    })();
    return ()=>{
      active=false;
      window.removeEventListener("blur",stop);
      document.removeEventListener("visibilitychange",hidden);
    };
  },[conversationId,pageId]);
  const title=locale==="en"?"The version she shared":locale==="ja-JP"?"共有してくれた版":"她分享的这一版";
  const unavailable=locale==="en"?"This version is no longer available.":locale==="ja-JP"?"この版は現在表示できません。":"这一版现在无法查看。";
  return <Modal open centered width={540} footer={null} title={page?.title??title} onCancel={close}>
    <div className="cy-life cy-life__work">
      {page===undefined?<Spin/>:page?<>
        <small>{new Date(page.at).toLocaleString(locale,{hour12:false})}</small>
        <LifeCreationView creation={page.creation}/>
      </>:<p role="status">{unavailable}</p>}
    </div>
  </Modal>;
}
