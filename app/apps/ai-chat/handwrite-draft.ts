import { HandwritingComposer, type WordLists } from "../../ui/shell/handwriting-composer";
import type { HandwritingListener, HandwritingPreferences, HandwritingSource } from "../../ui/shell/handwriting-input";

/** What the chat needs to write by hand: the band's recognizer and the writer's choices. */
export type HandwritingKit = { source: HandwritingSource; wordLists: WordLists; preferences?: HandwritingPreferences };

const NO_WORD_LISTS: WordLists = { english: () => null, persian: () => null };

/**
 * Writing by hand into the chat itself (no dialog over it): the band's recognizer feeds a
 * composer (autocorrect, Finglish), and the chat shows the text under the conversation.
 * The band's index hold and double tap and middle hold come here while it runs.
 */
export class HandwriteDraft {
  active = false;
  status = "";
  private composer: HandwritingComposer = new HandwritingComposer(NO_WORD_LISTS);
  private rawText = "";
  private usingSymbols = false;
  private kit: HandwritingKit | null = null;

  constructor(
    private readonly changed: () => void,
    /** The band's index hold or double tap: the chat's options. */
    private readonly options: () => void,
    /** A letter was written: the screen's idle countdown starts over, so it stays on while writing. */
    private readonly activity: () => void = () => {},
  ) {}

  get text(): string {
    return (this.usingSymbols ? this.composer.text : this.rawText).trim();
  }

  /** Language and Auto, for the status line. */
  get modeLabel(): string {
    return `${this.composer.farsi ? "Farsi" : "English"} · ${this.composer.autocorrect ? "Auto" : "Auto off"}`;
  }

  get farsi(): boolean {
    return this.composer.farsi;
  }

  /** Start writing (or carry on with what is there). Returns why it can't, or null. */
  start(kit: HandwritingKit): string | null {
    if (this.active) return null;
    this.kit = kit;
    const saved = kit.preferences?.load() ?? { farsi: false, autocorrect: true };
    if (!this.text) {
      this.composer = new HandwritingComposer(kit.wordLists ?? NO_WORD_LISTS, saved.autocorrect, saved.farsi);
      this.rawText = "";
      this.usingSymbols = false;
    }
    const listener: HandwritingListener = {
      text: (text) => {
        if (!this.active || this.usingSymbols || text === this.rawText) return;
        this.rawText = text;
        this.activity();
        this.changed();
      },
      symbol: (index, symbol, letters) => {
        if (!this.active) return;
        if (!this.usingSymbols) {
          this.usingSymbols = true;
          this.composer.clear();
        }
        this.composer.addSymbol(index, symbol, letters);
        this.activity();
        this.changed();
      },
      phase: (phase, message) => {
        if (!this.active) return;
        this.status = phase === "ready" ? this.writingStatus() : message;
        if (phase === "stopped") this.active = false;
        this.changed();
      },
      middleHold: () => this.toggleLanguage(),
      indexHold: () => this.options(),
      indexDoubleTap: () => this.toggleAutocorrect(),
    };
    this.active = true;
    this.status = `Starting the ${kit.source.name}'s handwriting…`;
    const problem = kit.source.start(listener);
    if (problem) {
      this.active = false;
      this.status = problem;
    } else if (this.text) {
      // Carrying on (after the screen slept, or the options): the recognizer starts
      // empty, so hand it what is there, or its first letter would replace it all.
      kit.source.setText(this.usingSymbols ? this.composer.text : this.rawText);
    }
    this.changed();
    return problem;
  }

  /** Stop the recognizer, keeping what was written (for the options). */
  pause(): void {
    if (!this.active) return;
    this.active = false;
    this.kit?.source.stop();
    this.status = "";
    this.changed();
  }

  /** Stop and forget what was written. */
  clear(): void {
    this.pause();
    this.rawText = "";
    this.usingSymbols = false;
    this.composer.clear();
    this.status = "";
    this.changed();
  }

  /** The band's thumb swipes while writing: move the caret (or erase), new line, undo a fix. */
  edit(kind: "left" | "right" | "newline" | "undo"): void {
    if (!this.active) return;
    if (this.usingSymbols) {
      if (kind === "left" || kind === "right") this.composer.moveCaret(kind === "left" ? -1 : 1);
      else if (kind === "newline") this.composer.newLine();
      else this.composer.undoFix();
    } else if (kind === "left") this.rawText = Array.from(this.rawText).slice(0, -1).join("");
    else if (kind === "newline") this.rawText += "\n";
    this.kit?.source.setText(this.usingSymbols ? this.composer.text : this.rawText);
    this.changed();
  }

  toggleLanguage(): void {
    this.composer.farsi = !this.composer.farsi;
    this.save();
    this.status = this.writingStatus();
    this.changed();
  }

  toggleAutocorrect(): void {
    this.composer.autocorrect = !this.composer.autocorrect;
    this.save();
    this.status = this.writingStatus();
    this.changed();
  }

  private writingStatus(): string {
    return `Writing · ${this.modeLabel} · tap when done`;
  }

  private save(): void {
    this.kit?.preferences?.save({ farsi: this.composer.farsi, autocorrect: this.composer.autocorrect });
  }
}
