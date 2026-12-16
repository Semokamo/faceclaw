import { Frame } from '@nativescript/core';
import { openChoicePage, openSettingsPage, openTextPage, type SettingsSection } from './settings-list';
import {
  onAnySettingChanged,
  assistantModelSetting,
  assistantOpenAiCompatibleKeySetting,
  assistantOpenAiCompatibleModelSetting,
  assistantOpenAiCompatibleUrlSetting,
  veniceWebSearchSetting,
  openWebUiMemorySetting,
  voiceProviderSetting,
  whisperServerApiKeySetting,
  whisperServerLanguageSetting,
  whisperServerModelSetting,
  whisperServerUrlSetting,
} from '../ui/dashboard-settings';

/**
 * The phone's "AI server" editor: one OpenAI-compatible server (a local LLM, LM Studio,
 * vLLM, Ollama, LocalAI...) for the assistant and for transcription (voice input,
 * Captions, Transcribe), each with its own model from the same server. It writes the
 * settings the glasses already have: the assistant's OpenAI-compatible URL / key / model
 * and the Whisper server's URL / key / model, and switches the assistant model and the
 * transcription provider to them.
 */

const ASSISTANT_MODEL = 'openai-compatible';
const ASSISTANT_DEFAULT = 'auto';
const TRANSCRIPTION_PROVIDER = 'whisper-server';
const TRANSCRIPTION_DEFAULT = 'onboard';
/** How long the model list may take. */
const MODELS_TIMEOUT_MS = 8_000;
const TYPE_MODEL = 'Type a model id…';
const NO_MODEL = '(server default)';
/** The main server's API root (the assistant's; transcription shares it unless it has its own). */
function serverUrl(): string {
  return assistantOpenAiCompatibleUrlSetting.get().trim() || whisperServerUrlSetting.get().trim();
}

function serverKey(): string {
  return assistantOpenAiCompatibleKeySetting.get().trim() || whisperServerApiKeySetting.get().trim();
}

/** The transcription server's own address, or "" when it shares the main server's. */
function separateTranscriptionUrl(): string {
  const own = whisperServerUrlSetting.get().trim();
  return own && own !== serverUrl() ? own : '';
}

function usedForAssistant(): boolean {
  return assistantModelSetting.get() === ASSISTANT_MODEL;
}

function usedForTranscription(): boolean {
  return voiceProviderSetting.get() === TRANSCRIPTION_PROVIDER;
}

/** "http://host:port/v1" trimmed, without a trailing slash; "" when it isn't http(s). */
export function normalizeServerUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '');
  return /^https?:\/\/[^\s/]+/i.test(trimmed) ? trimmed : '';
}

/** One line for the Settings page. */
export function aiServerLine(): string {
  const url = serverUrl();
  if (!url) return 'Not set';
  const uses = [
    usedForAssistant() ? `assistant: ${assistantOpenAiCompatibleModelSetting.get() || 'no model'}` : '',
    usedForTranscription() ? `transcription: ${whisperServerModelSetting.get() || 'server default'}` : '',
  ].filter(Boolean);
  return `${url.replace(/^https?:\/\//, '')}${uses.length ? ` · ${uses.join(' · ')}` : ' · not in use'}`;
}

/** Why the last model list came back empty ("" when it was read). */
let listError = "";

