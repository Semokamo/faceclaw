/**
 * Loose name matching for spoken names: speech recognition often hears a name it doesn't
 * know as a near one ("Zohreh" → "Zoha"), so a chat whose name starts the same way or is a
 * few letters off still counts as a candidate.
 */

/** Letters two names must share at the start to be close. */
const SHARED_PREFIX = 3;
/** Closeness (1 - edit distance / longer length) at or above which two words are close. */
const CLOSE_RATIO = 0.6;

function words(text: string): string[] {
  // Accents dropped (combining marks after NFKD); words split on spaces and punctuation.
  return text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[\s.,;:!?'"()[\]{}\-_/\\|@#&*+=~`<>]+/).filter(Boolean);
}

function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = current;
  }
  return previous[b.length]!;
}

function wordCloseness(a: string, b: string): number {
  return 1 - editDistance(a, b) / Math.max(a.length, b.length, 1);
}

function sharedPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * How well `name` (the chat's) matches what was said: 0 when not close, else up to 1. Every
 * spoken word has to be close to one of the name's words.
 */
export function nameCloseness(spoken: string, name: string): number {
  const said = words(spoken);
  const nameWords = words(name);
  if (!said.length || !nameWords.length) return 0;
  let total = 0;
  for (const word of said) {
    let best = 0;
    for (const candidate of nameWords) {
      const closeness = wordCloseness(word, candidate);
      const prefix = Math.min(word.length, candidate.length) >= SHARED_PREFIX && sharedPrefix(word, candidate) >= SHARED_PREFIX;
      if (closeness >= CLOSE_RATIO || prefix) best = Math.max(best, closeness, prefix ? CLOSE_RATIO : 0);
    }
    if (best === 0) return 0;
    total += best;
  }
  return total / said.length;
}
