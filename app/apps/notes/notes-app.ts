import { GrayImage } from "../../graphics/image";
import { containsRtl, isRtlParagraph } from "../../graphics/rtl-text";
import { truncateText, wrapText } from "../../graphics/textwrap";
import { getDefaultLargeFont } from "../../graphics/ui-fonts";
import { type InputEvent } from "../../ui/gestures";
import { type Layer, type LayerContext } from "../../ui/layers";
import { MenuLayer, type MenuItem } from "../../ui/menu";
import { lineStep } from "../../ui/metrics";
import { createInProcessWindow, YieldAtRootLayer, type InProcessAppOptions, type InProcessWindow } from "../../ui/shell/in-process-window";
import { shell } from "../../ui/shell/shell";
import { WINDOW_MENU_LAYOUT } from "../../ui/window-menu";
import { addNote, appendToNote, deleteAllNotes, deleteNote, listNotes, onNotesChanged, type Note } from "./notes-store";

export const NOTES_WINDOW_ID = "notes";
export const NOTES_SURFACE_ID = `window:${NOTES_WINDOW_ID}`;

const LIST_LAYOUT = { page: true } as const;
const TEXT_VALUE = 230;
/** Characters of a note shown in the list. */
const PREVIEW_CHARS = 60;

/** Where the next dictated or handwritten text goes: a new note, or the end of one. */
type Target = { kind: "new" } | { kind: "append"; id: number };

/** Start voice (or handwriting) input once the gesture that asked for it has finished routing. */
function startInput(voice: boolean): void {
  setTimeout(() => {
    if (voice || !shell.startHandwritingInput()) shell.startVoiceInput();
  }, 0);
}

function preview(note: Note): string {
  const first = note.text.replace(/\s+/g, " ").trim();
  return first.length > PREVIEW_CHARS ? `${first.slice(0, PREVIEW_CHARS)}…` : first;
}

class NoteLayer implements Layer {
  private scroll = 0;

  constructor(
    private readonly id: number,
    private readonly setTarget: (target: Target) => void,
  ) {}

  private note(): Note | undefined {
    return listNotes().find((note) => note.id === this.id);
  }

  paint(ctx: LayerContext): GrayImage {
    const { width, height, padding } = ctx.stack.getBaseSize();
    const image = new GrayImage(width, height, 0);
    const font = getDefaultLargeFont();
    const areaWidth = width - padding.left - padding.right;
    const text = this.note()?.text ?? "";
    const lines = text.split("\n").flatMap((part) => wrapText(font, part, areaWidth));
    const visible = Math.max(1, Math.floor((height - padding.top - padding.bottom) / lineStep(font)));
    this.scroll = Math.max(0, Math.min(this.scroll, lines.length - visible));
    let y = padding.top;
    for (const raw of lines.slice(this.scroll, this.scroll + visible)) {
      const line = truncateText(font, raw, areaWidth);
      const x = containsRtl(line) && isRtlParagraph(line) ? padding.left + Math.max(0, areaWidth - font.measureText(line)) : padding.left;
      image.drawText(font, x, y, line, TEXT_VALUE);
      y += lineStep(font);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "double-click") ctx.stack.pop();
    else if (event.type === "scroll-down") this.scroll++;
    else if (event.type === "scroll-up") this.scroll = Math.max(0, this.scroll - 1);
    else if (event.type === "click") ctx.stack.push(this.options());
    ctx.actions.requestRender();
  }

  private options(): MenuLayer {
    const add = (voice: boolean) => (ctx: LayerContext) => {
      ctx.stack.pop();
      this.setTarget({ kind: "append", id: this.id });
      startInput(voice);
    };
    return new MenuLayer("Note", [
      { label: "Add by voice", onSelect: add(true) },
      { label: "Add by handwriting", onSelect: add(false) },
      {
        label: "Delete",
        onSelect: (ctx) => {
          ctx.stack.pop();
          ctx.stack.push(new MenuLayer("Delete this note?", [
            { label: "Delete", onSelect: (confirm) => { confirm.stack.pop(); confirm.stack.pop(); deleteNote(this.id); } },
            { label: "Cancel", onSelect: (confirm) => confirm.stack.pop() },
          ], WINDOW_MENU_LAYOUT));
        },
      },
    ], WINDOW_MENU_LAYOUT);
  }
}

export function createNotesAppWindow(options: InProcessAppOptions): InProcessWindow {
  let target: Target = { kind: "new" };
  const setTarget = (next: Target) => { target = next; };
  const items = (): MenuItem[] => [
    { label: "New note (voice)", onSelect: () => { target = { kind: "new" }; startInput(true); } },
    { label: "New note (handwriting)", onSelect: () => { target = { kind: "new" }; startInput(false); } },
    ...listNotes().map((note) => ({
      label: preview(note),
      onSelect: (ctx: LayerContext) => ctx.stack.push(new NoteLayer(note.id, setTarget)),
    })),
  ];
  const list = new MenuLayer(null, items(), LIST_LAYOUT);
  const app = createInProcessWindow({
    appId: "notes",
    windowId: NOTES_WINDOW_ID,
    title: "Notes",
    iconLetter: "No",
    icon: "file-text",
    closeable: true,
    // The window's own menu (band hold): delete every note, after asking.
    menuItems: () => listNotes().length ? [{
      label: "Delete all notes",
      onSelect: (ctx: LayerContext) => {
        ctx.stack.pop();
        ctx.stack.push(new MenuLayer(`Delete all ${listNotes().length} notes?`, [
          { label: "Delete all", onSelect: (confirm) => { confirm.stack.pop(); deleteAllNotes(); } },
          { label: "Cancel", onSelect: (confirm) => confirm.stack.pop() },
        ], WINDOW_MENU_LAYOUT));
      },
    }] : [],
    actions: options.actions,
    receiveTextInput: (text) => {
      if (target.kind === "append") appendToNote(target.id, text);
      else addNote(text);
      target = { kind: "new" };
    },
    baseLayer: new YieldAtRootLayer(list),
    submitFrame: options.submitFrame,
    setSurfaceVisible: options.setSurfaceVisible,
    removeSurface: options.removeSurface,
    onClosed: () => {
      unsubscribe();
      options.onClosed();
    },
  });
  const unsubscribe = onNotesChanged(() => {
    list.setItems(items());
    app.requestRender();
  });
  return app;
}