/** The model ids a server lists (GET /models); empty when it can't be read (see listError). */
async function listModels(url: string, key: string): Promise<string[]> {
  listError = "";
  if (!url) return [];
  // A timer race, not AbortController: the iOS app's JavaScript has none, and the
  // ReferenceError closed the whole AI server menu instead of showing the models.
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const response = await Promise.race([
      fetch(`${url}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {} }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => { timedOut = true; reject(new Error("timed out")); }, MODELS_TIMEOUT_MS);
      }),
    ]);
    if (!response.ok) {
      listError = `The server answered ${response.status}.`;
      return [];
    }
    const body = await response.json();
    const data: unknown[] = Array.isArray(body?.data) ? body.data : Array.isArray(body?.models) ? body.models : [];
    return data.map((model: any) => String(model?.id ?? model?.name ?? '')).filter(Boolean).sort((a, b) => a.localeCompare(b));
  } catch (error) {
    listError = timedOut ? "The server didn't answer." : `Couldn't reach the server: ${String((error as Error)?.message ?? error)}`;
    return [];
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Pick a model from the server's list (a checkmark page), or type one. */
export function openModelPage(options: { title: string; current: () => string; allowDefault: boolean; url: string; key: string; set: (model: string) => void }): void {
  openChoicePage<string>({
    title: options.title,
    current: options.current,
    load: async () => {
      const models = await listModels(options.url, options.key);
      const choices = models.map((model) => ({ value: model, label: model }));
      // The current model stays choosable even when the server doesn't list it.
      const current = options.current();
      if (current && !models.includes(current)) choices.unshift({ value: current, label: current });
      if (options.allowDefault) choices.push({ value: "", label: NO_MODEL });
      return { options: choices, error: models.length ? "" : listError || "The server listed no models." };
    },
    choose: options.set,
    more: [{
      kind: "nav",
      label: TYPE_MODEL,
      open: () => openTextPage({
        title: options.title,
        value: options.current(),
        hint: "Model id",
        save: (text) => {
          options.set(text.trim());
          // Back past the model list too, to the server page.
          setTimeout(() => Frame.topmost()?.goBack(), 0);
        },
      }),
    }],
  });
}

/** Save an address typed on its page; an error when it isn't http(s). */
function saveAddress(text: string, set: (url: string) => void): string | null {
  const normalized = normalizeServerUrl(text);
  if (text.trim() && !normalized) return "Enter an http:// or https:// address.";
  set(normalized);
  return null;
}

/** The AI server page: its address and key, each use's model, and what it is used for. */
export function openAiServerPage(): void {
  openSettingsPage({
    title: "AI server",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => {
      const url = serverUrl();
      const sections: SettingsSection[] = [{
        header: "Server",
        footer: "An OpenAI-compatible server (LM Studio, Ollama, vLLM, a local Whisper…).",
        rows: [
          {
            kind: "nav", label: "Address", value: url.replace(/^https?:\/\//, "") || "Not set",
            open: () => openTextPage({
              title: "Server address", value: url, hint: "http://192.168.1.20:1234/v1", keyboard: "url",
              footer: "Its API root, e.g. http://192.168.1.20:1234/v1",
              save: (text) => saveAddress(text, (normalized) => {
                const ownTranscription = separateTranscriptionUrl();
                assistantOpenAiCompatibleUrlSetting.set(normalized);
                if (!ownTranscription) whisperServerUrlSetting.set(normalized);
              }),
            }),
          },
          {
            kind: "nav", label: "Key", value: serverKey() ? "Set" : "None",
            open: () => openTextPage({
              title: "Server key", value: serverKey(), secure: true, footer: "Leave empty if the server needs none.",
              save: (text) => {
                assistantOpenAiCompatibleKeySetting.set(text.trim());
                if (!separateTranscriptionUrl()) whisperServerApiKeySetting.set(text.trim());
              },
            }),
          },
        ],
      }];
      if (!url) return sections;
      sections.push({
        header: "Assistant",
        rows: [
          { kind: "switch", label: "Use for the assistant", on: usedForAssistant(), set: (on) => assistantModelSetting.set(on ? ASSISTANT_MODEL : ASSISTANT_DEFAULT) },
          {
            kind: "nav", label: "Model", value: assistantOpenAiCompatibleModelSetting.get() || "Not set",
            open: () => openModelPage({
              title: "Assistant model", current: () => assistantOpenAiCompatibleModelSetting.get(), allowDefault: false, url, key: serverKey(),
              set: (model) => assistantOpenAiCompatibleModelSetting.set(model),
            }),
          },
          { kind: "switch", label: "Server web search", on: veniceWebSearchSetting.get(), set: (on) => veniceWebSearchSetting.set(on) },
          { kind: "switch", label: "Open WebUI memory", on: openWebUiMemorySetting.get(), set: (on) => openWebUiMemorySetting.set(on) },
        ],
      }, {
        header: "Transcription",
        footer: "Voice input, Captions, Transcribe and Translate. Languages: codes the server may hear, e.g. en,fa (empty: any).",
        rows: [
          { kind: "switch", label: "Use for transcription", on: usedForTranscription(), set: (on) => voiceProviderSetting.set(on ? TRANSCRIPTION_PROVIDER : TRANSCRIPTION_DEFAULT) },
          {
            kind: "nav", label: "Model", value: whisperServerModelSetting.get() || NO_MODEL,
            open: () => openModelPage({
              title: "Transcription model", current: () => whisperServerModelSetting.get(), allowDefault: true,
              url: whisperServerUrlSetting.get().trim() || url,
              key: separateTranscriptionUrl() ? whisperServerApiKeySetting.get().trim() : serverKey(),
              set: (model) => whisperServerModelSetting.set(model),
            }),
          },
          {
            kind: "nav", label: "Languages", value: whisperServerLanguageSetting.get() || "Any",
            open: () => openTextPage({
              title: "Speech languages", value: whisperServerLanguageSetting.get(), hint: "en,fa",
              footer: "Language codes the speech server may hear, e.g. en,fa. Empty: any language.",
              save: (text) => {
                const error = whisperServerLanguageSetting.validationError(text);
                if (error) return error;
                whisperServerLanguageSetting.set(text.trim().toLowerCase().replace(/\s+/g, ""));
                return null;
              },
            }),
          },
          {
            kind: "nav", label: "Separate address", value: separateTranscriptionUrl().replace(/^https?:\/\//, "") || "Same server",
            open: () => openTextPage({
              title: "Transcription address", value: separateTranscriptionUrl(), hint: "http://192.168.1.20:8000/v1", keyboard: "url",
              footer: "A separate speech server (e.g. faster-whisper on another port). Leave empty to use the main server.",
              save: (text) => saveAddress(text, (normalized) => whisperServerUrlSetting.set(normalized || url)),
            }),
          },
        ],
      });
      return sections;
    },
  });
}
