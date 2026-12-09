import { getStringSetting, setStringSetting } from "../../native/settings-store";
import { type HandwritingPreferences } from "./handwriting-input";

const FARSI_KEY = "handwriting.farsi";
const AUTOCORRECT_KEY = "handwriting.autocorrect";

/** English or Finglish, and autocorrect, as the writer last left them. */
export const savedHandwritingPreferences: HandwritingPreferences = {
  load: () => ({
    farsi: getStringSetting(FARSI_KEY, "false") === "true",
    autocorrect: getStringSetting(AUTOCORRECT_KEY, "true") !== "false",
  }),
  save: ({ farsi, autocorrect }) => {
    setStringSetting(FARSI_KEY, String(farsi));
    setStringSetting(AUTOCORRECT_KEY, String(autocorrect));
  },
};
