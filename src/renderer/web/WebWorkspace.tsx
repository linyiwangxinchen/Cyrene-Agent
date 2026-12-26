import "@mantine/core/styles.css";
import "../ui/tokens.css";
import "../ui/fonts.css";
import "../ui/base.css";
import "../ui/theme.css";
import "../react/styles/reset.css";
import "../react/styles/react-root.css";
import { LogOut } from "lucide-react";
import { useState } from "react";
import { App } from "../react/App";
import { AppProviders } from "../react/app/providers/AppProviders";
import { WorkspaceAccountContext } from "../react/app/WorkspaceAccount";
import { useUserAvatar } from "../react/hooks/useUserAvatar";
import { getDefaultCyreneAvatarUrl } from "../react/hooks/useCyreneAvatar";
import { WebConsentGate } from "./WebConsentGate";
import { WebHostDialogs } from "./WebHostDialogs";
import { WebNotifications } from "./WebNotifications";
import { WebAudioOutput } from "./WebAudioOutput";
import "./styles.css";

interface WebWorkspaceProps {
  username?: string;
  online: boolean;
  onLogout: () => Promise<void>;
}

function AccountBar({ username, online, onLogout }: WebWorkspaceProps) {
  const avatar = useUserAvatar();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const logout = async () => {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try { await onLogout(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  };
  return <div className="cy-web-auth__bar">
    <span className="cy-web-account-avatar" data-online={online} title={online ? "在线" : "正在连接"}>
      <img src={avatar || getDefaultCyreneAvatarUrl()} alt="" width={26} height={26} />
    </span>
    <span className="cy-web-account-name" title={username}>{username}</span>
    <button type="button" disabled={busy} onClick={() => void logout()}>
      <LogOut aria-hidden="true" size={15} />{busy ? "退出中" : "退出"}
    </button>
    {failed && <span role="alert">未能退出，请重试</span>}
  </div>;
}

export function WebWorkspace(props: WebWorkspaceProps) {
  return <AppProviders>
    <WebConsentGate onDecline={props.onLogout}>
      <WorkspaceAccountContext.Provider value={<AccountBar {...props} />}>
        <div className="cy-web-auth__workspace">
          <App />
          <WebHostDialogs />
          <WebNotifications />
          <WebAudioOutput />
        </div>
      </WorkspaceAccountContext.Provider>
    </WebConsentGate>
  </AppProviders>;
}
