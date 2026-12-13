import { knownFolders, path as joinPath } from "@nativescript/core";

/** Playing a sound file through the phone's audio output: AirPods or other headphones when connected. */
export type AudioPlayback = {
  stop(): void;
  readonly playing: boolean;
  /** Seconds played, and the whole length. */
  readonly position: number;
  readonly duration: number;
};

let current: AVAudioPlayer | null = null;
/** Kept so the player's (weak) delegate lives while it plays. */
let _currentDelegate: NSObject | null = null;

@NativeClass()
class PlaybackDelegate extends NSObject implements AVAudioPlayerDelegate {
  static ObjCProtocols = [AVAudioPlayerDelegate];
  onEnded: () => void = () => {};

  audioPlayerDidFinishPlayingSuccessfully(_player: AVAudioPlayer, _flag: boolean): void {
    this.onEnded();
  }
}

/** Outputs that only the wearer hears: AirPods and other Bluetooth or wired headphones. */
const PRIVATE_OUTPUTS = new Set<string>([
  AVAudioSessionPortBluetoothA2DP, AVAudioSessionPortBluetoothHFP, AVAudioSessionPortBluetoothLE,
  AVAudioSessionPortHeadphones,
]);

/** Whether headphones (AirPods or others) are the phone's audio output now. */
export function headphonesConnected(): boolean {
  const outputs = AVAudioSession.sharedInstance().currentRoute.outputs;
  for (let index = 0; index < outputs.count; index++) {
    if (PRIVATE_OUTPUTS.has(outputs.objectAtIndex(index).portType)) return true;
  }
  return false;
}

let lastError = "";

/** Why the last playAudioFile returned null ("" after a success). */
export function lastPlaybackError(): string {
  return lastError;
}

/** The NSError's domain and code, from a NativeScript exception, for an error message. */
function errorCode(error: unknown): string {
  // NativeScript puts the NSError of an ...Error: call on the thrown object (as `error`).
  const wrapped = error as { error?: NSError; nativeException?: NSError };
  const native = wrapped?.error ?? wrapped?.nativeException;
  if (native && typeof native.code === "number") {
    // OSStatus codes are often four letters ('!pri', '!int'): show them that way.
    const code = native.code;
    const fourCC = code > 0 && code < 2 ** 32 ? String.fromCharCode((code >>> 24) & 255, (code >>> 16) & 255, (code >>> 8) & 255, code & 255) : "";
    return /^[\x20-\x7e]{4}$/.test(fourCC) ? `'${fourCC}'` : String(code);
  }
  return String((error as Error)?.message ?? error);
}

/**
 * Set the session up for playback and activate it. Tries spoken-audio playback that ducks
 * other audio, then mixing with others (which iOS allows from the background); returns the
 * last failure, or "" when the session is active.
 */
function prepareSession(): string {
  const session = AVAudioSession.sharedInstance();
  // While the microphone is in use (wake word, dictation) the session is already set
  // for playing and recording: switching it would cut the microphone off, or fail.
  const recording = session.category === AVAudioSessionCategoryPlayAndRecord;
  const attempts = recording ? [null] : [AVAudioSessionCategoryOptions.DuckOthers, AVAudioSessionCategoryOptions.MixWithOthers];
  let problem = "";
  for (const options of attempts) {
    try {
      if (options !== null) session.setCategoryModeOptionsError(AVAudioSessionCategoryPlayback, AVAudioSessionModeSpokenAudio, options);
      session.setActiveError(true);
      return "";
    } catch (error) {
      problem = `session ${errorCode(error)}`;
      console.warn(`playAudioFile: ${problem}`);
    }
  }
  return problem;
}

export function playAudioFile(path: string, onEnded: () => void): AudioPlayback | null {
  current?.stop();
  lastError = "";
  try {
    // A session that won't switch or activate (the app is in the background, the
    // microphone holds it) is no reason to give up: an active one may play anyway.
    const sessionProblem = prepareSession();
    const player = AVAudioPlayer.alloc().initWithContentsOfURLError(NSURL.fileURLWithPath(path));
    if (!player) {
      lastError = "the file didn't open";
      console.warn(`playAudioFile: can't open ${path}`);
      return null;
    }
    const delegate = PlaybackDelegate.new() as PlaybackDelegate;
    delegate.onEnded = () => {
      if (current === player) {
        current = null;
        _currentDelegate = null;
      }
      onEnded();
    };
    player.delegate = delegate;
    if (!player.play()) {
      lastError = sessionProblem ? `playback refused (${sessionProblem})` : "playback refused";
      console.warn("playAudioFile: play() refused");
      return null;
    }
    current = player;
    _currentDelegate = delegate;
    return {
      stop: () => {
        player.stop();
        if (current === player) {
          current = null;
          _currentDelegate = null;
        }
      },
      get playing() {
        return player.playing;
      },
      get position() {
        return Number(player.currentTime) || 0;
      },
      get duration() {
        return Number(player.duration) || 0;
      },
    };
  } catch (error) {
    lastError = String((error as Error)?.message ?? error);
    console.warn(`playAudioFile failed: ${error}`);
    return null;
  }
}

/** Write bytes into the app's temporary folder and give the path. */
export function writeCacheFile(name: string, bytes: Uint8Array): string | null {
  try {
    const target = joinPath.join(knownFolders.temp().path, name);
    const data = NSData.dataWithBytesLength(interop.handleof(bytes.buffer).add(bytes.byteOffset), bytes.byteLength);
    return data.writeToFileAtomically(target, true) ? target : null;
  } catch (error) {
    console.warn(`writeCacheFile failed: ${error}`);
    return null;
  }
}

/** A file's bytes, or null if it can't be read. */
export function readFileBytes(path: string): Uint8Array | null {
  const data = NSData.dataWithContentsOfFile(path);
  return data ? new Uint8Array(interop.bufferFromData(data)) : null;
}
