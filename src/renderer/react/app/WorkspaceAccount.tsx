import { createContext, useContext, type ReactNode } from "react";

/** Empty on Electron. Web renders its account controls in the active header. */
export const WorkspaceAccountContext = createContext<ReactNode>(null);
export function WorkspaceAccount() {
  return useContext(WorkspaceAccountContext);
}
