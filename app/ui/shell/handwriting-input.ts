import { type GrayImage } from "../../graphics/image";
import { type InputEvent } from "../gestures";
import { Layer, NEAR_DEPTH, type LayerActions, type LayerContext } from "../layers";
import { type Menu } from "../menu-core";
import { isIndexDoubleTap } from "../band-gesture";
import { HandwritingComposer, type WordLists } from "./handwriting-composer";
import { createInputDialogMenu, paintInputDialog, type InputDialogRow } from "./input-dialog";
import { type VoiceSendTarget } from "./voice-input";

/** Where a handwriting source is: switching its recognizer on, recognizing, or done (with why). */
export type HandwritingPhase = "starting" | "ready" | "stopped";

export type HandwritingListener = {
  /** The whole message as recognized so far (it can shrink: the writer erased). */
  text(text: string): void;
  /**
   * One written symbol with the band's odds for each letter a-z, from sources
   * that report them. Once these arrive the dialog builds the text itself
   * (autocorrect, Finglish) and ignores text().
   */
  symbol?(index: number, symbol: string, letters: readonly number[] | null): void;
  phase(phase: HandwritingPhase, message: string): void;
  /** The band's middle pinch-and-hold, which the dialog takes (it switches the language) instead of the system menu. */
  middleHold?(): void;
  /** The band's index pinch-and-hold, which the dialog takes (its options) instead of the system menu. */
  indexHold?(): void;
  /** The band's index double tap, which the dialog takes (autocorrect on / off); elsewhere it does nothing. */
  indexDoubleTap?(): void;
};

/**
 * Something that recognizes handwriting (today the Meta Neural Band; see
 * app/g2/neural-band.ts). The dialog starts it when it opens and stops it when
 * it closes, so a recognizer that costs power runs only while text is wanted.
 */
export type HandwritingSource = {
  /** What the dialog calls the device ("Neural Band"). */
  readonly name: string;
  /** Start recognizing into `listener`. Returns why it can't, or null. */
  start(listener: HandwritingListener): string | null;
  /** Replace the recognized text (the dialog's own edits), so later writing continues from it. */
  setText(text: string): void;
  stop(): void;
};

/** The writer's choices, kept between sessions. */
export type HandwritingPreferences = {
  load(): { farsi: boolean; autocorrect: boolean };
  save(preferences: { farsi: boolean; autocorrect: boolean }): void;
};

type HandwritingMenuRow = InputDialogRow & { action: "send" | "language" | "capital" | "keep-writing" | "discard"; target?: VoiceSendTarget };

export type HandwritingInputLayerOptions = {
  actions: LayerActions;
  source: HandwritingSource;
  /** Post-removal cleanup (also fires when the screen turns off). */
  onClosed: () => void;
  /** Pop this layer off the shell stack (its onRemoved then ends the session). */
  dismiss: () => void;
  /** Ordered send destinations shown as the first menu rows. */
  sendTargets: VoiceSendTarget[];
  defaultTargetIndex?: number;
  /** Dictionaries for autocorrect and Finglish (none: words are kept as written). */
  wordLists?: WordLists;
  preferences?: HandwritingPreferences;
  /** Opened over a sleeping screen: the dialog alone, on black. */
  blankBehind?: boolean;
};

/** Drawn where the next letter goes, while that is inside the text. */
/** How long a tap waits for a second one before it switches the language. */
const DONE_TAP_WAIT_MS = 600;
const CARET_MARK = "|";
/** How long a toggle's confirmation replaces the status line. */
const FLASH_MS = 1_800;
const NO_WORD_LISTS: WordLists = { english: () => null, persian: () => null };

