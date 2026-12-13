import { type ToolSpec } from "./tool-registry";

/**
 * Small models (a 9B on the user's own server) pick tools far better from a short list.
 * For them a turn offers only the tools its request is about: by words in the request,
 * plus the open app's own tools, the glasses' basics, and any tool already used in the
 * conversation (a follow-up like "and delete it" names no topic). Pure, for the tests.
 */

/** Tool-name prefixes and the words (English and Persian) that bring them into a turn. */
const TOPICS: ReadonlyArray<{ prefixes: readonly string[]; words: RegExp }> = [
  { prefixes: ["alarm."], words: /alarm|wake me|زنگ|بیدار/i },
  { prefixes: ["timer.", "stopwatch."], words: /timer|stopwatch|minutes?|seconds?|countdown|تایمر|دقیقه|ثانیه/i },
  { prefixes: ["calendar."], words: /calendar|meeting|event|appointment|schedule|today|tomorrow|week|تقویم|جلسه|قرار|فردا|امروز/i },
  { prefixes: ["notes."], words: /note|remember|write down|یادداشت|بنویس|یادم/i },
  { prefixes: ["roam."], words: /todo|to-do|task|roam|کار/i },
  { prefixes: ["telegram.", "app.telegram."], words: /telegram|message|chat|send|tell |text |پیام|تلگرام|بفرست|بگو/i },
  { prefixes: ["nav.", "app.navigate."], words: /navigat|route|direction|go to|take me|how far|walk|drive|transit|مسیر|برو|برسم|راه/i },
  { prefixes: ["media."], words: /music|song|play|pause|skip|next|spotify|album|track|آهنگ|موسیقی|پخش/i },
  { prefixes: ["notifications."], words: /notification|نوتیف|اعلان/i },
  { prefixes: ["apps."], words: /open|launch|close|app|folder|switch to|باز کن|ببند|برنامه/i },
];
/** Always offered: they are short and asked for in many words. */
const ALWAYS = ["glasses."];

export function relevantTools(
  specs: readonly ToolSpec[],
  request: string,
  foregroundApp: string | null,
  usedTools: ReadonlySet<string>,
): ToolSpec[] {
  const prefixes = new Set<string>(ALWAYS);
  for (const topic of TOPICS) if (topic.words.test(request)) for (const prefix of topic.prefixes) prefixes.add(prefix);
  if (foregroundApp) prefixes.add(`app.${foregroundApp}.`);
  return specs.filter((spec) => usedTools.has(spec.name) || Array.from(prefixes).some((prefix) => spec.name.startsWith(prefix)));
}
