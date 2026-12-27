import { startupIpc as ipcRenderer } from "./startup-ipc";
import { IPC } from "../shared/ipc-channels";
import type { KalinoApi, KalinoState } from "../shared/kalino";

export function kalinoApi(overlay: boolean): KalinoApi {
  return {
    run: (action) => {
      if (action.op === "approve")
        return overlay
          ? ipcRenderer.invoke(IPC.KALINO_APPROVE, action)
          : Promise.reject(Error("请在确认卡中操作"));
      return ipcRenderer.invoke(IPC.KALINO_CONTROL, action);
    },
    subscribe: (callback) => {
      const listener = (_: unknown, s: KalinoState) => callback(s);
      ipcRenderer.on(IPC.KALINO_STATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.KALINO_STATE, listener);
      };
    },
  };
}
