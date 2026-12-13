/**
 * Pure parts of the Telegram app: turning TDLib objects (JSON, see
 * core.telegram.org/tdlib/docs) into the short text the glasses show.
 */

/** One-line text for a message's content; media is a bracketed label, with its caption. */
/** Photos are fetched at about the display's width, not larger. */
const PHOTO_TARGET_WIDTH = 640;

/** The file to show for a photo message: the smallest size at least the display's width (else the largest). */
export function photoFileId(content: any): number | null {
  if (content?.["@type"] !== "messagePhoto") return null;
  const sizes: any[] = Array.isArray(content?.photo?.sizes) ? content.photo.sizes : [];
  const usable = sizes.filter((size) => typeof size?.photo?.id === "number").sort((a, b) => Number(a.width) - Number(b.width));
  const pick = usable.find((size) => Number(size.width) >= PHOTO_TARGET_WIDTH) ?? usable[usable.length - 1];
  return pick ? pick.photo.id : null;
}

/** Width of the photo size shown inside a message's bubble (a small download). */
const PREVIEW_TARGET_WIDTH = 320;

/** Thumbnail formats iOS decodes as a picture (video and GIF thumbnails can be video). */
const PICTURE_THUMBNAILS = new Set(["thumbnailFormatJpeg", "thumbnailFormatPng", "thumbnailFormatWebp"]);
/** Labels drawn on a video's thumbnail in its bubble. */
const MEDIA_LABELS: Record<string, string> = { messageVideo: "Video", messageVideoNote: "Video message", messageAnimation: "GIF" };

/** The thumbnail of a video, video message or GIF, as a picture for its bubble; or null. */
function videoThumbnail(content: any): { fileId: number; width: number; height: number; label: string } | null {
  const label = MEDIA_LABELS[String(content?.["@type"] ?? "")];
  if (!label) return null;
  const media = content.video ?? content.video_note ?? content.animation;
  const thumbnail = media?.thumbnail;
  const id = thumbnail?.file?.id;
  if (typeof id !== "number" || !PICTURE_THUMBNAILS.has(thumbnail?.format?.["@type"])) return null;
  // A video message is round and square; its thumbnail says its size.
  const width = Number(thumbnail.width) || Number(media.width) || Number(media.length);
  const height = Number(thumbnail.height) || Number(media.height) || Number(media.length);
  return width > 0 && height > 0 ? { fileId: id, width, height, label } : null;
}

/** A small size of a photo message's picture (or a video's thumbnail), for its bubble; or null. */
export function photoPreview(content: any): { fileId: number; width: number; height: number; label?: string } | null {
  const video = videoThumbnail(content);
  if (video) return video;
  if (content?.["@type"] !== "messagePhoto") return null;
  const sizes: any[] = Array.isArray(content?.photo?.sizes) ? content.photo.sizes : [];
  const usable = sizes
    .filter((size) => typeof size?.photo?.id === "number" && Number(size.width) > 0 && Number(size.height) > 0)
    .sort((a, b) => Number(a.width) - Number(b.width));
  const pick = usable.find((size) => Number(size.width) >= PREVIEW_TARGET_WIDTH) ?? usable[usable.length - 1];
  return pick ? { fileId: pick.photo.id, width: Number(pick.width), height: Number(pick.height) } : null;
}

/** A photo or video message's caption ("" for none). */
export function photoCaption(content: any): string {
  return String(content?.caption?.text ?? "").trim();
}

/** The audio file of a voice message, or null. */
export function voiceFileId(content: any): number | null {
  if (content?.["@type"] !== "messageVoiceNote") return null;
  const id = content?.voice_note?.voice?.id;
  return typeof id === "number" ? id : null;
}

/** The message a message answers, when it is in the same chat. */
export function replyToMessageId(raw: any): number | null {
  const reply = raw?.reply_to;
  if (reply?.["@type"] !== "messageReplyToMessage") return null;
  if (reply.chat_id !== undefined && reply.chat_id !== raw?.chat_id) return null;
  return typeof reply.message_id === "number" && reply.message_id ? reply.message_id : null;
}

export function messageContentText(content: any): string {
  const type = String(content?.["@type"] ?? "");
  const caption = String(content?.caption?.text ?? "").trim();
  const withCaption = (label: string) => (caption ? `${label} ${caption}` : label);
  switch (type) {
    case "messageText":
      return String(content?.text?.text ?? "");
    case "messagePhoto":
      return withCaption("[Photo]");
    case "messageVoiceNote": {
      const seconds = Number(content?.voice_note?.duration ?? 0);
      return withCaption(`[Voice ${formatDuration(seconds)}]`);
    }
    case "messageVideo":
      return withCaption("[Video]");
    case "messageVideoNote":
      return "[Video message]";
    case "messageAnimation":
      return withCaption("[GIF]");
    case "messageAudio":
      return withCaption(`[Audio${content?.audio?.title ? ` ${content.audio.title}` : ""}]`);
    case "messageDocument":
      return withCaption(`[File${content?.document?.file_name ? ` ${content.document.file_name}` : ""}]`);
    case "messageSticker":
      return "[Sticker]";
    case "messageLocation":
    case "messageVenue":
      return "[Location]";
    case "messageContact":
      return "[Contact]";
    case "messagePoll":
      return `[Poll${content?.poll?.question?.text ? ` ${content.poll.question.text}` : ""}]`;
    case "messageCall":
      return "[Call]";
    default:
      // messageChatAddMembers -> [Chat add members]
      return `[${type.replace(/^message/, "").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().replace(/^./, (c) => c.toUpperCase()) || "Message"}]`;
  }
}

/** 75 -> "1:15". */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(Number.isFinite(seconds) ? seconds : 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

export function userDisplayName(user: any): string {
  const name = `${String(user?.first_name ?? "").trim()} ${String(user?.last_name ?? "").trim()}`.trim();
  return name || String(user?.usernames?.active_usernames?.[0] ?? "") || "Unknown";
}

/**
 * TDLib chat-list order (an int64 as a decimal string) compared without
 * losing precision: larger comes first in the list.
 */
export function compareChatOrder(a: string, b: string): number {
  const x = a.replace(/^0+(?=\d)/, "");
  const y = b.replace(/^0+(?=\d)/, "");
  if (x.length !== y.length) return y.length - x.length;
  return y < x ? -1 : y > x ? 1 : 0;
}

/** "+1 555 123" -> "+1555123": what TDLib expects for a phone number. */
export function normalizePhoneNumber(text: string): string {
  const trimmed = text.trim();
  const digits = trimmed.replace(/[^\d]/g, "");
  return trimmed.startsWith("+") ? `+${digits}` : digits;
}

/** Login codes arrive as "12345" but are often pasted with spaces or dashes. */
export function normalizeLoginCode(text: string): string {
  return text.replace(/[^\d]/g, "");
}
