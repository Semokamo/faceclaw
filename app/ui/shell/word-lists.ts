import { knownFolders } from "@nativescript/core";
import { PersianDictionary } from "./finglish";
import { EnglishDictionary, type WordLists } from "./handwriting-composer";

/** The bundled word lists (app/assets/dict), read the first time each is needed. */
let english: EnglishDictionary | null | undefined;
let persian: PersianDictionary | null | undefined;

function readBundled(name: string): string | null {
  try {
    return knownFolders.currentApp().getFile(`assets/dict/${name}`).readTextSync();
  } catch (error) {
    console.warn(`handwriting: word list ${name} unavailable`, error);
    return null;
  }
}

export const bundledWordLists: WordLists = {
  english: () => {
    if (english === undefined) {
      const text = readBundled("en.txt");
      english = text ? EnglishDictionary.parse(text) : null;
    }
    return english;
  },
  persian: () => {
    if (persian === undefined) {
      const text = readBundled("fa.txt");
      persian = text ? PersianDictionary.parse(text) : null;
    }
    return persian;
  },
};
