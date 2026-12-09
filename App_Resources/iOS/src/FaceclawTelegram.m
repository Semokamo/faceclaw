#import "FaceclawTelegram.h"

// td/telegram/td_json_client.h (TDLib 1.8.x), declared here so the app needs only the library.
extern int td_create_client_id(void);
extern void td_send(int client_id, const char *request);
extern const char *td_receive(double timeout);
extern const char *td_execute(const char *request);

@implementation FaceclawTelegram

+ (int)createClient {
  return td_create_client_id();
}

+ (void)sendTo:(int)clientId request:(NSString *)request {
  td_send(clientId, request.UTF8String);
}

+ (nullable NSString *)receiveWithTimeout:(double)timeout {
  // The returned string stays valid only until the next td_receive call: copy it now.
  const char *result = td_receive(timeout);
  return result ? [NSString stringWithUTF8String:result] : nil;
}

+ (nullable NSString *)execute:(NSString *)request {
  const char *result = td_execute(request.UTF8String);
  return result ? [NSString stringWithUTF8String:result] : nil;
}

@end
