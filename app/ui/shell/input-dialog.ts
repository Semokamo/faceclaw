import { GrayImage } from "../../graphics/image";
import { wrapText, truncateText } from "../../graphics/textwrap";
import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { Menu, type MenuDrawArgs } from "../menu-core";
import { lineStep, listRowHeight } from "../metrics";
import { minWindowHeight, minWindowTop, screenHeight, screenWidth } from "./geometry";

/**
 * The shared look of the shell's text dialogs (voice input, phone keyboard
 * input, and the assistant's reply): a solid box over whatever is on screen with a header
 * line (title, then status), the message so far, and either a menu of
 * destinations at the bottom or a gesture hint.
 */

const DIALOG_X = 40;
/** The screen less DIALOG_X on each side. */
function dialogW(): number {
  return screenWidth() - 2 * DIALOG_X;
}
// The dialog fits inside the min-height window band (like the other shell
// overlays), wherever the vertical position setting puts it.
const DIALOG_MARGIN_Y = 28;
function dialogH(): number {
  return minWindowHeight() - 2 * DIALOG_MARGIN_Y;
}
function textMaxWidth(): number {
  return dialogW() - 32;
}
const TEXT_LEFT = DIALOG_X + 16;
// Menu row boxes: 4px left of the text column, 2px shorter than the row
// pitch, with each row's label inset 8px / 4px into its box.
const MENU_X = TEXT_LEFT - 4;
function menuW(): number {
  return dialogW() - 24;
}
const MENU_ROW_GAP = 2;
const MENU_LABEL_INSET_X = 8;
const MENU_LABEL_INSET_Y = 4;
const HEADER_STATUS_GAP = 10;
const HINT_VALUE = 100;

/** Dialog top edge; band-relative, so computed per paint. */
function dialogY(): number {
  return minWindowTop() + DIALOG_MARGIN_Y;
}

export type InputDialogRow = {
  label: string;
  /** Drawn faint: the row is not currently selectable (e.g. nothing to send). */
  dim: boolean;
};

export type InputDialogContent<T extends InputDialogRow = InputDialogRow> = {
  title: string;
  status: string;
  /** Gray level of the status line. Default 130. */
  statusValue?: number;
  /** The message body (a placeholder when nothing has been captured yet). */
  text: string;
  /**
   * Menu along the bottom edge (see createInputDialogMenu), or null for none.
   * Height is reserved for every item.
   */
  menu: Menu<T> | null;
  /** Gesture hint drawn along the bottom edge when there is no menu. */
  hint?: string;
  /**
   * Low and compact (handwriting): only as tall as LOW_TEXT_LINES of text and the rows
   * need, near the bottom of the screen, below where the eyes rest.
   */
  low?: boolean;
  /** The model's reasoning, drawn dim in a box above the text (Hey Even's tap to show). */
  thinking?: string;
  /** Lines scrolled back from the end (the tail shows by default); clamped. */
  scrollBack?: number;
};

/** Gray of the thinking text and its box. */
const THINKING_TEXT = 120;
const THINKING_BOX = 60;
/** The thinking box's inner margin. */
const THINKING_INSET = 4;

/** Lines of text a low dialog shows (the latest ones). */
const LOW_TEXT_LINES = 3;
/** A low dialog's gap above the screen's bottom edge. */
const LOW_BOTTOM_MARGIN = 6;
/** Pitch of the dialog's text lines. */

/**
 * A wrapping menu of dialog rows, laid out and drawn the way paintInputDialog
 * expects. The owning layer keeps it across paints (so the selection sticks),
 * refreshes its rows with setItems, forwards scroll events to it, and hands
 * it to paintInputDialog while the menu is showing.
 */
export function createInputDialogMenu<T extends InputDialogRow>(items: readonly T[] = [], selectedIndex = 0): Menu<T> {
  return new Menu<T>({
    items,
    selectedIndex,
    wrap: true,
    rowGap: MENU_ROW_GAP,
    highlight: { radius: 6 },
    getHeight: () => listRowHeight(getDefaultSmallFont()),
    draw: drawMenuRow,
  });
}

