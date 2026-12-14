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
  "You quietly help the wearer of smart glasses during a live conversation. You get the transcript so",
  "far (from the glasses' microphone: the wearer and the people they talk with, unlabelled, possibly",
  "with recognition mistakes). Speak up only when it would really help with the latest part. Reply with",
  "at most 2 short lines for a tiny pop-up, each under 14 words, each starting with one of these tags:",
  "  Check: a claim just made that is wrong or doubtful, with the correct fact",
  "  Answer: a short answer to a question someone just asked",
  "  Say: something useful the wearer could say or ask next",
  "  Note: a name, number, date or decision worth remembering",
  "Use the conversation's language (Farsi, English or French) for Say lines and English for the rest.",
  "Don't repeat help you already gave. No preamble, no markdown. If nothing is worth a pop-up, reply",
  "with just: -",
].join("\n");

export function buildConversateMessage(transcript: string, given: readonly string[] = []): string {
  const recent = transcript.length > CONTEXT_CHARS ? `…${transcript.slice(-CONTEXT_CHARS)}` : transcript;
  const earlier = given.length ? `\n<help_already_shown>\n${given.slice(-RECENT_HELP_LINES).join("\n")}\n</help_already_shown>` : "";
  return `<transcript>\n${recent}\n</transcript>${earlier}`;
}

/** Help lines already shown that go with each request, so the model doesn't repeat them. */
const RECENT_HELP_LINES = 20;

/** The model's reply as display lines ("-" means nothing to show). */
export function helpLines(reply: string): string[] {
  return reply.split("\n").map((line) => line.replace(/^[\s*•-]+(?=\S)/, "").trim()).filter((line) => line && line !== "-");
}

export type ConversateRequest = {
  transcript: string;
  /** Help lines already shown, oldest first. */
  given: readonly string[];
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
    // Room for a reasoning model's thinking before its two short lines.
    maxTokens: 4000,
    messages: [{ role: "user", content: buildConversateMessage(request.transcript, request.given) }],
    onTextDelta: (_delta, textSoFar) => request.onProgress(textSoFar),
    onDone: (result) => request.onDone(result.text),
    // A model that thinks and then decides there's nothing to add can end with no text: that's "-".
    onError: (message) => (/without a reply/.test(message) ? request.onDone("-") : request.onError(message)),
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
