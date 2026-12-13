import { googleCloudKey } from "../ui/dashboard-settings";
import { fetchWithUserAgent } from "../util/http";

/**
 * Google Cloud Translation (the v2 REST API, which takes an API key) for Translate and
 * Captions. The key goes in a header, never in the URL.
 */
const TRANSLATE_URL = "https://translation.googleapis.com/language/translate/v2";
const TIMEOUT_MS = 10_000;

/** Google returns HTML entities in plain-text results unless asked for text; decode the few that still come. */
const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": "\"", "&#39;": "'" };

/** The text in `target` (ISO 639-1), from `source` or, when it's empty, the language Google detects. */
export async function googleTranslate(text: string, target: string, source = ""): Promise<string> {
  const key = googleCloudKey();
  if (!key) throw new Error("No Google key set");
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("Google Translate timed out")), TIMEOUT_MS);
  });
  try {
    const response = await Promise.race([fetchWithUserAgent(TRANSLATE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Goog-Api-Key": key },
      body: JSON.stringify({ q: text, target, format: "text", ...(source ? { source } : {}) }),
    }), timeout]);
    const body = await Promise.race([response.text(), timeout]);
    let parsed: any = null;
    try { parsed = JSON.parse(body); } catch { parsed = null; }
    if (!response.ok) {
      const message = String(parsed?.error?.message ?? "").split("\n")[0];
      throw new Error(response.status === 403
        ? `Google refused the key for translation${message ? `: ${message}` : " (turn on Cloud Translation API for it)"}`
        : `Google Translate failed (${response.status})${message ? `: ${message}` : ""}`);
    }
    const translated = String(parsed?.data?.translations?.[0]?.translatedText ?? "");
    return translated.replace(/&(amp|lt|gt|quot|#39);/g, (entity) => ENTITIES[entity] ?? entity);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}
