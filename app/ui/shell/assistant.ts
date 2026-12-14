import { type GrayImage } from "../../graphics/image";
import { GESTURE_DOUBLE_CLICK, type InputEvent } from "../gestures";
import { Layer, NEAR_DEPTH, type LayerActions, type LayerContext } from "../layers";
import { createInputDialogMenu, paintInputDialog, type InputDialogRow } from "./input-dialog";

const FOLLOW_UP_ROW = 1;
const THINKING_ROW = 2;
/** Lines one scroll step moves the reply. */
const SCROLL_LINES = 3;

function menuRows(thinking: boolean, shown: boolean): InputDialogRow[] {
  const rows: InputDialogRow[] = [{ label: "Done", dim: false }, { label: "Follow-up", dim: false }];
  if (thinking) rows.push({ label: shown ? "Hide thinking" : "Show thinking", dim: false });
  return rows;
}

/** A reply's inline <think>...</think> (local models) split from the answer. */
export function splitThinking(text: string): { reply: string; thinking: string } {
  const match = /<think>([\s\S]*?)(<\/think>|$)/.exec(text);
  if (!match) return { reply: text, thinking: "" };
  return { reply: (text.slice(0, match.index) + text.slice(match.index + match[0].length)).trim(), thinking: match[1]!.trim() };
}

/** thinking: turn running; done/error: finished, showing the Done/Follow-up menu. */
type AssistantPhase = "thinking" | "done" | "error";

export type AssistantLayerCallbacks = {
  /** Record another utterance and continue this conversation. */
  onFollowUp: () => void;
  /** Abort the in-flight turn (double-click while thinking). */
  onCancel: () => void;
  /** The user closed the overlay (Done). */
  onClose: () => void;
  /** The layer left the stack by any path (Done, or the screen sleeping). */
  onRemoved?: () => void;
};

/**
 * The assistant overlay: streamed reply text with a status line for tool
 * activity, and a Done / Follow-up menu once the turn ends. Double-click
 * cancels an in-flight turn. The shell owns the AssistantSession and drives
 * this layer's state through the on* methods as the turn streams.
 */
export class AssistantLayer implements Layer {
  readonly depth = NEAR_DEPTH;
  private phase: AssistantPhase = "thinking";
  private replyText = "";
  private status = "Thinking...";
  private streamedThinking = "";
  private showThinking = false;
  /** Lines scrolled back from the reply's end, and the most there is to scroll. */
  private scrollBack = 0;
  private maxScroll = 0;
  private readonly menu = createInputDialogMenu(menuRows(false, false));

  constructor(
    private readonly actions: LayerActions,
    private readonly callbacks: AssistantLayerCallbacks,
  ) {}

  /** Shell: a new turn (initial utterance or follow-up) is starting. */
  startTurn(): void {
    this.phase = "thinking";
    this.replyText = "";
    this.streamedThinking = "";
    this.scrollBack = 0;
    this.status = "Thinking...";
    this.menu.select(0);
    this.actions.requestRender();
  }

  onTextDelta(_delta: string, textSoFar: string): void {
    this.replyText = textSoFar;
    if (this.phase === "thinking") this.status = "Thinking...";
    this.actions.requestRender();
  }

  onThinking(thinking: string): void {
    this.streamedThinking = thinking;
    if (this.showThinking) this.actions.requestRender();
  }

  /** The reply without inline thinking, and all the thinking (streamed or inline). */
  private parts(): { reply: string; thinking: string } {
    const { reply, thinking } = splitThinking(this.replyText);
    return { reply, thinking: [this.streamedThinking.trim(), thinking].filter(Boolean).join("\n\n") };
  }

  onToolActivity(label: string): void {
    if (this.phase === "thinking") this.status = `→ ${label}`;
    this.actions.requestRender();
  }

  onTurnDone(): void {
    this.phase = "done";
    this.status = this.parts().reply.trim() ? "" : "(no reply)";
    this.refreshMenu();
    this.menu.select(0);
    this.actions.requestRender();
  }

  onError(message: string): void {
    this.phase = "error";
    this.status = message;
    this.menu.select(0);
    this.actions.requestRender();
  }

  paint(_ctx: LayerContext, paintBelow: () => GrayImage): GrayImage {
    const image = paintBelow();
    const inMenu = this.phase !== "thinking";
    const { reply, thinking } = this.parts();
    this.maxScroll = paintInputDialog(image, {
      title: this.phase === "thinking" ? "Assistant ●" : "Assistant",
      status: this.status,
      statusValue: this.phase === "error" ? 200 : 130,
      text: reply,
      thinking: this.showThinking ? thinking || "…" : undefined,
      scrollBack: this.scrollBack,
      menu: inMenu ? this.menu : null,
      hint: inMenu ? undefined : `Tap: ${this.showThinking ? "hide" : "show"} thinking · ${GESTURE_DOUBLE_CLICK} cancel`,
    });
    this.scrollBack = Math.min(this.scrollBack, this.maxScroll);
    return image;
  }

  handleInput(event: InputEvent, _ctx: LayerContext): void {
    if (this.phase === "thinking") {
      if (event.type === "click") {
        this.toggleThinking();
        return;
      }
      if (event.type === "scroll-up" || event.type === "scroll-down") {
        this.scrollText(event.type === "scroll-up" ? SCROLL_LINES : -SCROLL_LINES);
        return;
      }
      if (event.type === "double-click") {
        this.callbacks.onCancel();
        this.phase = "done";
        this.status = "Cancelled";
        this.menu.select(0);
        this.actions.requestRender();
      }
      return;
    }
    // done / error: the Done / Follow-up menu.
    switch (event.type) {
      case "scroll-up":
        // From the top row, up scrolls back through a long reply.
        if ((this.menu.selectedIndex ?? 0) === 0) {
          if (this.scrollBack < this.maxScroll) this.scrollText(SCROLL_LINES);
          return;
        }
        this.menu.select((this.menu.selectedIndex ?? 0) - 1);
        this.actions.requestRender();
        return;
      case "scroll-down":
        if (this.scrollBack > 0) {
          this.scrollText(-SCROLL_LINES);
          return;
        }
        this.menu.select(Math.min(this.menu.items.length - 1, (this.menu.selectedIndex ?? 0) + 1));
        this.actions.requestRender();
        return;
      case "click":
        if (this.menu.selectedIndex === THINKING_ROW) {
          this.toggleThinking();
          this.refreshMenu();
        } else if (this.menu.selectedIndex === FOLLOW_UP_ROW) {
          this.callbacks.onFollowUp();
        } else {
          this.callbacks.onClose();
        }
        return;
      case "double-click":
        this.callbacks.onClose();
        return;
      default:
        return;
    }
  }

  private toggleThinking(): void {
    this.showThinking = !this.showThinking;
    this.actions.requestRender();
  }

  private scrollText(lines: number): void {
    this.scrollBack = Math.max(0, Math.min(this.maxScroll, this.scrollBack + lines));
    this.actions.requestRender();
  }

  private refreshMenu(): void {
    const index = this.menu.selectedIndex ?? 0;
    this.menu.setItems(menuRows(Boolean(this.parts().thinking), this.showThinking), index);
  }

  onRemoved(): void {
    this.callbacks.onRemoved?.();
  }
}
