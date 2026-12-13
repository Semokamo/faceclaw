/** Playing a sound file through the phone's audio output (headphones when connected). Not on Android yet. */
export type AudioPlayback = {
  stop(): void;
  readonly playing: boolean;
  /** Seconds played, and the whole length. */
  readonly position: number;
  readonly duration: number;
};

/** Whether headphones are the phone's audio output now. */
export function headphonesConnected(): boolean {
  return false;
}

export function lastPlaybackError(): string {
  return "not supported on this phone";
}

export function playAudioFile(_path: string, _onEnded: () => void): AudioPlayback | null {
  return null;
}

/** Write bytes next to the app's caches and give the path. */
export function writeCacheFile(_name: string, _bytes: Uint8Array): string | null {
  return null;
}

export function readFileBytes(_path: string): Uint8Array | null {
  return null;
}
