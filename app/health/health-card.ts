import { type GrayImage, type UiFont } from "../graphics/image";
import { truncateText } from "../graphics/textwrap";
import { type DailySummary, type MetricSummary } from "./health-derive";

export type HealthCardData =
  | { kind: "live"; summary: DailySummary; hasSteps: boolean; hasCalories: boolean }
  | { kind: "fixture" | "empty" | "error" };

const PAD = 8;
/** The bars fill toward these (a day's steps, and active energy in kcal). */
const STEP_GOAL = 8000;
const CALORIE_GOAL = 500;
const BAR_HEIGHT = 6;
const BAR_GAP = 3;
/** The least room between rows; a taller card spreads them further. */
const ROW_GAP = 6;
const ICON_GAP = 4;
const CELL_GAP = 4;
const LABEL_VALUE = 170;
const NUMBER_VALUE = 235;
const BAR_BORDER = 90;
const BAR_FILL = 210;

/** Steps and calories over bars toward a goal, then sleep, heart rate, HRV and oxygen along the bottom (fits a 288 x 144 board slot). */
/** The card's icons, drawn by the caller's icon set (null draws none). */
export type HealthIcon = "footprints" | "flame" | "moon" | "heart-pulse" | "activity" | "droplet";
export type HealthIconSource = (name: HealthIcon, size: number) => GrayImage | null;

export function drawHealthCard(image: GrayImage, data: HealthCardData, small: UiFont, medium: UiFont, icons: HealthIconSource = () => null): void {
  if (data.kind !== "live") {
    image.drawText(small, PAD, PAD, "Health", 180);
    const top = PAD + small.lineHeight + 6;
    const title = data.kind === "fixture" ? "Sample data"
      : data.kind === "error" ? "Health unavailable" : "No health data today";
    const subtitle = data.kind === "fixture" ? "Open Health for details"
      : data.kind === "error" ? "Open Health to retry" : "Open Health to sync";
    const font = medium.measureText(title) <= image.width - PAD * 2 ? medium : small;
    const y = Math.round(top + (image.height - PAD - top - font.lineHeight - small.lineHeight - 6) / 2);
    const text = truncateText(font, title, image.width - PAD * 2);
    image.drawText(font, Math.round((image.width - font.measureText(text)) / 2), y, text, 240);
    const hint = truncateText(small, subtitle, image.width - PAD * 2);
    image.drawText(small, Math.round((image.width - small.measureText(hint)) / 2), y + font.lineHeight + 6, hint, 150);
    return;
  }

  const { summary } = data;
  const average = (metric: MetricSummary, units: string): string =>
    metric.hasData ? `${Math.round(metric.avg)}${units}` : "--";
  // Steps and calories, each a line over a bar toward the day's goal.
  const font = small;
  const iconSize = font.lineHeight;
  // Three rows (two with bars) spread evenly down the card.
  const barRow = font.lineHeight + BAR_GAP + BAR_HEIGHT;
  const rowGap = Math.max(ROW_GAP, Math.floor((image.height - 2 * PAD - 2 * barRow - font.lineHeight) / 2));
  let y = PAD;
  const goalRow = (icon: HealthIcon, label: string, value: number | null, goal: number): void => {
    const text = value === null ? "--" : value.toLocaleString("en-US");
    const labelLeft = drawIcon(image, icons, icon, PAD, y, iconSize);
    image.drawText(font, labelLeft, y, label, LABEL_VALUE);
    image.drawText(font, image.width - PAD - font.measureText(text), y, text, NUMBER_VALUE);
    const barY = y + font.lineHeight + BAR_GAP;
    const barWidth = image.width - 2 * PAD;
    image.drawRect(PAD, barY, barWidth, BAR_HEIGHT, BAR_BORDER);
    const filled = value === null ? 0 : Math.round((barWidth - 2) * Math.min(1, value / goal));
    if (filled > 0) image.fillRect(PAD + 1, barY + 1, filled, BAR_HEIGHT - 2, BAR_FILL);
    y = barY + BAR_HEIGHT + rowGap;
  };
  goalRow("footprints", "Steps", data.hasSteps ? summary.steps : null, STEP_GOAL);
  goalRow("flame", "Calories", data.hasCalories ? summary.calories : null, CALORIE_GOAL);

  // The rest along the bottom, an icon beside each.
  const cells: [HealthIcon, string][] = [
    // Short, without units: the icons say what each is.
    ["moon", summary.sleep ? hoursMinutes(summary.sleep.totalSec) : "--"],
    ["heart-pulse", average(summary.heartRate, "")],
    ["activity", average(summary.hrv, "")],
    ["droplet", average(summary.spo2, "%")],
  ];
  const bottom = y;
  const columnWidth = (image.width - 2 * PAD) / cells.length;
  cells.forEach(([icon, value], index) => {
    const left = PAD + Math.floor(index * columnWidth);
    const textLeft = drawIcon(image, icons, icon, left, bottom, iconSize);
    image.drawText(font, textLeft, bottom, truncateText(font, value, left + Math.floor(columnWidth) - CELL_GAP - textLeft), NUMBER_VALUE);
  });
}

/** 7:05 for seven hours and five minutes. */
function hoursMinutes(seconds: number): string {
  const minutes = Math.round(seconds / 60);
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
}

/** Draws the icon at (x, y) and returns where the text beside it starts. */
function drawIcon(image: GrayImage, icons: HealthIconSource, name: HealthIcon, x: number, y: number, size: number): number {
  const icon = icons(name, size);
  if (!icon) return x;
  image.drawImage(icon, x, y);
  return x + icon.width + ICON_GAP;
}
