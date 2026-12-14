/**
 * Who wants the Neural Band's pinch-and-twist right now (Music for its volume, the hub for
 * brightness or volume, the brightness picker). The band streams its gyroscope only while
 * someone does, or while "Pinch and twist to scroll" is on for everything, since streaming
 * costs band and phone battery. An owner may take the turns itself (onTurn); otherwise they
 * arrive as scrolling. The latest owner decides.
 */
type TurnHandler = (direction: 1 | -1) => void;

/** Owners in the order they asked, each with its own handler or null (scrolling). */
const owners = new Map<string, TurnHandler | null>();
const listeners = new Set<() => void>();

/** Ask for the dial; returns the release. */
export function wantBandTwist(owner: string, onTurn?: TurnHandler): () => void {
  const added = !owners.has(owner);
  owners.delete(owner);
  owners.set(owner, onTurn ?? null);
  if (added) notify();
  return () => {
    if (owners.delete(owner)) notify();
  };
}

export function bandTwistWanted(): boolean {
  return owners.size > 0;
}

/** What a turn does now: the latest owner's handler, or null to scroll. */
export function bandTwistHandler(): TurnHandler | null {
  return Array.from(owners.values()).at(-1) ?? null;
}

export function onBandTwistDemandChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}
