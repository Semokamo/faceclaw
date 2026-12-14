import { mediaControllerBridge } from "../../native/media-controller";
import { brightnessSetting, brightnessSettingToLevel } from "../dashboard-settings";
import { postAmbientCard } from "./ambient-cards";
import { stepBrightness } from "./brightness-picker-layer";

/** Volume changes by this much a twist step. */
const TWIST_VOLUME_STEP = 5;
/** How long the level stays up after the last step. */
const LEVEL_SHOWN_MS = 1500;
const LEVEL_CARD_ID = "twist-level";

/**
 * Pinch-and-twist anywhere (unless the window in front takes it): the volume while music
 * plays, else the glasses' brightness. A small card shows the new level.
 */
export function systemTwist(direction: 1 | -1): void {
  const media = mediaControllerBridge.snapshot();
  const volume = media.available && media.playbackState === "playing" ? mediaControllerBridge.getMediaVolumePercent() : -1;
  if (volume >= 0) {
    const next = Math.max(0, Math.min(100, volume + direction * TWIST_VOLUME_STEP));
    mediaControllerBridge.setMediaVolumePercent(next);
    showLevel("Volume", next);
    return;
  }
  stepBrightness(direction);
  const level = brightnessSettingToLevel(brightnessSetting.get());
  if (level !== null) showLevel("Brightness", level);
}

function showLevel(label: string, level: number): void {
  postAmbientCard({ id: LEVEL_CARD_ID, title: `${label}  ${Math.round(level)}%`, lines: [], level, expiresAtMs: Date.now() + LEVEL_SHOWN_MS });
}
