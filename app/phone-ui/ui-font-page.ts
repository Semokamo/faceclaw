/**
 * The glasses' UI (English) font, chosen from the phone: the same faces and
 * sizes the glasses' font picker (ui/font-picker.ts) offers, as check lists.
 */
import { listInstalledFonts, type InstalledFont } from "../graphics/installed-fonts";
import {
  defaultUiFontSize,
  fontSelectionLabel,
  getUiFontSelection,
  setUiFontSelection,
  TERMINUS_UI_SIZES,
  uiFontSizeAllowed,
  type BitmapFace,
  type UiFontSelection,
} from "../graphics/ui-fonts";
import { FONT_SIZE_CHOICES } from "../ui/font-picker";
import { onAnySettingChanged } from "../ui/dashboard-settings";
import { openSettingsPage, type SettingsRow } from "./settings-list";

const BITMAP_FACES: readonly { face: BitmapFace; label: string; detail: string }[] = [
  { face: "terminus", label: "Terminus", detail: "Crisp pixel font" },
  { face: "terminusv", label: "TerminusV", detail: "Pixel font, narrower letters; one size" },
];

/** Row text for an installed face: "Roboto", "Inter Light". */
function faceLabel(font: InstalledFont): string {
  return font.style && font.style !== "Regular" ? `${font.family} ${font.style}` : font.family;
}

/** The TTF size closest to `wanted` that keeps UI rows in range, or null if none does. */
function nearestAllowedSize(path: string, wanted: number): number | null {
  const allowed = FONT_SIZE_CHOICES.filter((size) => uiFontSizeAllowed(path, size));
  if (!allowed.length) return null;
  return allowed.reduce((best, size) => (Math.abs(size - wanted) < Math.abs(best - wanted) ? size : best));
}

/** The current selection's size, for keeping it across a face change. */
function currentSize(selection: UiFontSelection): number {
  return selection.kind === "ttf" ? selection.size : selection.size ?? TERMINUS_UI_SIZES[0];
}

export function uiFontLabel(): string {
  return fontSelectionLabel(getUiFontSelection());
}

export function openUiFontPage(): void {
  openSettingsPage({
    title: "English font",
    watch: (refresh) => onAnySettingChanged(refresh),
    sections: () => {
      const selection = getUiFontSelection();
      const fonts = listInstalledFonts();
      const faceRows: SettingsRow[] = [
        ...BITMAP_FACES.map((bitmap): SettingsRow => ({
          kind: "check",
          label: bitmap.label,
          detail: bitmap.detail,
          checked: selection.kind === "bitmap" && selection.face === bitmap.face,
          choose: () => {
            if (bitmap.face === "terminusv") {
              setUiFontSelection({ kind: "bitmap", face: "terminusv" });
              return;
            }
            const size = TERMINUS_UI_SIZES.reduce((best, s) => (Math.abs(s - currentSize(selection)) < Math.abs(best - currentSize(selection)) ? s : best));
            setUiFontSelection({ kind: "bitmap", face: "terminus", size, ...(selection.kind === "bitmap" && selection.bold ? { bold: true } : {}) });
          },
        })),
        ...fonts.map((font): SettingsRow => ({
          kind: "check",
          label: faceLabel(font),
          checked: selection.kind === "ttf" && selection.file === font.fileName,
          choose: () => {
            const size = nearestAllowedSize(font.path, selection.kind === "ttf" ? selection.size : defaultUiFontSize());
            if (size !== null) setUiFontSelection({ kind: "ttf", file: font.fileName, size });
          },
        })),
      ];
      let sizeRows: SettingsRow[] = [];
      if (selection.kind === "ttf") {
        const font = fonts.find((candidate) => candidate.fileName === selection.file);
        sizeRows = font
          ? FONT_SIZE_CHOICES.filter((size) => uiFontSizeAllowed(font.path, size)).map((size): SettingsRow => ({
              kind: "check", label: `${size}`, checked: selection.size === size,
              choose: () => setUiFontSelection({ ...selection, size }),
            }))
          : [];
      } else if (selection.face === "terminus") {
        const size = selection.size ?? TERMINUS_UI_SIZES[0];
        sizeRows = [
          ...TERMINUS_UI_SIZES.map((choice): SettingsRow => ({
            kind: "check", label: `${choice}`, checked: size === choice,
            choose: () => setUiFontSelection({ kind: "bitmap", face: "terminus", size: choice, ...(selection.bold ? { bold: true } : {}) }),
          })),
          {
            kind: "switch", label: "Bold", on: selection.bold === true,
            set: (on) => setUiFontSelection({ kind: "bitmap", face: "terminus", size, ...(on ? { bold: true } : {}) }),
          },
        ];
      }
      return [
        { header: "Face", footer: "Text on the glasses. Persian uses its own font (Farsi font). Install more faces from the Files app.", rows: faceRows },
        ...(sizeRows.length ? [{ header: "Size", rows: sizeRows }] : []),
      ];
    },
  });
}
