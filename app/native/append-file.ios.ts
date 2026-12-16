/** A file written in pieces as they come (the Recorder's audio), with its start rewritable. */
export type AppendFile = {
  append(bytes: Uint8Array): void;
  /** Overwrite bytes at the start (a header whose sizes are known at the end). */
  writeAt(offset: number, bytes: Uint8Array): void;
  close(): void;
};

function data(bytes: Uint8Array): NSData {
  const copy = new Uint8Array(bytes);
  return NSData.dataWithBytesLength(interop.handleof(copy.buffer), copy.byteLength);
}

/** Create (replacing) `path` and open it for writing, or null. */
export function createAppendFile(path: string): AppendFile | null {
  const manager = NSFileManager.defaultManager;
  if (!manager.createFileAtPathContentsAttributes(path, null, null)) return null;
  const handle = NSFileHandle.fileHandleForWritingAtPath(path);
  if (!handle) return null;
  return {
    // The ...Error forms throw (a full disk, say) instead of raising an Objective-C exception.
    append: (bytes) => { handle.seekToEndReturningOffsetError(null); handle.writeDataError(data(bytes)); },
    writeAt: (offset, bytes) => { handle.seekToOffsetError(offset); handle.writeDataError(data(bytes)); handle.seekToEndReturningOffsetError(null); },
    close: () => { handle.closeAndReturnError(); },
  };
}
