import { mediaControllerBridge } from "../../native/media-controller";
import { stepBrightness } from "./brightness-picker-layer";

/** Volume changes by this much a twist step. */
const TWIST_VOLUME_STEP = 5;

/**
 * Pinch-and-twist anywhere (unless the window in front takes it): the volume while music
 * plays, else the glasses' brightness.
 */
export function systemTwist(direction: 1 | -1): void {
  const media = mediaControllerBridge.snapshot();
  const volume = media.available && media.playbackState === "playing" ? mediaControllerBridge.getMediaVolumePercent() : -1;
  if (volume >= 0) mediaControllerBridge.setMediaVolumePercent(Math.max(0, Math.min(100, volume + direction * TWIST_VOLUME_STEP)));
  else stepBrightness(direction);
}
