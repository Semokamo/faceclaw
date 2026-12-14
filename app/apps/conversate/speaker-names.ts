/**
 * Conversate's speaker-labelled transcripts ("[0:12] Speaker 1: ..." lines, saved as
 * conversation-<stamp>-speakers.txt): the speakers in one, and renaming or merging them.
 * Merging is renaming one speaker to another's name.
 */

export const SPEAKERS_FILE_SUFFIX = "-speakers.txt";

const LINE = /^(\[[^\]]*\] )([^:\n]+): /;

/** The speakers in a transcript, with how many lines each said, in order of first line. */
export function speakersIn(text: string): Array<{ name: string; lines: number }> {
  const counts = new Map<string, number>();
  for (const line of text.split("\n")) {
    const match = LINE.exec(line);
    if (match) counts.set(match[2]!, (counts.get(match[2]!) ?? 0) + 1);
  }
  return [...counts].map(([name, lines]) => ({ name, lines }));
}

/** The transcript with every line of `from` labelled `to` (a name already there merges them). */
export function renameSpeaker(text: string, from: string, to: string): string {
  const name = to.replace(/[:\n]/g, " ").trim();
  if (!name || name === from) return text;
  return text.split("\n").map((line) => {
    const match = LINE.exec(line);
    return match && match[2] === from ? `${match[1]}${name}: ${line.slice(match[0].length)}` : line;
  }).join("\n");
}
