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
import { TranscriptScroll, transcriptLayout, wrapTranscribeText } from "../transcribe/transcript-model";
import { Conversation, clock } from "./conversation";
import { helpLines, resolveConversateModel, streamConversateHelp } from "./conversate-llm";
import { SpeakerPass, type PostBinary } from "./speakers";

const NO_MODEL_NOTICE = "No language model set up (Settings > Assistant).";
/** Lines of help shown at most, above the transcript. */
const HELP_LINES = 4;
/** Gap between the help and the transcript, with a rule in it. */
const HELP_GAP = 8;
const HELP_TEXT = 255;
const HELP_TAGS: Record<string, number> = { "Q:": 255, "Say:": 235, "Note:": 200 };
const TRANSCRIPT_TEXT = 150;
const PARTIAL_TEXT = 110;
const RULE = 60;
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
  private readonly scroll = new TranscriptScroll();
  private readonly meter = new MicLevelMeter();
  private readonly speakers: SpeakerPass | null;
  private help: string[] = [];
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
    const measureSmall = (line: string) => small.measureText(line);
    const elapsed = clock(Date.now() - this.conversation.startedAtMs);
    const speakerNote = this.speakers?.pending ? " · speakers…" : "";
    const status = this.problem ? "Setup needed"
      : voiceControlBridge.recordingFailed ? RECORDING_FAILED_NOTICE
      : this.notice || `${this.listening ? "Listening" : this.status} · ${elapsed}${speakerNote}`;
    const top = paintListeningHeader(image, small, "Conversate", status, this.listening && !this.problem ? this.meter : null, viewport.padding, voiceControlBridge.recording);
    const step = lineStep(small) + 2;
    const layout = transcriptLayout(viewport, top, small.lineHeight, step);

    if (this.problem) {
      const lines = wrapTranscribeText(measureSmall, `${this.problem}\n\nTap to check again.`, layout.textWidth);
      lines.forEach((line, i) => image.drawText(small, layout.textX, top + i * step, line, 230));
      return image;
    }

    // The help, in the larger font, at the top.
    let y = top;
    const helpStep = lineStep(medium) + 2;
    const shown = this.streaming ? helpLines(this.streaming) : this.help;
    const wrapped = shown.flatMap((line) => wrapTranscribeText((text) => medium.measureText(text), line, layout.textWidth).map((text, i) => ({ text, tag: i === 0 ? line.split(" ")[0]! : "" })));
    for (const line of wrapped.slice(0, HELP_LINES)) {
      image.drawText(medium, layout.textX, y, line.text, HELP_TAGS[line.tag] ?? HELP_TEXT);
      y += helpStep;
    }
    if (wrapped.length) {
      y += HELP_GAP / 2;
      image.fillRect(layout.textX, y, layout.textWidth, 1, RULE);
      y += HELP_GAP / 2;
    }

    // The transcript under it, newest at the bottom (scrolls).
    const lines = this.conversation.heard.flatMap((line) => wrapTranscribeText(measureSmall, line.text, layout.textWidth).map((text) => ({ text, gray: TRANSCRIPT_TEXT })));
    if (this.conversation.partial) {
      for (const text of wrapTranscribeText(measureSmall, this.conversation.partial, layout.textWidth)) lines.push({ text, gray: PARTIAL_TEXT });
    }
    if (!lines.length) lines.push({ text: this.listening ? "Listening to the conversation..." : "", gray: TRANSCRIPT_TEXT });
    const body = transcriptLayout(viewport, y, small.lineHeight, step);
    const first = this.scroll.layout(lines.length, body.pageLines);
    for (let i = first; i < Math.min(lines.length, first + body.drawnLines); i++) {
      image.drawText(small, body.textX, y + (i - first) * step, lines[i]!.text, lines[i]!.gray);
    }
    return image;
  }

  handleInput(event: InputEvent, ctx: LayerContext): void {
    if (event.type === "scroll-up" || event.type === "scroll-down") {
      this.scroll.scroll(event.type === "scroll-up" ? -3 : 3);
      ctx.actions.requestRender();
      return;
    }
    if (event.type === "click") {
      if (this.problem) this.retry();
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
      onProgress: (text) => { this.streaming = text; this.requestRender(); },
      onDone: (reply) => {
        this.active = null;
        this.streaming = "";
        const lines = helpLines(reply);
        if (lines.length) this.help = lines;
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
