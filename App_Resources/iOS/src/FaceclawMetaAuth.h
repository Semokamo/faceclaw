#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * The Meta account sign-in and the two ownership requests a Neural Band claim needs: the iPhone
 * twin of the Android app's FaceclawMetaAuth.kt and FaceclawMetaSignInActivity.kt (keep them in
 * step). The person signs in on Meta's own page in a throwaway web view; this catches its final
 * fb-viewapp:// redirect, finishes the token exchange and keeps the session in the Keychain (this
 * device only). No token reaches JavaScript or the log. Call from the main thread; completions
 * come back on it.
 */
@interface FaceclawMetaAuth : NSObject
+ (instancetype)shared;
/** Where the sign-in went (scheme, host and path only: never a query or token), for the band log. */
@property (nonatomic, copy, nullable) void (^logHandler)(NSString *line);
- (void)log:(NSString *)line;
- (BOOL)signedIn;
- (void)signOut;
/** Present Meta's sign-in page. completion(nil) once a session is stored; else a message ("cancelled" when closed). */
- (BOOL)signIn:(void (^)(NSString *_Nullable error))completion;
/**
 * Answer a band-ffi {"t":"claim-http"} event from Meta's ownership service: completion(reply, nil)
 * with the JSON for band_link_claim_reply, or (nil, message). An expired session is dropped.
 */
- (void)answerClaim:(NSDictionary *)request completion:(void (^)(NSString *_Nullable reply, NSString *_Nullable error))completion;
@end

NS_ASSUME_NONNULL_END
