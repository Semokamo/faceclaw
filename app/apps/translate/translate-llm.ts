/**
 * Streamed translation against the assistant's configured model (Settings >
 * Assistant). Each call translates one stretch of speech into English; see
 * TranslationModel for how stretches are batched and given context.
 */
import { streamAnthropicMessage } from "../../native/anthropic";
import { streamLocalModel } from "../../native/local-llm";
import { streamOpenAiResponse } from "../../native/openai";
import { streamOpenAiCompatibleChat } from "../../native/openai-chat";
import { GEMINI_TRANSLATE_MODEL, resolveAssistantModel, type ResolvedAssistantModel } from "../../assistant/models";
import { type LlmStreamHandle, type LlmStreamOptions } from "../../assistant/llm-protocol";
import {
  anthropicApiKeySetting, assistantModelSetting, assistantOpenAiCompatibleKeySetting,
  assistantOpenAiCompatibleModelSetting, geminiKey, assistantOpenAiCompatibleUrlSetting, openAiApiKeySetting,
} from "../../ui/dashboard-settings";
import { buildTranslateUserMessage, translateSystemPrompt } from "../../prompts";
import { type TranslationTurn } from "./translation-model";

/**
 * The model Translate uses, or null when none is configured. Hermes is an
 * agent with its own tools and memory rather than a translator (every
 * utterance would land in its session), so it falls back to Auto: the model
 * for whichever API key is set, else the on-phone model.
 */
export function resolveTranslationModel(): ResolvedAssistantModel | null {
  const selection = assistantModelSetting.get();
  return resolveAssistantModel(selection === "hermes" ? "auto" : selection, {
    anthropic: anthropicApiKeySetting.get(),
    openai: openAiApiKeySetting.get(),
    openAiCompatibleUrl: assistantOpenAiCompatibleUrlSetting.get(),
    openAiCompatibleKey: assistantOpenAiCompatibleKeySetting.get(),
    openAiCompatibleModel: assistantOpenAiCompatibleModelSetting.get(),
    gemini: geminiKey(),
    // Translating is light work: Gemini's cheapest model, whatever the assistant uses.
    geminiModel: GEMINI_TRANSLATE_MODEL,
  });
}

export type TranslationRequest = {
  speech: string;
  context: TranslationTurn[];
  /** English name of the spoken language when the user set one, else "". */
  language: string;
  /** English name of the language to translate into; English when unset. */
  target?: string;
  onProgress: (textSoFar: string) => void;
  onDone: (translation: string) => void;
  onError: (message: string) => void;
};

export function streamTranslation(model: ResolvedAssistantModel, request: TranslationRequest): LlmStreamHandle {
  const options: LlmStreamOptions = {
    apiKey: model.apiKey,
    model: model.model,
    system: translateSystemPrompt(request.target),
    effort: model.effort,
    maxTokens: 1024,
    messages: [{ role: "user", content: buildTranslateUserMessage(request.speech, request.context, request.language, request.target) }],
    onTextDelta: (_delta, textSoFar) => request.onProgress(cleanTranslation(textSoFar)),
    onDone: (result) => {
      if (result.stopReason === "refusal") request.onError("The model declined to translate this.");
      else request.onDone(cleanTranslation(result.text));
    },
    onError: request.onError,
  };
  switch (model.provider) {
    case "openai":
      return streamOpenAiResponse(options);
    case "openai-compatible":
      return streamOpenAiCompatibleChat({ ...options, baseUrl: model.baseUrl ?? "" });
    case "local":
      return streamLocalModel(options);
    default:
      return streamAnthropicMessage(options);
  }
}

/** The context turns are tagged <english>; a model may echo the tag around its reply. */
function cleanTranslation(text: string): string {
  return text.replace(/^\s*<(english|translation)>/i, "").replace(/<\/(english|translation)>\s*$/i, "").trim();
}
