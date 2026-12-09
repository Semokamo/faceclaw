#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * TDLib's JSON client (github.com/tdlib/td, td_json_client.h) for the
 * Telegram app (app/apps/telegram). TDLib is linked statically as libtdall.a,
 * built by scripts/build_tdlib_ios.sh. Requests and responses are TDLib JSON.
 */
@interface FaceclawTelegram : NSObject
/** A new TDLib client id; it starts working with its first request. */
+ (int)createClient;
+ (void)sendTo:(int)clientId request:(NSString *)request;
/** The next update or response for any client, or nil after `timeout` seconds. */
+ (nullable NSString *)receiveWithTimeout:(double)timeout;
/** A synchronous request (only those TDLib documents as such). */
+ (nullable NSString *)execute:(NSString *)request;
@end

NS_ASSUME_NONNULL_END
