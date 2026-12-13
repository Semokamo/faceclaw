/**
 * Who wants the Neural Band's pinch-and-twist right now (Music for its volume, the brightness
 * picker). The band streams its gyroscope only while someone does, or while "Pinch and twist
 * to scroll" is on for everything, since streaming costs band and phone battery.
 */
const owners = new Set<string>();
const listeners = new Set<() => void>();

/** Ask for the dial; returns the release. */
export function wantBandTwist(owner: string): () => void {
  const added = !owners.has(owner);
  owners.add(owner);
  if (added) notify();
  return () => {
    if (owners.delete(owner)) notify();
  };
}

export function bandTwistWanted(): boolean {
  return owners.size > 0;
}

export function onBandTwistDemandChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function notify(): void {
  for (const listener of Array.from(listeners)) listener();
}
