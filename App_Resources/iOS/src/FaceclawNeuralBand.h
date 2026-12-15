#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/** The Meta Neural Band over CoreBluetooth + L2CAP, with the protocol in Rust
 * (native/band, band_ffi.h). Called from JavaScript (app/native/neural-band.ios.ts),
 * so on the main thread; events arrive there too, as JSON on eventHandler:
 *
 *   {"t":"state","phase":"nokey|off|idle|searching|connecting|pairing|opening|starting|claiming|live|failed","message":String?}
 *   {"t":"battery","level":Int?,"charging":Bool?}
 *   {"t":"gesture","name":"swipe up"|"index tap"|"middle double tap"|…}
 *   {"t":"written","index":Int,"symbol":String,"letters":[26 floats]}
 *   {"t":"writing","on":Bool}
 *   {"t":"dial","d":Double}   (pinch-and-twist, while setTwist: is on)
 *   {"t":"discovered","name":String,"address":String,"rssi":Int}   (while scanning)
 *   {"t":"scanning","on":Bool}
 *   {"t":"meta"}   (signed in or out of Meta: read metaSignedIn again)
 *
 * The owner key comes from claiming the band here (Meta sign-in, then claim: with the band in
 * pairing mode) or from `air-gestures export`; it is kept in the Keychain (this device only).
 */
@interface FaceclawNeuralBand : NSObject
+ (instancetype)shared;
@property (nonatomic, copy, nullable) void (^eventHandler)(NSString *json);
/** Import an air-gestures band file (JSON). Returns an error message, or nil on success. */
- (nullable NSString *)importBandFile:(NSString *)json;
- (BOOL)hasBand;
- (nullable NSString *)bandName;
- (void)forgetBand;
- (BOOL)metaSignedIn;
/** Open Meta's sign-in page (FaceclawMetaAuth). NO when nothing could present it. */
- (BOOL)startMetaSignIn;
- (void)signOutMeta;
/** List nearby bands ({"t":"discovered"}) until stopScan or a claim. */
- (void)startScan;
- (void)stopScan;
/** Claim the band (a discovered address, in pairing mode) for a fresh owner key, then connect. */
- (void)claim:(NSString *)address;
- (void)connect;
- (void)disconnect;
- (void)setWriting:(BOOL)on;
/** Pointer mode (Canvas): hand rotation and pen up/down events while on. */
- (void)setPointer:(BOOL)on;
/** Pinch-and-twist: a held index pinch turned at the wrist sends {"t":"dial","d":degrees}. */
- (void)setTwist:(BOOL)on;
/** With the twist on: whether an index hold waits for its release (only where a twist does something). */
- (void)setHoldWaits:(BOOL)on;
/** The band's own standby (no gestures, less battery) or back to active. */
- (void)setStandby:(BOOL)on;
/** Re-send the current state, battery and writing events. */
- (void)publish;
@end

NS_ASSUME_NONNULL_END