/**
 * The voice dialog's handwritten twin. The band writes with the index finger
 * and swipes with the thumb, so while writing:
 *
 *   swipe left/right   move where the next letter goes (draw ← to erase)
 *   swipe down    new line     swipe up      undo the last autocorrect
 *   index tap     options: send (to each target), English / Farsi, capital letter, discard
 *                 (after a moment, in case a double tap follows; a hold opens them at once)
 *   index double tap   autocorrect on / off
 *   middle tap    close
 *   middle hold   English / Farsi (Finglish: Persian written in Latin letters)
 *
 * In the options a tap picks the highlighted row and back returns to writing.
 */
/** How much nearer than the content behind it the handwriting panel floats. */
const HANDWRITING_DEPTH = NEAR_DEPTH;

export class HandwritingInputLayer implements Layer {
  readonly acceptsDirectional = true;
  readonly depth = HANDWRITING_DEPTH;
  private rawText = "";
  private readonly composer: HandwritingComposer;
  /** The source reports symbols: the composer owns the text. */
  private usingSymbols = false;
  private mode: "writing" | "send" = "writing";
  private phase: HandwritingPhase = "starting";
  private status = "";
  private flash: { text: string; untilMs: number } | null = null;
  private flashTimer: ReturnType<typeof setTimeout> | null = null;
  /** A tap waiting to see whether it is the start of a double tap (DONE_TAP_WAIT_MS). */
  private pendingTap: ReturnType<typeof setTimeout> | null = null;
  private readonly menu: Menu<HandwritingMenuRow>;
  private closed = false;
  private readonly actions: LayerActions;
  private readonly source: HandwritingSource;
  private readonly onClosed: () => void;
  private readonly dismiss: () => void;
  private readonly sendTargets: VoiceSendTarget[];
  private readonly defaultIndex: number;
  private readonly preferences: HandwritingPreferences | undefined;
  private readonly blankBehind: boolean;

  constructor(options: HandwritingInputLayerOptions) {
    this.actions = options.actions;
    this.source = options.source;
    this.onClosed = options.onClosed;
    this.dismiss = options.dismiss;
    this.sendTargets = options.sendTargets;
    this.preferences = options.preferences;
    this.blankBehind = options.blankBehind ?? false;
    const saved = this.preferences?.load() ?? { farsi: false, autocorrect: true };
    this.composer = new HandwritingComposer(options.wordLists ?? NO_WORD_LISTS, saved.autocorrect, saved.farsi);
    this.defaultIndex = Math.min(Math.max(0, options.defaultTargetIndex ?? 0), Math.max(0, this.sendTargets.length - 1));
    this.menu = createInputDialogMenu(this.menuRows(), this.defaultIndex);
    this.status = `Starting the ${this.source.name}'s writing…`;
    const problem = this.source.start({
      middleHold: () => {
        if (this.closed || this.mode !== "writing") return;
        this.toggleLanguage();
      },
      indexHold: () => {
        if (this.closed) return;
        if (this.mode === "send") this.backToWriting();
        else this.openOptions();
      },
      indexDoubleTap: () => {
        if (this.closed || this.mode !== "writing") return;
        this.cancelPendingTap();
        this.toggleAutocorrect();
      },
      // Nothing is written while the options are open (backToWriting hands the band the text back).
      text: (text) => {
        if (this.closed || this.mode === "send" || this.usingSymbols || text === this.rawText) return;
        this.rawText = text;
        this.actions.requestRender();
      },
      symbol: (index, symbol, letters) => {
        if (this.closed || this.mode === "send") return;
        if (!this.usingSymbols) {
          this.usingSymbols = true;
          this.composer.clear();
        }
        this.composer.addSymbol(index, symbol, letters);
        this.actions.requestRender();
      },
      phase: (phase, message) => {
        if (this.closed) return;
        this.phase = phase;
        this.status = phase === "ready" ? "" : message;
        this.actions.requestRender();
      },
    });
    if (problem) {
      this.phase = "stopped";
      this.status = problem;
    }
  }

  /** Everything written so far. */
  get text(): string {
    return this.usingSymbols ? this.composer.text : this.rawText;
  }

  /** The text the menu would send: the recognized message, trimmed. */
  get message(): string {
    return this.text.trim();
  }

