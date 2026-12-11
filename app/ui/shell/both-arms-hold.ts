import type { InputEvent } from "../gestures";

/** How long both touchpads must be held to toggle silent mode. */
export const BOTH_ARMS_HOLD_MS = 3_000;
/** The second arm's hold must begin within this long of the first's to count as together. */
const PAIR_WINDOW_MS = 1_500;

type Arm = "left-arm" | "right-arm";

/**
 * Notices both glasses touchpads held at once: each arm's long-press marks it held, its
 * long-press-release lets go. Once both are held, onHeld fires after BOTH_ARMS_HOLD_MS
 * from the first press unless either lets go first.
 */
export class BothArmsHold {
  private readonly heldSince = new Map<Arm, number>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly onHeld: () => void) {}

  /** Feed an input; true when it made (or keeps) both arms held, so it shouldn't act alone. */
  observe(event: InputEvent): boolean {
    if (!("source" in event) || (event.source !== "left-arm" && event.source !== "right-arm")) return false;
    const arm: Arm = event.source;
    const other: Arm = arm === "left-arm" ? "right-arm" : "left-arm";
    if (event.type === "long-press") {
      this.heldSince.set(arm, event.timestampMs);
      const otherSince = this.heldSince.get(other);
      if (otherSince === undefined || event.timestampMs - otherSince > PAIR_WINDOW_MS) return false;
      if (!this.timer) {
        const elapsed = event.timestampMs - otherSince;
        this.timer = setTimeout(() => {
          this.timer = null;
          this.heldSince.clear();
          this.onHeld();
        }, Math.max(0, BOTH_ARMS_HOLD_MS - elapsed));
      }
      return true;
    }
    if (event.type === "long-press-release") {
      const wasPair = this.timer !== null;
      this.heldSince.delete(arm);
      this.cancel();
      return wasPair;
    }
    return false;
  }

  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
