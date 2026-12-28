import { contextBridge, ipcRenderer } from "electron";
import type { TrayApi, TraySnapshot } from "../shared/tray-menu";

// Sandbox preloads can require Electron, but cannot load local CommonJS modules.
function listen<T>(channel: string, callback: (value: T) => void) {
  const handle = (_event: Electron.IpcRendererEvent, data: T) => callback(data);
  ipcRenderer.on(channel, handle);
  return () => {
    ipcRenderer.removeListener(channel, handle);
  };
}
contextBridge.exposeInMainWorld("cyreneTheme", {
  get: () => ipcRenderer.invoke("ui-theme:get"),
  getRadius: () => ipcRenderer.invoke("ui-theme-radius:get"),
  onChanged: (fn: (theme: string) => void) => listen("ui-theme:changed", fn),
  onRadiusChanged: (fn: (radius: boolean) => void) => listen("ui-theme-radius:changed", fn),
});
const tray: TrayApi = {
  command: (value) => ipcRenderer.send("tray-menu:command", value),
  subscribe: (fn) => {
    const off = listen<TraySnapshot>("tray-menu:state", fn);
    ipcRenderer.send("tray-menu:ready");
    return off;
  },
};
contextBridge.exposeInMainWorld("cyreneTray", tray);
