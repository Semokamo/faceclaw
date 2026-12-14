import { GrayImage } from "../../graphics/image";
import { getDefaultMediumFont, getDefaultSmallFont } from "../../graphics/ui-fonts";
import { lineStep } from "../../ui/metrics";
import { MicLevelMeter, paintListeningHeader, RECORDING_FAILED_NOTICE } from "../../ui/listening-header";
import { writeTextToDownloads } from "../../native/file-access";
import { voiceControlBridge } from "../../native/voice-control";
import { googleCloudKey } from "../../ui/dashboard-settings";
import { Layer, type LayerContext } from "../../ui/layers";
import { type InputEvent } from "../../ui/gestures";
import { type LlmStreamHandle } from "../../assistant/llm-protocol";
import { wrapTranscribeText } from "../transcribe/transcript-model";
import { Conversation, clock } from "./conversation";
import { helpLines, resolveConversateModel, streamConversateHelp } from "./conversate-llm";
import { SpeakerPass, type PostBinary } from "./speakers";

const NO_MODEL_NOTICE = "No language model set up (Settings > Assistant).";
/** A pop-up stays this long, then the view is clear again. */
const POPUP_SHOWN_MS = 12_000;
/** The pop-up card: frame gray, corner radius, inner margin, and gap below the header. */
const POPUP_FRAME = 150;
const POPUP_RADIUS = 8;
const POPUP_INSET = 10;
const POPUP_GAP = 10;
/** Text gray per tag: what needs attention brightest. */
const HELP_TAGS: Record<string, number> = { "Check:": 255, "Answer:": 255, "Say:": 235, "Note:": 200 };
const HELP_TEXT = 235;
const PAGE_TEXT = 110;
/** How often (ms) to check whether new help is due. */
const HELP_CHECK_MS = 2_000;

/**
 * Conversate: listens to a conversation and shows short help as it goes (answers, things to
 * say, notes) from the assistant's model, the transcript under it. Continuous capture is held
 * by the app wrapper. The transcript (with the help shown) is saved to Downloads when the app
 * closes or from its menu; the audio also goes to Google piece by piece in the background to
 * label who said what, and that version is saved next to it.
 */
export class ConversateLayer implements Layer {
  private status = "Starting microphone...";
  private listening = false;
  private notice = "";
  private problem: string | null = null;
  private readonly conversation = new Conversation(Date.now());
  private readonly meter = new MicLevelMeter();
  private readonly speakers: SpeakerPass | null;
  /** Every pop-up so far, newest last; `viewing` is the one shown (scrolled back to), or null for the newest. */
  private readonly popups: Array<{ lines: string[]; at: number }> = [];
  private viewing: number | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private streaming = "";
  private active: LlmStreamHandle | null = null;
  private requestRender: () => void = () => {};
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubscribe: Array<() => void> = [];
  private removed = false;
  private saved = false;

  constructor(private readonly stamp: string, private readonly retry: () => void, post: PostBinary | null) {
    this.speakers = post && googleCloudKey() ? new SpeakerPass(googleCloudKey, post, () => this.requestRender()) : null;
  }

  start(requestRender: () => void, isVisible: () => boolean): void {
    this.requestRender = requestRender;
    this.meter.start(requestRender, isVisible);
    this.unsubscribe.push(
      voiceControlBridge.onTranscript((event) => {
        this.conversation.accept(event.text, event.isFinal, Date.now());
        requestRender();
      }),
      voiceControlBridge.onStatus((state) => {
        this.status = state.status;
        this.listening = state.listening;
        requestRender();
      }),
      voiceControlBridge.onCapturePcm((pcm) => this.speakers?.accept(pcm)),
    );
    this.timer = setInterval(() => {
      if (this.conversation.wantsHelp(Date.now())) this.askForHelp();
    }, HELP_CHECK_MS);
  }

  setProblem(problem: string | null): void {
    this.problem = problem;
    this.requestRender();
  }

