import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { Cat, Gamepad2, Lightbulb, MessageCircle, Music, Power, Settings, Square } from "lucide-react";
import type { TrayApi, TraySnapshot } from "../../shared/tray-menu";
import "../ui/theme";
import "./style.css";

declare global {
  interface Window {
    cyreneTray: TrayApi;
  }
}
const api = window.cyreneTray;
const avatar = new URL("../avatars/cyrene-avatar.webp", document.baseURI).href;

function TrayMenu() {
  const [state, update] = useState<TraySnapshot>();
  useEffect(() => api.subscribe(update), []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") return api.command("dismiss");
      const buttons = [...document.querySelectorAll("button")];
      if (!buttons.length) return;
      const current = buttons.findIndex((b) => b === document.activeElement);
      if (event.key === "Enter") {
        event.preventDefault();
        if (!event.repeat) buttons[Math.max(current, 0)].click();
        return;
      }
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      event.preventDefault();
      const index =
        event.key === "ArrowUp"
          ? current <= 0
            ? buttons.length - 1
            : current - 1
          : (current + 1) % buttons.length;
      buttons[index].focus();
    };
    const reset = () => {
      if (document.activeElement instanceof HTMLButtonElement) document.activeElement.blur();
    };
    window.addEventListener("keydown", key);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", reset);
    };
  }, []);
  if (!state) return null;
  return (
    <main aria-label="昔涟托盘菜单">
      <header>
        <span className="portrait">
          <img src={avatar} alt="" />
        </span>
        <strong>昔涟</strong>
        <span className="version">v{state.version}</span>
      </header>
      <button className="control" onClick={() => api.command("desktop")}>
        {state.active ? <Square /> : <Gamepad2 />}
        <span>{state.active ? "停止操控" : "桌面操控"}</span>
        {state.shortcut && <kbd title={state.shortcut}>{state.shortcut}</kbd>}
        <small>
          {state.active ? <i /> : <Lightbulb />}
          {state.active ? "点击立即停手" : "在桌面输入或说出指令"}
        </small>
      </button>
      <button title="单击托盘图标也可打开聊天窗口" onClick={() => api.command("chat")}>
        <MessageCircle />
        打开聊天窗口
      </button>
      <button onClick={() => api.command("music")}>
        <Music />
        打开音乐播放器
      </button>
      <button onClick={() => api.command("settings")}>
        <Settings />
        设置
      </button>
      <button role="switch" aria-checked={state.petVisible} onClick={() => api.command("pet")}>
        <Cat />
        {state.petVisible ? "隐藏桌宠" : "显示桌宠"}
        <span className="switch" />
      </button>
      <footer>
        <button onClick={() => api.command("quit")}>
          <Power />
          退出
        </button>
      </footer>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<TrayMenu />);
