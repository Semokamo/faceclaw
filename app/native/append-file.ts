declare const java: any;

/** A file written in pieces as they come (the Recorder's audio), with its start rewritable. */
export type AppendFile = {
  append(bytes: Uint8Array): void;
  /** Overwrite bytes at the start (a header whose sizes are known at the end). */
  writeAt(offset: number, bytes: Uint8Array): void;
  close(): void;
};

function javaBytes(bytes: Uint8Array): any {
  // NativeScript Android makes a Java byte[] with Array.create.
  const array = (Array as any).create("byte", bytes.byteLength);
  for (let i = 0; i < bytes.byteLength; i++) array[i] = bytes[i]! > 127 ? bytes[i]! - 256 : bytes[i]!;
  return array;
}

/** Create (replacing) `path` and open it for writing, or null. */
export function createAppendFile(path: string): AppendFile | null {
  try {
    const file = new java.io.RandomAccessFile(path, "rw");
    file.setLength(0);
    return {
      append: (bytes) => { file.seek(file.length()); file.write(javaBytes(bytes)); },
      writeAt: (offset, bytes) => { file.seek(offset); file.write(javaBytes(bytes)); },
      close: () => file.close(),
    };
  } catch {
    return null;
  }
}
