import { contextBridge, ipcRenderer } from "electron";
import { IPC } from "../shared/ipc-channels";
import { kalinoApi } from "./kalino";
contextBridge.exposeInMainWorld("kalino", kalinoApi(true));
contextBridge.exposeInMainWorld("cyreneTheme", {
  get: () => ipcRenderer.invoke(IPC.UI_THEME_GET),
  getRadius: () => ipcRenderer.invoke(IPC.UI_THEME_RADIUS_GET),
  onChanged: (callback: (theme: string) => void) => {
    ipcRenderer.on(IPC.UI_THEME_CHANGED, (_, value) => callback(value));
  },
  onRadiusChanged: (callback: (radius: boolean) => void) => {
    ipcRenderer.on(IPC.UI_THEME_RADIUS_CHANGED, (_, value) => callback(value));
  },
});
