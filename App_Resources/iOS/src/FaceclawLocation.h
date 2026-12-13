#import <Foundation/Foundation.h>

/** Short, foreground Core Location lookups for the glasses' true-north correction. */
@interface FaceclawLocation : NSObject
+ (instancetype)shared;
- (BOOL)hasPermission;
- (void)requestPermission:(void (^)(BOOL granted))completion;
- (void)requestPrecisePermission:(void (^)(BOOL granted))completion;
- (void)requestDeclination:(void (^)(double degrees, double latitude, double longitude, NSString *error))completion;
@end

/** Each lookup/stream owns a separate manager, so stopping one never stops another. Main thread only. */
@interface FaceclawLocationUpdates : NSObject
@property(nonatomic, copy) void (^eventHandler)(NSString *json);
- (void)startOnce;
- (void)startTracking:(NSInteger)intervalMs;
- (void)stop;
@end

/**
 * Keeps the app running while it's in the background: coarse location updates that never
 * pause, so iOS doesn't suspend the app between Bluetooth wakeups. Needs location permission,
 * and (with While Using permission) starting while the app is in front. Main thread only.
 */
@interface FaceclawKeepAwake : NSObject
+ (instancetype)shared;
/** True if updates are running (or already were). */
- (BOOL)start;
- (void)stop;
@end
