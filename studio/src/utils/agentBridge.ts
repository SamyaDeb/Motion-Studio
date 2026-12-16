/** Whether this server can run the person's own agent. The page says so before it draws the editor, so no panel appears and disappears. */
export const agentBridgeOffered = (): boolean =>
  globalThis.document?.head?.querySelector?.('meta[name="openmotion-agent-bridge"]') != null;
