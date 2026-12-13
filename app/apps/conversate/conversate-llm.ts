/**
 * Conversate's live help: the conversation so far goes to the assistant's model (the one
 * Translate uses), which answers with a few short lines for the glasses.
 */
import { streamAnthropicMessage } from "../../native/anthropic";
import { streamLocalModel } from "../../native/local-llm";
import { streamOpenAiResponse } from "../../native/openai";
import { streamOpenAiCompatibleChat } from "../../native/openai-chat";
import { type ResolvedAssistantModel } from "../../assistant/models";
import { type LlmStreamHandle, type LlmStreamOptions } from "../../assistant/llm-protocol";

export { resolveTranslationModel as resolveConversateModel } from "../translate/translate-llm";

/** How much of the conversation (characters, newest kept) goes with each request: well inside a 64k-token window. */
export const CONTEXT_CHARS = 60_000;

export const CONVERSATE_SYSTEM_PROMPT = [
  "You help the wearer of smart glasses during a live conversation. You get the transcript so far",
  "(from the glasses' microphone: the wearer and the people they talk with, unlabelled, possibly with",
  "recognition mistakes). Reply with at most 3 short lines for a tiny display, each under 12 words,",
  "each starting with one of these tags:",
  "  Q: a short answer to a question someone just asked, or a fact the wearer may need",
  "  Say: something useful the wearer could say or ask next",
  "  Note: a key point, name, number or decision worth remembering",
  "Focus on the latest part of the conversation. Use the conversation's language (Farsi, English or",
  "French) for Say lines and English for the rest. No preamble, no markdown. If nothing is worth",
  "showing, reply with just: -",
].join("\n");

export function buildConversateMessage(transcript: string): string {
  const recent = transcript.length > CONTEXT_CHARS ? `…${transcript.slice(-CONTEXT_CHARS)}` : transcript;
  return `<transcript>\n${recent}\n</transcript>`;
}

/** The model's reply as display lines ("-" means nothing to show). */
export function helpLines(reply: string): string[] {
  return reply.split("\n").map((line) => line.replace(/^[\s*•-]+(?=\S)/, "").trim()).filter((line) => line && line !== "-");
}

export type ConversateRequest = {
  transcript: string;
  onProgress: (textSoFar: string) => void;
  onDone: (reply: string) => void;
  onError: (message: string) => void;
};

export function streamConversateHelp(model: ResolvedAssistantModel, request: ConversateRequest): LlmStreamHandle {
  const options: LlmStreamOptions = {
    apiKey: model.apiKey,
    model: model.model,
    system: CONVERSATE_SYSTEM_PROMPT,
    effort: model.effort,
    maxTokens: 300,
    messages: [{ role: "user", content: buildConversateMessage(request.transcript) }],
    onTextDelta: (_delta, textSoFar) => request.onProgress(textSoFar),
    onDone: (result) => request.onDone(result.text),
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
