// Host-owned hook: reuses the regular run admission and permission path.
let dispatch: ((conversationId: string, messageId: string) => Promise<unknown>) | undefined;
export function setConversationBridgeDispatch(callback: typeof dispatch): void { dispatch = callback; }
export async function dispatchConversationBridgeMessage(conversationId: string, messageId: string): Promise<unknown> {
  return dispatch?.(conversationId, messageId);
}
