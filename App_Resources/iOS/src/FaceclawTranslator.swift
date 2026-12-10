import Foundation
#if canImport(Translation)
import Translation
#endif

/// On-device translation with Apple's Translation framework (iOS 26+: a
/// TranslationSession made directly, outside SwiftUI). The languages must be
/// downloaded on the phone (Settings > Apps > Translate > Languages); until
/// then, or for a pair Apple doesn't translate, the completion says so.
/// Called from JavaScript on the main thread; completions run there too.
@MainActor
@objc(FaceclawTranslator)
@objcMembers
public class FaceclawTranslator: NSObject {
    // A TranslationSession, typed loosely so the class loads before iOS 26.
    private var session: AnyObject?
    private var pair = ""

    public static func isSupported() -> Bool {
        if #available(iOS 26.0, *) { return true }
        return false
    }

    /// Translate `text` from one language to another (identifiers like "fa", "en", "fr").
    /// The completion gets the translation, or nil and why not.
    public func translate(_ text: String, from source: String, to target: String, completion: @escaping (String?, String?) -> Void) {
        #if canImport(Translation)
        guard #available(iOS 26.0, *) else {
            completion(nil, "Live translation needs iOS 26 or later.")
            return
        }
        Task { @MainActor in
            let from = Locale.Language(identifier: source)
            let to = Locale.Language(identifier: target)
            let status = await LanguageAvailability().status(from: from, to: to)
            switch status {
            case .unsupported:
                completion(nil, "Apple Translation can't translate \(source) to \(target).")
                return
            case .supported:
                completion(nil, "Download \(source) and \(target) on the iPhone: Settings > Apps > Translate > Languages.")
                return
            case .installed:
                break
            @unknown default:
                break
            }
            do {
                let key = "\(source)>\(target)"
                if pair != key || session == nil {
                    session = TranslationSession(installedSource: from, target: to)
                    pair = key
                }
                guard let session = session as? TranslationSession else {
                    completion(nil, "Translation is unavailable.")
                    return
                }
                let response = try await session.translate(text)
                completion(response.targetText, nil)
            } catch {
                session = nil
                completion(nil, "Translation: \(error.localizedDescription)")
            }
        }
        #else
        completion(nil, "Translation isn't in this build.")
        #endif
    }
}