  private menuRows(): HandwritingMenuRow[] {
    const empty = !this.message;
    return [
      ...this.sendTargets.map((target) => ({ label: target.label, dim: empty, action: "send" as const, target })),
      { label: this.composer.farsi ? "Write English" : "Write Farsi", dim: false, action: "language" },
      { label: this.composer.capitalNext ? "Capital letter: on" : "Capital letter", dim: false, action: "capital" },
      { label: "Keep writing", dim: false, action: "keep-writing" },
      { label: "Discard", dim: false, action: "discard" },
    ];
  }

  /** The title, with what the writer has chosen: "Write · Farsi · Auto". */
  private title(): string {
    return `Write · ${this.composer.farsi ? "Farsi" : "English"} · ${this.composer.autocorrect ? "Auto" : "Auto off"}`;
  }

  /** The text, with a caret mark where the next letter goes when that isn't the end. */
  private textWithCaret(): string {
    if (!this.usingSymbols) return this.text;
    const { index, atEnd } = this.composer.caret;
    const text = this.text;
    return atEnd ? text : `${text.slice(0, index)}${CARET_MARK}${text.slice(index)}`;
  }

  private hint(): string {
    const fix = this.usingSymbols ? this.composer.undoableFix : null;
    if (fix) return `Swipe up: back to "${fix.original}"`;
    return "Tap: options · Double tap: auto · Middle tap: close";
  }

  paint(_ctx: LayerContext, paintBelow: () => GrayImage): GrayImage {
    const image = paintBelow();
    if (this.blankBehind) image.clear();
    if (this.mode === "send") {
      this.menu.setItems(this.menuRows());
      paintInputDialog(image, { title: "Options", status: "", text: this.message, menu: this.menu, low: true });
      return image;
    }
    const flash = this.flash && this.flash.untilMs > Date.now() ? this.flash.text : null;
    const status = flash ?? (this.phase === "ready" ? "" : this.status);
    paintInputDialog<HandwritingMenuRow>(image, {
      title: this.title(),
      status,
      statusValue: flash ? 255 : this.phase === "stopped" ? 200 : undefined,
      text: this.textWithCaret() || (this.phase === "ready" ? "(write letters in the air or on a surface)" : ""),
      menu: null,
      hint: this.hint(),
      low: true,
    });
    return image;
  }

  handleInput(event: InputEvent, _ctx: LayerContext): void {
    if (this.closed) return;
    if (this.mode === "send") return this.handleSendInput(event);
    switch (event.type) {
      case "swipe-left":
      case "swipe-right": {
        const direction = event.type === "swipe-left" ? -1 : 1;
        // Move where the next letter goes; erasing is drawn (the band's backspace stroke).
        if (this.usingSymbols) this.composer.moveCaret(direction);
        else if (direction < 0) this.rawText = dropLastCharacter(this.rawText);
        this.afterEdit();
        return;
      }
      case "swipe-down":
        this.edit(() => this.composer.newLine(), () => `${this.rawText}\n`);
        return;
      case "swipe-up":
        if (this.usingSymbols && this.composer.undoFix()) this.afterEdit();
        return;
      case "click":
        // The band can report a double tap as two taps, or its double tap late: wait a
        // moment, and open the options only if no second tap or double tap follows.
        if (this.pendingTap !== null) {
          this.cancelPendingTap();
          this.toggleAutocorrect();
          return;
        }
        this.pendingTap = setTimeout(() => {
          this.pendingTap = null;
          if (this.closed || this.mode !== "writing") return;
          this.openOptions();
        }, DONE_TAP_WAIT_MS);
        return;
      case "double-click":
        this.cancelPendingTap();
        // An index double tap switches autocorrect; the middle pinch (which arrives as a
        // double-click) closes.
        if (isIndexDoubleTap(event)) {
          this.toggleAutocorrect();
          return;
        }
        this.close();
        return;
      default:
        return;
    }
  }

