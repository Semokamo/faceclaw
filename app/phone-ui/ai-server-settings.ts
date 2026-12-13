import { Dialogs, isIOS, Utils } from '@nativescript/core';
import {
  assistantModelSetting,
  assistantOpenAiCompatibleKeySetting,
  assistantOpenAiCompatibleModelSetting,
  assistantOpenAiCompatibleUrlSetting,
  veniceWebSearchSetting,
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
/** iOS's alert dismissal animation, which must finish before the next dialog shows. */
const DIALOG_DISMISS_MS = 450;
/** How often, and at most how long, to keep waiting while an alert is still on screen. */
const DIALOG_SETTLE_POLL_MS = 50;
const DIALOG_SETTLE_MAX_MS = 1_500;

/** The alert on top of the app's window, if one is still presented. */
function presentedAlert(): unknown {
  const window = Utils.getWindow?.() as any;
  let controller = window?.rootViewController;
  while (controller?.presentedViewController) controller = controller.presentedViewController;
  const alertClass = (globalThis as any).UIAlertController;
  return alertClass && controller?.isKindOfClass?.(alertClass) ? controller : null;
}

/**
 * iOS refuses to show a dialog while the previous one is still animating away (the
 * new one silently never appears and its promise never settles), so every dialog
 * here first waits out the dismissal, then until no alert is presented any more.
 */
async function dialogSettled(): Promise<void> {
  if (!isIOS) return;
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  await sleep(DIALOG_DISMISS_MS);
  const deadline = Date.now() + DIALOG_SETTLE_MAX_MS;
  while (presentedAlert() && Date.now() < deadline) await sleep(DIALOG_SETTLE_POLL_MS);
}

/** Dialogs, each shown only once the previous one has gone (see dialogSettled). */
const dialogs = {
  async action(options: Parameters<typeof Dialogs.action>[0]): Promise<string> {
    await dialogSettled();
    return Dialogs.action(options);
  },
  async prompt(options: Parameters<typeof Dialogs.prompt>[0]): ReturnType<typeof Dialogs.prompt> {
    await dialogSettled();
    return Dialogs.prompt(options);
  },
  async alert(options: Parameters<typeof Dialogs.alert>[0]): Promise<void> {
    await dialogSettled();
    return Dialogs.alert(options);
  },
};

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

/** Pick a model from the server's list, or type one; null when cancelled. */
async function pickModel(title: string, current: string, allowDefault: boolean, url: string, key: string): Promise<string | null> {
  const models = await listModels(url, key);
  const actions = [...models, ...(allowDefault ? [NO_MODEL] : []), TYPE_MODEL];
  const message = models.length
    ? `Now: ${current || NO_MODEL}`
    : `${listError || "The server listed no models."} Now: ${current || NO_MODEL}`;
  const picked = await dialogs.action({ title, message, cancelButtonText: 'Back', actions });
  if (picked === NO_MODEL) return '';
  if (picked === TYPE_MODEL) {
    const answer = await dialogs.prompt({ title, okButtonText: 'Save', cancelButtonText: 'Cancel', defaultText: current });
    return answer.result ? answer.text.trim() : null;
  }
  return models.includes(picked) ? picked : null;
}

/** The editor: a list of the server's settings; each row edits or switches one. */
export async function editAiServer(): Promise<void> {
  for (;;) {
    const url = serverUrl();
    const rows = {
      address: `Address: ${url || '(not set)'}`,
      key: `Key: ${serverKey() ? 'set' : '(none)'}`,
      speechAddress: `Transcription address: ${separateTranscriptionUrl() || 'same server'}`,
      chat: `Assistant model: ${assistantOpenAiCompatibleModelSetting.get() || '(not set)'}`,
      speech: `Transcription model: ${whisperServerModelSetting.get() || NO_MODEL}`,
      languages: `Speech languages: ${whisperServerLanguageSetting.get() || 'any'}`,
      useChat: `Use for the assistant: ${usedForAssistant() ? 'On' : 'Off'}`,
      useSpeech: `Use for transcription and Captions: ${usedForTranscription() ? 'On' : 'Off'}`,
      search: `Server web search: ${veniceWebSearchSetting.get() ? 'On' : 'Off'}`,
    };
    const actions = url ? Object.values(rows) : [rows.address, rows.key];
    const picked = await dialogs.action({
      title: 'AI server',
      message: 'An OpenAI-compatible server (a local LLM...). Pick a row to change it.',
      cancelButtonText: 'Done',
      actions,
    });
    if (picked === rows.address) {
      const answer = await dialogs.prompt({
        title: 'Server address',
        message: 'Its API root, e.g. http://192.168.1.20:1234/v1',
        okButtonText: 'Save',
        cancelButtonText: 'Cancel',
        defaultText: url,
      });
      if (!answer.result) continue;
      const normalized = normalizeServerUrl(answer.text);
      if (answer.text.trim() && !normalized) {
        await dialogs.alert({ title: 'Server address', message: 'Enter an http:// or https:// address.', okButtonText: 'OK' });
        continue;
      }
      const ownTranscription = separateTranscriptionUrl();
      assistantOpenAiCompatibleUrlSetting.set(normalized);
      if (!ownTranscription) whisperServerUrlSetting.set(normalized);
    } else if (picked === rows.speechAddress) {
      const answer = await dialogs.prompt({
        title: 'Transcription address',
        message: 'A separate speech server (e.g. faster-whisper on another port). Leave empty to use the main server.',
        okButtonText: 'Save',
        cancelButtonText: 'Cancel',
        defaultText: separateTranscriptionUrl(),
      });
      if (!answer.result) continue;
      const normalized = normalizeServerUrl(answer.text);
      if (answer.text.trim() && !normalized) {
        await dialogs.alert({ title: 'Transcription address', message: 'Enter an http:// or https:// address.', okButtonText: 'OK' });
        continue;
      }
      whisperServerUrlSetting.set(normalized || url);
    } else if (picked === rows.key) {
      const answer = await dialogs.prompt({
        title: 'Server key',
        message: 'Leave empty if the server needs none.',
        okButtonText: 'Save',
        cancelButtonText: 'Cancel',
        defaultText: serverKey(),
      });
      if (!answer.result) continue;
      assistantOpenAiCompatibleKeySetting.set(answer.text.trim());
      if (!separateTranscriptionUrl()) whisperServerApiKeySetting.set(answer.text.trim());
    } else if (picked === rows.chat) {
      const model = await pickModel('Assistant model', assistantOpenAiCompatibleModelSetting.get(), false, url, serverKey());
      if (model !== null) assistantOpenAiCompatibleModelSetting.set(model);
    } else if (picked === rows.speech) {
      const model = await pickModel('Transcription model', whisperServerModelSetting.get(), true, whisperServerUrlSetting.get().trim() || url, separateTranscriptionUrl() ? whisperServerApiKeySetting.get().trim() : serverKey());
      if (model !== null) whisperServerModelSetting.set(model);
    } else if (picked === rows.languages) {
      const answer = await dialogs.prompt({
        title: 'Speech languages',
        message: 'Language codes the speech server may hear, e.g. en,fa. Empty: any language.',
        okButtonText: 'Save',
        cancelButtonText: 'Cancel',
        defaultText: whisperServerLanguageSetting.get(),
      });
      if (!answer.result) continue;
      const error = whisperServerLanguageSetting.validationError(answer.text);
      if (error) {
        await dialogs.alert({ title: 'Speech languages', message: error, okButtonText: 'OK' });
        continue;
      }
      whisperServerLanguageSetting.set(answer.text.trim().toLowerCase().replace(/\s+/g, ''));
    } else if (picked === rows.useChat) {
      assistantModelSetting.set(usedForAssistant() ? ASSISTANT_DEFAULT : ASSISTANT_MODEL);
    } else if (picked === rows.search) {
      veniceWebSearchSetting.set(!veniceWebSearchSetting.get());
    } else if (picked === rows.useSpeech) {
      voiceProviderSetting.set(usedForTranscription() ? TRANSCRIPTION_DEFAULT : TRANSCRIPTION_PROVIDER);
    } else {
      return;
    }
  }
}
