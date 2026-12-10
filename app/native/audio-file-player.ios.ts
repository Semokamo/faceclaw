import { knownFolders, path as joinPath } from "@nativescript/core";

/** Playing a sound file through the phone's audio output: AirPods or other headphones when connected. */
export type AudioPlayback = { stop(): void; readonly playing: boolean };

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

export function playAudioFile(path: string, onEnded: () => void): AudioPlayback | null {
  current?.stop();
  try {
    const session = AVAudioSession.sharedInstance();
    // Playback (not the voice-chat route): follows the wearer's headphones.
    session.setCategoryModeOptionsError(AVAudioSessionCategoryPlayback, AVAudioSessionModeSpokenAudio, AVAudioSessionCategoryOptions.DuckOthers);
    session.setActiveError(true);
    const player = AVAudioPlayer.alloc().initWithContentsOfURLError(NSURL.fileURLWithPath(path));
    if (!player) return null;
    const delegate = PlaybackDelegate.new() as PlaybackDelegate;
    delegate.onEnded = () => {
      if (current === player) {
        current = null;
        _currentDelegate = null;
      }
      onEnded();
    };
    player.delegate = delegate;
    if (!player.play()) return null;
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
    };
  } catch (error) {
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