  paint(ctx: LayerContext): GrayImage {
    const small = getDefaultSmallFont();
    const medium = getDefaultMediumFont();
    const viewport = ctx.stack.getBaseSize();
    const image = new GrayImage(viewport.width, viewport.height, 0);
    const elapsed = clock(Date.now() - this.conversation.startedAtMs);
    const speakerNote = this.speakers?.pending ? " · speakers…" : "";
    const status = this.problem ? "Setup needed"
      : voiceControlBridge.recordingFailed ? RECORDING_FAILED_NOTICE
      : this.notice || `${this.listening ? "Listening" : this.status} · ${elapsed}${speakerNote}`;
    const top = paintListeningHeader(image, small, "Conversate", status, this.listening && !this.problem ? this.meter : null, viewport.padding, voiceControlBridge.recording);
    const { padding, width, height } = viewport;
    const textX = padding.left;
    const textWidth = width - padding.left - padding.right;

    if (this.problem) {
      const lines = wrapTranscribeText((line) => small.measureText(line), `${this.problem}\n\nTap to check again.`, textWidth);
      lines.forEach((line, i) => image.drawText(small, textX, top + i * (lineStep(small) + 2), line, 230));
      return image;
    }

    // Nothing but the header until there is help to show: a pop-up card.
    const shown = this.shownPopup();
    if (!shown) return image;
    const lines = this.streaming && this.viewing === null ? helpLines(this.streaming) : shown.lines;
    const innerWidth = textWidth - 2 * POPUP_INSET;
    const wrapped = lines.flatMap((line) => wrapTranscribeText((text) => medium.measureText(text), line, innerWidth)
      .map((text, i) => ({ text, value: i === 0 ? HELP_TAGS[line.split(" ")[0]!] ?? HELP_TEXT : HELP_TEXT })));
    const step = lineStep(medium) + 2;
    const cardTop = top + POPUP_GAP;
    const room = height - padding.bottom - cardTop;
    const fitting = Math.max(1, Math.floor((room - 2 * POPUP_INSET) / step));
    const shownLines = wrapped.slice(0, fitting);
    const cardHeight = Math.min(room, shownLines.length * step + 2 * POPUP_INSET);
    image.fillRoundedRect(textX, cardTop, textWidth, cardHeight, 1, POPUP_RADIUS);
    image.drawRoundedRect(textX, cardTop, textWidth, cardHeight, POPUP_FRAME, POPUP_RADIUS);
    shownLines.forEach((line, i) => image.drawText(medium, textX + POPUP_INSET, cardTop + POPUP_INSET + i * step, line.text, line.value));
    if (this.viewing !== null) {
      const page = `${this.viewing + 1}/${this.popups.length}`;
      image.drawText(small, textX + textWidth - small.measureText(page), cardTop + cardHeight + 4, page, PAGE_TEXT);
    }
    return image;
  }

  /** The pop-up to show: one scrolled back to, else the newest while it is fresh. */
  private shownPopup(): { lines: string[] } | null {
    if (this.viewing !== null) return this.popups[this.viewing] ?? null;
    if (this.streaming) return { lines: [] };
    const newest = this.popups[this.popups.length - 1];
    return newest && Date.now() - newest.at < POPUP_SHOWN_MS ? newest : null;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    // Up/down page through earlier pop-ups; past the newest, back to the clear view.
    if (event.type === "scroll-up" || event.type === "scroll-down") {
      if (!this.popups.length) return;
      const last = this.popups.length - 1;
      const current = this.viewing ?? last + 1;
      const next = event.type === "scroll-up" ? Math.max(0, current - 1) : current + 1;
      this.viewing = next > last ? null : next;
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "click") {
      if (this.problem) this.retry();
      else if (this.viewing !== null) { this.viewing = null; ctx.actions.requestRender(); }
      else this.askForHelp();
      return;
    }
    if (event.type === "double-click") ctx.stack.pop();
  }

  /** Ask the model about the conversation now (a tap, or enough new speech). */
  askForHelp(): void {
    if (this.removed || this.active) return;
    const transcript = this.conversation.transcript();
    if (!transcript.trim()) return;
    const model = resolveConversateModel();
    if (!model) {
      this.notice = NO_MODEL_NOTICE;
      this.requestRender();
      return;
    }
    this.conversation.asked(Date.now());
    this.streaming = "";
    const handle = streamConversateHelp(model, {
      transcript,
      given: this.popups.flatMap((popup) => popup.lines),
      onProgress: (text) => { this.streaming = text; this.requestRender(); },
      onDone: (reply) => {
        this.active = null;
        this.streaming = "";
        const lines = helpLines(reply);
        if (lines.length) {
          this.popups.push({ lines, at: Date.now() });
          // Repaint when it's time to clear it.
          if (this.hideTimer !== null) clearTimeout(this.hideTimer);
          this.hideTimer = setTimeout(() => this.requestRender(), POPUP_SHOWN_MS + 50);
        }
        this.conversation.addHelp(lines, Date.now());
        this.notice = "";
        this.requestRender();
      },
      onError: (message) => {
        this.active = null;
        this.streaming = "";
        this.notice = `Help failed: ${message}`;
        this.requestRender();
      },
    });
    this.active = handle;
  }

  /** Save the transcript (and the help shown) to Downloads. */
  save(): void {
    if (!this.conversation.heard.length) {
      this.notice = "Nothing to save yet.";
      this.requestRender();
      return;
    }
    const filename = `conversation-${this.stamp}.txt`;
    const path = writeTextToDownloads(filename, this.conversation.savedText(`Conversation ${this.stamp}`));
    this.notice = path ? `Saved ${filename}` : "Save failed (check file access).";
    this.saved = Boolean(path);
    this.requestRender();
  }

  onRemoved(): void {
    this.removed = true;
    this.meter.stop();
    if (this.timer !== null) clearInterval(this.timer);
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.timer = null;
    this.active?.cancel();
    this.active = null;
    for (const off of this.unsubscribe.splice(0)) off();
    // Closing keeps the conversation: the transcript now, the speaker-labelled one when ready.
    if (this.conversation.heard.length) {
      if (!this.saved) this.save();
      void this.saveSpeakers();
    }
  }

  /** Finish the speaker pass and save "conversation-<stamp>-speakers.txt". */
  private async saveSpeakers(): Promise<void> {
    if (!this.speakers) return;
    const parts = await this.speakers.finish();
    if (!parts.length) return;
    const text = [`Conversation ${this.stamp} (speakers)`, "", ...parts.map((part) => `[${clock(part.startMs)}] ${part.speaker}: ${part.text}`)].join("\n");
    writeTextToDownloads(`conversation-${this.stamp}-speakers.txt`, `${text}\n`);
  }
}