function drawMenuRow({ image, item, x, y, selected }: MenuDrawArgs<InputDialogRow>): void {
  const value = item.dim ? 90 : selected ? 255 : 200;
  image.drawText(getDefaultSmallFont(), x + MENU_LABEL_INSET_X, y + MENU_LABEL_INSET_Y, item.label, value);
}

/** Paint the dialog onto `image` (an already-painted canvas of the layers below). */
export function paintInputDialog<T extends InputDialogRow>(image: GrayImage, content: InputDialogContent<T>): number {
  const font = getDefaultSmallFont();
  // The answer (and thinking) in the medium font, bigger than the header and menu.
  const body = getDefaultMediumFont();
  const linePitch = lineStep(body);
  const menuRowH = listRowHeight(font);
  const menu = content.menu;
  const rowCount = menu?.items.length ?? 0;
  // Reserve space for the actual number of rows this menu has, or one row for the hint.
  const reservedRows = rowCount > 0 ? rowCount : content.hint ? 1 : 0;
  const lowHeight = 12 + font.lineHeight + 12 + LOW_TEXT_LINES * linePitch + reservedRows * menuRowH + 8;
  const height = content.low ? Math.min(dialogH(), lowHeight) : dialogH();
  const top = content.low ? screenHeight() - height - LOW_BOTTOM_MARGIN : dialogY();

  // Solid dialog box over the underlying UI. Fill 1, not 0: identical after
  // 4bpp quantization, but 0 is transparent on the color-key shell surface.
  image.fillRect(DIALOG_X, top, dialogW(), height, 1);
  image.drawRect(DIALOG_X, top, dialogW(), height, 90);

  // Title and status share one header line, the status in the space after the title.
  const left = TEXT_LEFT;
  const headerY = top + 12;
  image.drawText(font, left, headerY, content.title, 220);
  const statusLeft = left + Math.ceil(font.measureText(content.title)) + HEADER_STATUS_GAP;
  const statusWidth = TEXT_LEFT + textMaxWidth() - statusLeft;
  image.drawText(font, statusLeft, headerY, truncateText(font, content.status, statusWidth), content.statusValue ?? 130);

  const textBottom = top + height - reservedRows * menuRowH - 8;
  const textTop = headerY + font.lineHeight + 12;
  const maxLines = Math.max(1, ((textBottom - textTop) / linePitch) | 0);

  // The tail of a long message stays in view: it is what was said last (or
  // where the phone keyboard is typing). Scrolling back shows earlier lines.
  const thinking = content.thinking?.trim()
    ? wrapText(body, content.thinking.trim(), textMaxWidth() - 2 * THINKING_INSET).map((text) => ({ text, thinking: true }))
    : [];
  const lines = [...thinking, ...wrapText(body, content.text, textMaxWidth()).map((text) => ({ text, thinking: false }))];
  const maxScroll = Math.max(0, lines.length - maxLines);
  const firstLine = maxScroll - Math.min(maxScroll, Math.max(0, content.scrollBack ?? 0));
  const shown = lines.slice(firstLine, firstLine + maxLines);
  const boxRows = shown.filter((line) => line.thinking).length;
  if (boxRows) {
    const boxTop = textTop - 2;
    image.drawRoundedRect(left - THINKING_INSET, boxTop, textMaxWidth() + THINKING_INSET, boxRows * linePitch + 2, THINKING_BOX, THINKING_INSET);
  }
  shown.forEach((line, index) => {
    image.drawText(body, left, textTop + index * linePitch, line.text, line.thinking ? THINKING_TEXT : 235);
  });

  if (menu && rowCount > 0) {
    // Row boxes are one pitch apart, the last ending 6px above the dialog's bottom edge.
    const menuTop = top + height - rowCount * menuRowH - 4;
    menu.paint(image, { x: MENU_X, y: menuTop, width: menuW(), height: rowCount * menuRowH - MENU_ROW_GAP }, true);
  } else if (content.hint) {
    // On the line the last menu row's label would occupy. Drawn flat: as its own
    // floating (depth) object it stayed on the glasses when the menu replaced it,
    // covering the selected bottom rows (Follow-up, Keep writing, Discard).
    image.drawText(font, left, top + height - menuRowH, truncateText(font, content.hint, textMaxWidth()), HINT_VALUE);
  }
  return maxScroll;
}

