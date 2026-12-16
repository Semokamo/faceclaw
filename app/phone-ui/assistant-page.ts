/**
 * The phone's "Assistant" page: which model answers (Hey Even, AI Chat, the other AI
 * features), switched in one tap and back as easily: your AI server, the on-phone model,
 * Gemini, or Auto. Other models (Claude, OpenAI) stay in the glasses' Settings > Assistant.
 */
import {
  ASSISTANT_MODEL_CHOICES,
  assistantModelLabel,
  GEMINI_API_BASE_URL,
  GEMINI_DEFAULT_MODEL,
  type AssistantModel,
} from "../assistant/models";
import {
  assistantModelSetting,
  assistantOpenAiCompatibleUrlSetting,
  geminiApiKeySetting,
  geminiKey,
  geminiModelSetting,
  googleCloudApiKeySetting,
  onAnySettingChanged,
} from "../ui/dashboard-settings";
import { openModelPage } from "./ai-server-settings";
import { openSettingsPage, openTextPage, type SettingsRow } from "./settings-list";

type Choice = { model: AssistantModel; label: string; detail: string };

/** The choices this page offers, in order; the on-phone model only where the phone can run it. */
function choices(): Choice[] {
  const all: Choice[] = [
    { model: "openai-compatible", label: "Your AI server", detail: assistantOpenAiCompatibleUrlSetting.get().trim() ? "Set up on the AI server page" : "Not set up yet (AI server page)" },
    { model: "qwen", label: "On-phone", detail: "Offline; simple requests" },
    { model: "gemini", label: "Gemini", detail: geminiKey() ? geminiModelSetting.get().trim() || GEMINI_DEFAULT_MODEL : "Needs a key (below)" },
    { model: "auto", label: "Auto", detail: "A cloud key if set, else on-phone" },
  ];
  return all.filter((choice) => ASSISTANT_MODEL_CHOICES.includes(choice.model));
}

/** What the Settings row shows: the choice's name. */
export function assistantLine(): string {
  const model = assistantModelSetting.get();
  return choices().find((choice) => choice.model === model)?.label ?? assistantModelLabel(model);
}

export function openAssistantPage(): void {
  openSettingsPage({
    title: "Assistant",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => {
      const current = assistantModelSetting.get();
      const rows: SettingsRow[] = choices().map((choice) => ({
        kind: "check", label: choice.label, detail: choice.detail, checked: current === choice.model,
        choose: () => assistantModelSetting.set(choice.model),
      }));
      const ownKey = geminiApiKeySetting.get().trim();
      return [
        { header: "Answers with", footer: "The open chat switches too. Other models: the glasses' Settings > Assistant.", rows },
        {
          header: "Gemini",
          footer: "A free key from aistudio.google.com (API keys). Without one, the Google Cloud key is used if it has the Gemini API on.",
          rows: [
            {
              kind: "nav", label: "Key", value: ownKey ? "Set" : googleCloudApiKeySetting.get().trim() ? "Google Cloud key" : "None",
              open: () => openTextPage({
                title: "Gemini key", value: ownKey, secure: true, hint: "AIza…",
                save: (text) => { geminiApiKeySetting.set(text.trim()); },
              }),
            },
            {
              kind: "nav", label: "Model", value: geminiModelSetting.get().trim() || GEMINI_DEFAULT_MODEL,
              open: () => openModelPage({
                title: "Gemini model", current: () => geminiModelSetting.get(), allowDefault: true,
                url: GEMINI_API_BASE_URL, key: geminiKey(),
                set: (model) => geminiModelSetting.set(model),
              }),
            },
          ],
        },
      ];
    },
  });
}
