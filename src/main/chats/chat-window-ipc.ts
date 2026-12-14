import { BrowserWindow } from "electron";
import { reportDesktopNetwork } from "../orchestrator/vendors/network-recovery";
import { IPC } from "../../shared/ipc-channels";
import type { IpcScope } from "../application/ipc-scope";
import { reactChatSession, reactChatWindow } from "../windows/window-state";

export function registerChatWindowIpc(ipc: IpcScope, onChatReady?: () => void): void {
  ipc.on(IPC.CHAT_MINIMIZE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize();
  });

  ipc.on(IPC.CHAT_CLOSE, (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close();
  });

  ipc.on(IPC.CHAT_TOGGLE_MAXIMIZE, (event) => {
    const senderWindow = BrowserWindow.fromWebContents(event.sender);
    if (!senderWindow) return;
    if (senderWindow.isMaximized()) {
      senderWindow.unmaximize();
    } else {
      senderWindow.maximize();
    }
  });

  ipc.handle(IPC.CHAT_IS_MAXIMIZED, (event) => {
    return BrowserWindow.fromWebContents(event.sender)?.isMaximized() ?? false;
  });

  ipc.on(IPC.CHAT_NETWORK_STATUS, (event, online: unknown) => {
    const win = reactChatWindow;
    if (!win || win.isDestroyed() || win.webContents !== event.sender || typeof online !== "boolean") return;
    reportDesktopNetwork(online);
  });

  // reactChatWindow → main：声明 ChatPage 已挂好 IPC 监听
  ipc.on(IPC.CHATS_REACT_READY, (event) => {
    const win = reactChatWindow;
    if (!win || win.isDestroyed()) return;
    if (event.sender !== win.webContents) return;
    const pending = reactChatSession.markReady();
    onChatReady?.();
    if (pending) {
      win.webContents.send(IPC.CHATS_REACT_SWITCH_SESSION, pending);
    }
  });
}
