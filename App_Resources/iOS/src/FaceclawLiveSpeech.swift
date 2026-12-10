import AVFoundation
import Foundation
import Speech

/// Continuous captions with SFSpeechRecognizer in any language it knows, for
/// languages SpeechAnalyzer doesn't cover (Persian, Arabic...): on-device
/// when the phone has that language's model, otherwise Apple's servers (then
/// it needs the internet). A request is limited to about a minute, so each
/// one is ended after ROLLOVER seconds and a new one starts; text already
/// recognized is reported final first. Takes 16 kHz mono PCM16LE (see
/// app/native/live-speech-stt.ios.ts) and reports JSON on the main queue:
///
///   {"kind":"status","message":String}
///   {"kind":"transcript","text":String,"final":Bool}   text of the current request
///   {"kind":"error","message":String}
@MainActor
@objc(FaceclawLiveSpeech)
@objcMembers
public class FaceclawLiveSpeech: NSObject {
    private static let rollover: TimeInterval = 50
    private static let retryDelay: TimeInterval = 1
    private static let sampleRate = 16000.0

    public var eventHandler: ((String) -> Void)?
    private var recognizer: SFSpeechRecognizer?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var task: SFSpeechRecognitionTask?
    private var rolloverTimer: Timer?
    private var generation = 0
    private var lastText = ""
    private var running = false
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: FaceclawLiveSpeech.sampleRate, channels: 1, interleaved: false)!

    /// `locale` like "fa-IR". Returns an error to show, or "".
    public func start(locale: String) -> String {
        cancel()
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            return "Allow Speech Recognition for Faceclaw in iPhone Settings."
        }
        guard let recognizer = SFSpeechRecognizer(locale: Locale(identifier: locale)) else {
            return "iPhone speech recognition doesn't support \(locale)."
        }
        guard recognizer.isAvailable else {
            return "Speech recognition for \(locale) is unavailable right now (it may need the internet)."
        }
        self.recognizer = recognizer
        running = true
        emit(["kind": "status", "message": recognizer.supportsOnDeviceRecognition ? "Listening (\(locale), on-device)" : "Listening (\(locale), online)"])
        begin()
        return ""
    }

    /// 16 kHz mono PCM16LE.
    public func acceptPcm(_ pcm: Data) {
        guard running, let request else { return }
        let frames = AVAudioFrameCount(pcm.count / 2)
        guard frames > 0, let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
              let channel = buffer.floatChannelData?[0] else { return }
        buffer.frameLength = frames
        pcm.withUnsafeBytes { raw in
            let samples = raw.bindMemory(to: Int16.self)
            for index in 0..<Int(frames) { channel[index] = Float(samples[index]) / 32768 }
        }
        request.append(buffer)
    }

    /// End the audio: the last text is reported final, and nothing starts after it.
    public func finish() {
        running = false
        rolloverTimer?.invalidate()
        request?.endAudio()
    }

    public func cancel() {
        running = false
        generation += 1
        rolloverTimer?.invalidate()
        rolloverTimer = nil
        task?.cancel()
        task = nil
        request = nil
        recognizer = nil
        lastText = ""
    }

    private func begin() {
        guard running, let recognizer else { return }
        generation += 1
        let current = generation
        lastText = ""
        let request = SFSpeechAudioBufferRecognitionRequest()
        request.shouldReportPartialResults = true
        request.requiresOnDeviceRecognition = recognizer.supportsOnDeviceRecognition
        request.taskHint = .dictation
        if #available(iOS 16.0, *) { request.addsPunctuation = true }
        request.contextualStrings = faceclawSpeechHints()
        self.request = request
        task = recognizer.recognitionTask(with: request) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let isFinal = result?.isFinal ?? false
            let failed = error != nil
            Task { @MainActor [weak self] in
                guard let self, self.generation == current else { return }
                if let text, !text.isEmpty {
                    self.lastText = text
                    self.emit(["kind": "transcript", "text": text, "final": isFinal])
                }
                guard isFinal || failed else { return }
                // Silence or the minute's end: settle what was heard and listen on.
                if failed && !isFinal && !self.lastText.isEmpty {
                    self.emit(["kind": "transcript", "text": self.lastText, "final": true])
                }
                self.generation += 1
                self.task = nil
                guard self.running else { return }
                if failed { try? await Task.sleep(nanoseconds: UInt64(FaceclawLiveSpeech.retryDelay * 1_000_000_000)) }
                self.begin()
            }
        }
        rolloverTimer?.invalidate()
        rolloverTimer = Timer.scheduledTimer(withTimeInterval: FaceclawLiveSpeech.rollover, repeats: false) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.generation == current else { return }
                self.request?.endAudio()
            }
        }
    }

    private func emit(_ event: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(event),
              let data = try? JSONSerialization.data(withJSONObject: event),
              let json = String(data: data, encoding: .utf8) else { return }
        eventHandler?(json)
    }
}

/**
 * Names to expect (Telegram chat names), saved by app/native/speech-hints.ts as JSON under
 * "speech.hints" (at most 100). Keep in sync with that file.
 */
func faceclawSpeechHints() -> [String] {
    guard let json = UserDefaults.standard.string(forKey: "speech.hints"),
          let data = json.data(using: .utf8),
          let parsed = try? JSONSerialization.jsonObject(with: data),
          let names = parsed as? [String] else { return [] }
    return Array(names.prefix(100))
}
