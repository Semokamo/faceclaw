import { GrayImage, type UiFont } from "../../graphics/image";
import { getDefaultMediumFont } from "../../graphics/ui-fonts";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { ASSISTANT_MODEL_CHOICES, assistantModelLabel, resolveAssistantModel } from "../../assistant/models";
import type { AssistantTranscriptEntry } from "../../assistant/session";
import type { AssistantConversations, ReasoningLevel } from "../../assistant/conversations";
import { anthropicApiKeySetting, assistantBackendSetting, assistantThinkingOnSetting, assistantThinkingSetting, assistantOpenAiCompatibleKeySetting, assistantOpenAiCompatibleModelSetting, geminiKey, geminiModelSetting, assistantOpenAiCompatibleUrlSetting, openAiApiKeySetting } from "../../ui/dashboard-settings";
import { type InputEvent } from "../../ui/gestures";
import type { Layer, LayerContext } from "../../ui/layers";
import type { MenuItem } from "../../ui/menu";
import { WindowMenuLayer } from "../../ui/window-menu";
import { createInProcessWindow, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { VoiceDraft } from "./voice-draft";
import { HandwriteDraft } from "./handwrite-draft";
import { getStringSetting, setStringSetting } from "../../native/settings-store";

/** The transcript's scrollbar, hugging the window's right padding, and the gap the text keeps from it. */
const SCROLLBAR_WIDTH = 2;
const SCROLLBAR_GAP = 11;
const LINE_GAP = 3;
const HEADER_GAP = 10;
/** Space above the activity line, with its faint rule in the middle. */
const ACTIVITY_GAP = 10;
/** Lines of what is being heard shown while listening (the latest). */
const DRAFT_LINES = 2;
/** My messages sit this far in from the assistant's. */
const USER_INDENT = 16;
const MIN_THUMB = 8;
const TITLE_VALUE = 170;
const MODEL_VALUE = 100;
const USER_VALUE = 150;
const REPLY_VALUE = 240;
const EMPTY_VALUE = 90;
const STATE_VALUE = 150;
const HEARD_VALUE = 220;
const RULE_VALUE = 65;
const SCROLLBAR_VALUE = 110;
/** How often a held redraw checks whether the dialog over the chat has closed. */
const OVERLAY_RECHECK_MS = 300;
/** Talk or write by hand: the last one used, which a tap starts. */
type InputMode = "talk" | "write";
const INPUT_MODE_KEY = "aiChat.inputMode";
/** Lines of the message being written shown under the conversation. */
const WRITTEN_LINES = 3;

class AiChatLayer implements Layer {
  readonly acceptsDirectional = true;
  private firstLine: number | null = null; // null follows the streaming tail
  private maxFirstLine = 0;
  private selectedId = "";
  private requestRender = () => {};
  private readonly wrappedEntries = new WeakMap<AssistantTranscriptEntry, {
    font: UiFont; width: number; text: string; lines: string[];
  }>();
  readonly draft: VoiceDraft;
  readonly hand: HandwriteDraft;
  /** What was said (finished captures) and not yet sent. */
  private spoken = "";
  private mode: InputMode = getStringSetting(INPUT_MODE_KEY, "talk") === "write" ? "write" : "talk";
  /** The window's stack, from the last input, for the options a finished capture opens. */
  private ctx: LayerContext | null = null;
  /** Whether the options open when a capture finishes (a tap, or a pause); not after back. */
  private optionsAfterCapture = true;

  constructor(private readonly conversations: AssistantConversations, options: InProcessAppOptions) {
    this.draft = new VoiceDraft(options.actions, () => shell.prepareChatVoiceCapture(),
      () => this.requestRender(), (text) => this.spokenDone(text));
    this.hand = new HandwriteDraft(() => this.requestRender(), () => this.openOptions(), () => shell.noteUserActivity());
  }

  /** Talking or writing, or something said or written waiting to be sent. */
  get composing(): boolean {
    return this.draft.active || this.hand.active || Boolean(this.message());
  }

  /** Everything said and written so far. */
  private message(): string {
    return [this.spoken, this.hand.text].filter(Boolean).join(" ").trim();
  }

  private setMode(mode: InputMode): void {
    this.mode = mode;
    setStringSetting(INPUT_MODE_KEY, mode);
  }

  /** The band's double dot: write (keeping any draft). False when writing can't start here. */
  writeFromShortcut(): boolean {
    if (this.hand.active) return true;
    if (this.conversations.current().session?.isTurnActive() || !shell.handwritingKit()) return false;
    this.draft.cancel();
    this.startInput("write");
    return true;
  }

  /** Start talking or writing (the last used way, or `mode`). */
  private startInput(mode: InputMode = this.mode): void {
    if (this.conversations.current().session?.isTurnActive()) return;
    if (!shell.isAssistantAvailable()) { shell.showAlert(shell.assistantSetupHint()); return; }
    if (mode === "write") {
      const kit = shell.handwritingKit();
      if (!kit) { shell.showAlert("Connect the Neural Band to write by hand."); return; }
      this.setMode("write");
      this.hand.start(kit);
      return;
    }
    this.setMode("talk");
    this.optionsAfterCapture = true;
    void this.draft.start();
  }

  /** A capture finished: keep it, and offer to send. */
  private spokenDone(text: string): void {
    this.spoken = [this.spoken, text].filter(Boolean).join(" ");
    if (this.optionsAfterCapture) this.openOptions();
    this.requestRender();
  }

  /** Done for now: stop listening or writing, then the options (send, more, switch, discard). */
  private finishInput(): void {
    if (this.draft.active) {
      // The options open once the last words are in (spokenDone).
      this.draft.release();
      return;
    }
    this.hand.pause();
    this.openOptions();
  }

  private openOptions(): void {
    const ctx = this.ctx;
    if (!ctx) return;
    this.hand.pause();
    ctx.stack.clearToBase();
    const empty = () => !this.message();
    const items: MenuItem[] = [
      { label: "Send", disabled: empty, onSelect: (menuCtx) => {
        menuCtx.stack.clearToBase();
        const text = this.message();
        this.discard();
        if (text) this.send(text);
      } },
      { label: this.mode === "write" ? "Keep writing" : "Talk more", onSelect: (menuCtx) => {
        menuCtx.stack.clearToBase();
        setTimeout(() => this.startInput(), 0);
      } },
      ...(this.mode === "write" ? [{ label: this.hand.farsi ? "Write English" : "Write Farsi", onSelect: (menuCtx: LayerContext) => {
        menuCtx.stack.clearToBase();
        this.hand.toggleLanguage();
        setTimeout(() => this.startInput("write"), 0);
      } }] : []),
      { label: this.mode === "write" ? "Switch to talking" : "Switch to writing", onSelect: (menuCtx) => {
        menuCtx.stack.clearToBase();
        const next: InputMode = this.mode === "write" ? "talk" : "write";
        setTimeout(() => this.startInput(next), 0);
      } },
      { label: "Discard", onSelect: (menuCtx) => {
        menuCtx.stack.clearToBase();
        this.discard();
      } },
    ];
    ctx.stack.push(new WindowMenuLayer(null, items));
    this.requestRender();
  }

  /** Stop listening and writing, keeping what was said and written (screen off, app hidden). */
  suspendInput(): void {
    this.draft.cancel();
    this.hand.pause();
    this.requestRender();
  }

  /** Forget what was said and written. */
  discard(): void {
    this.draft.cancel();
    this.hand.clear();
    this.spoken = "";
    this.requestRender();
  }
  start(render: () => void): () => void {
    // While a shell dialog (the assistant's reply, voice input) is over the chat, hold the
    // chat's redraws: the reply streams into this same conversation, and each chat frame
    // landed over the dialog's bottom rows on the lenses. One redraw once it closes.
    let held: ReturnType<typeof setInterval> | null = null;
    this.requestRender = () => {
      if (!shell.hasOverlay()) {
        render();
        return;
      }
      held ??= setInterval(() => {
        if (shell.hasOverlay()) return;
        clearInterval(held!);
        held = null;
        render();
      }, OVERLAY_RECHECK_MS);
    };
    const unsubscribe = this.conversations.onChanged(() => this.requestRender());
    return () => {
      unsubscribe();
      if (held !== null) clearInterval(held);
      held = null;
    };
  }
  send(text: string): void {
    this.firstLine = null;
    shell.sendToAssistant(text, false);
  }
  paint(ctx: LayerContext): GrayImage {
    const size = ctx.stack.getBaseSize();
    const { padding } = size;
    const image = new GrayImage(size.width, size.height);
    // The medium font: easier to read than the small one at a glance.
    const font = getDefaultMediumFont();
    const step = font.lineHeight + LINE_GAP;
    // Header: the conversation on the left, the model faint on the right. Then the
    // conversation, and only while something is happening (listening, thinking, a tool
    // running) a line under it saying so with what is being heard. Text runs from the left
    // padding to the gutter kept for the scrollbar.
    const left = padding.left;
    const scrollbarX = size.width - padding.right - SCROLLBAR_WIDTH;
    const width = Math.max(0, scrollbarX - SCROLLBAR_GAP - left);
    const record = this.conversations.current();
    if (this.selectedId !== record.id) { this.selectedId = record.id; this.firstLine = null; }
    const transcript = record.session?.transcript ?? record.history?.transcript ?? [];
    const model = assistantBackendSetting.get() === "external" ? "External agent" : assistantModelLabel(record.model);
    const modelWidth = Math.min(Math.ceil(font.measureText(model)), Math.floor(width / 2));
    image.drawText(font, left + width - modelWidth, padding.top, truncateText(font, model, modelWidth), MODEL_VALUE);
    image.drawText(font, left, padding.top, truncateText(font, this.conversations.title(), width - modelWidth - HEADER_GAP), TITLE_VALUE);

    // What is being said or written goes under the conversation, as the next message.
    const written = [this.message(), this.draft.active ? this.draft.text : ""].filter(Boolean).join(" ");
    const state = this.draft.active ? this.draft.status
      : this.hand.active ? this.hand.status
      : record.session?.status || this.draft.status || this.hand.status || (written ? "Tap: send options" : "");
    const heard = written ? wrapText(font, written, width).slice(-(this.hand.active || !this.draft.active ? WRITTEN_LINES : DRAFT_LINES)) : [];
    const activityRows = (state ? 1 : 0) + heard.length;
    const bottom = size.height - padding.bottom;
    const activityTop = bottom - activityRows * step;
    const historyTop = padding.top + step + HEADER_GAP;
    const historyBottom = activityRows ? activityTop - ACTIVITY_GAP : bottom;
    const visible = Math.max(1, Math.floor((historyBottom - historyTop + LINE_GAP) / step));

    const lines: { text: string; color: number; x: number }[] = [];
    for (const entry of transcript) {
      if (!entry.text) continue;
      const user = entry.role === "user";
      let wrapped = this.wrappedEntries.get(entry);
      if (!wrapped || wrapped.font !== font || wrapped.width !== width || wrapped.text !== entry.text) {
        wrapped = { font, width, text: entry.text, lines: wrapText(font, entry.text, user ? width - USER_INDENT : width) };
        this.wrappedEntries.set(entry, wrapped);
      }
      // Mine indented and faint, the assistant's in full: no "You:" / "AI:" labels.
      for (const text of wrapped.lines) lines.push({ text, color: user ? USER_VALUE : REPLY_VALUE, x: user ? left + USER_INDENT : left });
      lines.push({ text: "", color: 0, x: left });
    }
    if (lines.length) lines.pop();
    else lines.push({ text: this.mode === "write" ? "Tap to write" : "Tap to talk", color: EMPTY_VALUE, x: left });
    this.maxFirstLine = Math.max(0, lines.length - visible);
    const first = this.firstLine === null ? this.maxFirstLine : Math.min(this.firstLine, this.maxFirstLine);
    for (let row = 0; row < visible; row++) {
      const line = lines[first + row];
      if (line?.text) image.drawText(font, line.x, historyTop + row * step, line.text, line.color);
    }
    if (this.maxFirstLine > 0) {
      const track = visible * step - LINE_GAP;
      const thumb = Math.max(MIN_THUMB, Math.floor(track * visible / lines.length));
      image.fillRect(scrollbarX, historyTop + Math.floor((track - thumb) * first / this.maxFirstLine), SCROLLBAR_WIDTH, thumb, SCROLLBAR_VALUE);
    }
    if (activityRows) {
      image.fillRect(left, activityTop - ACTIVITY_GAP / 2, width, 1, RULE_VALUE);
      let y = activityTop;
      if (state) { image.drawText(font, left, y, truncateText(font, state, width), STATE_VALUE); y += step; }
      for (const text of heard) { image.drawText(font, left, y, text, HEARD_VALUE); y += step; }
    }
    return image;
  }
  handleInput(event: InputEvent, ctx: LayerContext): void {
    this.ctx = ctx;
    // Writing by hand: the thumb's swipes edit (move, new line, undo a fix).
    if (this.hand.active) {
      switch (event.type) {
        case "swipe-left": this.hand.edit("left"); return;
        case "swipe-right": this.hand.edit("right"); return;
        case "swipe-down": this.hand.edit("newline"); return;
        case "swipe-up": this.hand.edit("undo"); return;
        default: break;
      }
    }
    switch (event.type) {
      case "scroll-up": case "swipe-up":
        this.firstLine = Math.max(0, (this.firstLine ?? this.maxFirstLine) - 3); return;
      case "scroll-down": case "swipe-down": {
        const next = (this.firstLine ?? this.maxFirstLine) + 3;
        this.firstLine = next >= this.maxFirstLine ? null : next; return;
      }
      case "click":
        // A tap starts talking or writing (the way used last); the next one stops and
        // offers to send. Something waiting to be sent: its options again.
        if (this.draft.active || this.hand.active) this.finishInput();
        else if (this.message()) this.openOptions();
        else this.startInput();
        return;
      case "double-click":
        // Back: stop (keeping what was said or written), else leave.
        if (this.draft.active || this.hand.active) {
          this.optionsAfterCapture = false;
          if (this.draft.active) this.draft.release();
          this.hand.pause();
          return;
        }
        shell.yieldFocusToSidebar();
        return;
      default: return;
    }
  }
  menuItems(): MenuItem[] {
    const record = this.conversations.current();
    const busy = () => this.draft.active || this.hand.active || Boolean(record.session?.isTurnActive());
    const external = assistantBackendSetting.get() === "external";
    const submenu = (ctx: LayerContext, title: string, items: MenuItem[]) => ctx.stack.push(new WindowMenuLayer(title, items, true));
    return [
      // The same as a tap in the chat, in that way (and it becomes the way a tap starts).
      { label: "Talk", disabled: () => busy(), onSelect: (ctx) => {
        ctx.stack.clearToBase();
        setTimeout(() => this.startInput("talk"), 0);
      } },
      { label: "Write by hand", disabled: () => busy(), onSelect: (ctx) => {
        ctx.stack.clearToBase();
        setTimeout(() => this.startInput("write"), 0);
      } },
      ...(external ? [{ label: "Sessions and model managed by bridge", disabled: true, onSelect: () => {} }] : []),
      { label: "New session", disabled: () => external || busy(), onSelect: (ctx) => {
        if (this.conversations.create()) ctx.stack.clearToBase();
      } },
      { label: "Switch session", disabled: () => external || busy(), onSelect: (ctx) => submenu(ctx, "Sessions",
        [...this.conversations.list()].reverse().map((item) => ({
          label: `${item.id === record.id ? "✓ " : ""}${this.conversations.title(item)}`,
          onSelect: (pickCtx) => { if (this.conversations.select(item.id)) pickCtx.stack.clearToBase(); },
        }))) },
      { label: `Model: ${assistantModelLabel(record.model)}`, disabled: () => external || busy(), onSelect: (ctx) => submenu(ctx, "Model",
        ASSISTANT_MODEL_CHOICES.map((model) => ({
          label: `${model === record.model ? "✓ " : ""}${assistantModelLabel(model)}`,
          disabled: () => !this.conversations.available(model, record.reasoning),
          onSelect: (pickCtx) => { if (this.conversations.configure(model, record.reasoning)) pickCtx.stack.clearToBase(); },
        }))) },
      // This chat's thinking; "default" follows Settings > AI thinking.
      { label: `Thinking: ${record.reasoning === "default" ? `Universal (${assistantThinkingOnSetting.get() ? assistantThinkingSetting.displayValue() : "Off"})` : record.reasoning}`, disabled: () => {
        const llm = resolveAssistantModel(record.model, {
          anthropic: anthropicApiKeySetting.get(), openai: openAiApiKeySetting.get(),
          openAiCompatibleUrl: assistantOpenAiCompatibleUrlSetting.get(),
          openAiCompatibleKey: assistantOpenAiCompatibleKeySetting.get(),
          openAiCompatibleModel: assistantOpenAiCompatibleModelSetting.get(),
          gemini: geminiKey(),
          geminiModel: geminiModelSetting.get(),
        });
        return external || busy() || !llm || (!llm.effort && llm.provider !== "openai-compatible");
      }, onSelect: (ctx) => submenu(ctx, "Thinking", (["default", "off", "low", "medium", "high"] as ReasoningLevel[]).map((reasoning) => ({
        label: `${reasoning === record.reasoning ? "✓ " : ""}${reasoning === "default" ? "Universal setting" : reasoning}`,
        onSelect: (pickCtx) => { if (this.conversations.configure(record.model, reasoning)) pickCtx.stack.clearToBase(); },
      }))) },
      ...(record.session?.isTurnActive() ? [{ label: "Cancel response", onSelect: (ctx: LayerContext) => {
        record.session?.cancel(); ctx.stack.clearToBase();
      } }] : []),
    ];
  }
}

export function createAiChatWindow(options: InProcessAppOptions): InProcessWindow {
  const layer = new AiChatLayer(shell.getAssistantConversations(), options);
  let unsubscribe = () => {};
  const app = createInProcessWindow({
    ...options,
    appId: "ai-chat", windowId: "ai-chat", title: "AI Chat", iconLetter: "AI", icon: "message-circle", closeable: true,
    // A tap is the chat's (talk or write, then send options); its menu is in the system
    // menu (AI Chat options), reached with the band's hold.
    baseLayer: layer,
    isVoiceCapturing: () => layer.draft.active,
    onSystemMenuOpened: () => layer.draft.cancel(),
    onAppMenuOpened: () => layer.draft.cancel(),
    // Asleep or out of sight, input stops but what was said and written stays for later.
    setScreenOn: (on) => { if (!on) layer.suspendInput(); },
    setSurfaceVisible: (visible) => { if (!visible) layer.suspendInput(); options.setSurfaceVisible(visible); },
    menuItems: () => layer.menuItems(),
    receiveTextInput: (text) => { if (!layer.composing) layer.send(text); },
    startHandwriting: () => layer.writeFromShortcut(),
    onClosed: () => { unsubscribe(); layer.discard(); options.onClosed(); },
  });
  // Opening the app starts a fresh chat; older ones are under Switch session.
  const conversations = shell.getAssistantConversations();
  const current = conversations.current();
  if ((current.session?.transcript ?? current.history?.transcript ?? []).length > 0) conversations.create();
  unsubscribe = layer.start(app.requestRender);
  return app;
}
