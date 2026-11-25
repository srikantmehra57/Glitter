export const CHATGPT_PROVIDER_ID = "chatgpt";
export const CHATGPT_API_ROOT = "https://api.openai.com/v1";
export const CHATGPT_USAGE_URL = "https://chatgpt.com/settings/usage";

/** Only this account summary crosses into the renderer. */
export type ChatGptStatus = {
  activeId: string | null;
  accounts: { id: string; label: string; signedIn: boolean; planEnabled: boolean }[];
  pending: boolean;
  error: string | null;
};

export function activeChatGptPlan(status: ChatGptStatus | null | undefined): string | null {
  return status?.accounts.some((account) => account.id === status.activeId && account.planEnabled) ? status.activeId : null;
}