  private handleSendInput(event: InputEvent): void {
    switch (event.type) {
      case "scroll-up":
      case "scroll-down":
        void this.menu.handleInput(event);
        this.actions.requestRender();
        return;
      case "swipe-up":
      case "swipe-down":
        void this.menu.handleInput({ ...event, type: event.type === "swipe-up" ? "scroll-up" : "scroll-down" });
        this.actions.requestRender();
        return;
      case "click": {
        const row = this.menu.selectedItem;
        if (!row) return;
        if (row.action === "send" && row.target) {
          if (this.message) this.sendToTarget(row.target);
        } else if (row.action === "language") {
          this.toggleLanguage();
          this.backToWriting();
        } else if (row.action === "capital") {
          this.composer.capitalNext = !this.composer.capitalNext;
          this.showFlash(this.composer.capitalNext ? "Next letter: capital" : "Capital off");
          this.backToWriting();
        } else if (row.action === "discard") this.close();
        else this.backToWriting();
        return;
      }
      case "double-click":
        this.backToWriting();
        return;
      default:
        return;
    }
  }

  /** The options: where to send it (first, selected), language, a capital, keep writing, discard. */
  private openOptions(): void {
    this.cancelPendingTap();
    this.mode = "send";
    this.menu.setItems(this.menuRows(), this.message ? this.defaultIndex : this.sendTargets.length);
    this.actions.requestRender();
  }

  private toggleAutocorrect(): void {
    this.composer.autocorrect = !this.composer.autocorrect;
    this.savePreferences();
    this.showFlash(`Auto ${this.composer.autocorrect ? "on" : "off"}`);
  }

  private toggleLanguage(): void {
    this.composer.farsi = !this.composer.farsi;
    this.savePreferences();
    this.showFlash(this.composer.farsi ? "Farsi" : "English");
  }

  private backToWriting(): void {
    this.mode = "writing";
    // What the band recognized meanwhile was dropped: carry on from the text as it is.
    this.source.setText(this.text);
    this.actions.requestRender();
  }

  private edit(withComposer: () => void, rawEdit: () => string): void {
    if (this.usingSymbols) withComposer();
    else this.rawText = rawEdit();
    this.afterEdit();
  }

  private afterEdit(): void {
    this.source.setText(this.text);
    this.actions.requestRender();
  }

  private cancelPendingTap(): void {
    if (this.pendingTap !== null) clearTimeout(this.pendingTap);
    this.pendingTap = null;
  }

  private savePreferences(): void {
    this.preferences?.save({ farsi: this.composer.farsi, autocorrect: this.composer.autocorrect });
  }

  private showFlash(text: string): void {
    this.flash = { text, untilMs: Date.now() + FLASH_MS };
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => {
      this.flashTimer = null;
      this.actions.requestRender();
    }, FLASH_MS);
    this.actions.requestRender();
  }

  private sendToTarget(target: VoiceSendTarget): void {
    const text = this.message;
    if (this.closed || !text) return;
    this.close();
    target.onSend(text);
  }

  private close(): void {
    if (this.closed) return;
    this.dismiss();
    // onRemoved normally ends the session; make sure it ends even if the layer was already off the stack.
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.flashTimer) clearTimeout(this.flashTimer);
    this.cancelPendingTap();
    this.source.stop();
    this.onClosed();
  }

  onRemoved(): void {
    this.finish();
  }
}

/** Drop the last user-perceived character (a whole emoji or accented letter, not half of one). */
export function dropLastCharacter(text: string): string {
  if (!text) return text;
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale?: string, options?: { granularity: string }) => { segment(text: string): Iterable<{ index: number }> } }).Segmenter;
  if (Segmenter) {
    let last = 0;
    for (const segment of new Segmenter(undefined, { granularity: "grapheme" }).segment(text)) last = segment.index;
    return text.slice(0, last);
  }
  return Array.from(text).slice(0, -1).join("");
}
