import { startupIpc as ipcRenderer } from "./startup-ipc";
import { IPC } from "../shared/ipc-channels";
import type { FreefallApi, FreefallState } from "../shared/freefall";

export function freefallApi(overlay: boolean): FreefallApi {
  return {
    run: (action) => {
      if (action.op === "approve")
        return overlay
          ? ipcRenderer.invoke(IPC.FREEFALL_APPROVE, action)
          : Promise.reject(Error("请在确认卡中操作"));
      return ipcRenderer.invoke(IPC.FREEFALL_CONTROL, action);
    },
    subscribe: (callback) => {
      const listener = (_: unknown, s: FreefallState) => callback(s);
      ipcRenderer.on(IPC.FREEFALL_STATE, listener);
      return () => {
        ipcRenderer.removeListener(IPC.FREEFALL_STATE, listener);
      };
    },
  };
}
