// The support chat is never an AI agent's, and with Bubble Mode left on no chat of the
// widget is laid out without bubbles: News, the other bubble-free chat, is left out.
// So the agent's composer toolbar, model chip and provider popup never show either.
export const AGENT_API_AVAILABLE = false;
export const AGENT_COMPOSER_TOOLBAR_HEIGHT = 40;
export function isAgentBotPeer(..._args: unknown[]) { return false; }
export function isBubblelessChat(..._args: unknown[]) { return false; }
export function AgentModelChip(..._args: unknown[]): undefined { return undefined; }
export function AgentEffortSlider(..._args: unknown[]): undefined { return undefined; }
export function attachAgentModelMenu(..._args: unknown[]) { return () => {}; }
