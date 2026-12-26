// Host-owned hook: reuses the regular run admission and permission path.
let dispatch: ((conversationId: string, messageId: string) => Promise<unknown>) | undefined;
export function setConversationBridgeDispatch(callback: typeof dispatch): void { dispatch = callback; }
export async function dispatchConversationBridgeMessage(conversationId: string, messageId: string): Promise<unknown> {
  return dispatch?.(conversationId, messageId);
}

type Steer = (conversationId: string, messageId: string, runId: string, message: string) =>
  Promise<{ ok: boolean; error?: string }>;
let steer: Steer | undefined;
export function setConversationBridgeSteer(callback?: Steer): void { steer = callback; }
export const steerConversationRun: Steer = (id, messageId, runId, text) =>
  steer?.(id, messageId, runId, text) ?? Promise.resolve({ ok: false, error: "no-active-run" });
