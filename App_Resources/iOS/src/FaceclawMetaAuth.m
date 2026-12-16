// Ported from the Android app's FaceclawMetaAuth.kt (itself from callbacked/kinesis and
// tetramo-labs/glassly, both MIT). Keep the endpoints and fields in step with it.
#import "FaceclawMetaAuth.h"
#import <CommonCrypto/CommonDigest.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>
#import <WebKit/WebKit.h>

// Meta's own client identifiers, the same in every copy of Meta's apps. They name the app that
// asks, not a person: no account or session is in them.
static NSString *const kFrlClient = @"FRL|388177446008673|083800dd7efbbd42eab18c9886d79c18";
static NSString *const kArClient = @"AR|306760944872162|a919421a55a8ea18080ab2f10f57f1be";
static NSString *const kHwClient = @"HW|1312539125771114|98588f106d5d542adbf590619ca071fe";
static NSString *const kTokensQueryUrl = @"https://meta.graph.meta.com/webview_tokens_query";
static NSString *const kBlobsDecryptUrl = @"https://meta.graph.meta.com/webview_blobs_decrypt";
static NSString *const kLoginUrl = @"https://ar-genai.graph.meta.com/login";
static NSString *const kAuthEntryBase =
    @"https://auth.meta.com/?native_app_id=388177446008673&source_app_id=388177446008673&native_sso_etoken=";
/**
 * The sign-in page presents as desktop Safari: as an iPhone in-app browser, Meta's "Continue as …"
 * step ends on "This content is no longer available" (it hands off to Meta's apps), while the
 * desktop clients this follows (kinesis on the Mac, air-gestures on Linux) get the flow that ends
 * on the fb-viewapp:// callback.
 */
static NSString *const kDesktopUserAgent =
    @"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
static NSString *const kPairHost = @"https://graph.facebook-hardware.com";
static NSString *const kUniverse = @"ar";
static NSString *const kPairProtocolVersion = @"3";
static NSString *const kKeychainService = @"com.faceclaw.neuralband";
static NSString *const kKeychainAccount = @"meta-session";
static const NSTimeInterval kRequestTimeout = 30;
/** The callback's token: this many hex digits of the request token's SHA-256. */
static const NSUInteger kCallbackTokenLength = 16;
static const NSInteger kHttpOk = 200;
static const NSInteger kHttpUnauthorized = 401;
static const NSInteger kHttpForbidden = 403;
/** The graph's expired-token error code. */
static const NSInteger kGraphExpiredToken = 190;

typedef void (^JsonCompletion)(NSDictionary *json, NSInteger status, NSString *error);

#pragma mark - Small helpers

static NSString *FormEncode(NSString *value) {
    NSMutableCharacterSet *allowed = [NSMutableCharacterSet alphanumericCharacterSet];
    [allowed addCharactersInString:@"-._~"];
    return [value stringByAddingPercentEncodingWithAllowedCharacters:allowed] ?: @"";
}

static NSString *RandomId(void) {
    return [NSUUID UUID].UUIDString.uppercaseString;
}

static NSString *MakeLsd(void) {
    NSMutableString *lsd = [NSMutableString stringWithString:@"S0."];
    for (int i = 0; i < 6; i++) [lsd appendFormat:@"%u", arc4random_uniform(10)];
    return lsd;
}

static NSString *Jazoest(NSString *lsd) {
    NSUInteger sum = 0;
    for (NSUInteger i = 0; i < lsd.length; i++) sum += [lsd characterAtIndex:i];
    return [NSString stringWithFormat:@"2%lu", (unsigned long)sum];
}

static NSString *Sha256Hex(NSString *text) {
    NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char digest[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(data.bytes, (CC_LONG)data.length, digest);
    NSMutableString *hex = [NSMutableString string];
    for (int i = 0; i < CC_SHA256_DIGEST_LENGTH; i++) [hex appendFormat:@"%02x", digest[i]];
    return hex;
}

/** Base64 as the Rust side reads it (standard, unwrapped), or nil when it isn't base64. */
static NSString *NormalizeBase64(NSString *text) {
    NSData *bytes = text ? [[NSData alloc] initWithBase64EncodedString:text options:NSDataBase64DecodingIgnoreUnknownCharacters] : nil;
    return bytes.length ? [bytes base64EncodedStringWithOptions:0] : nil;
}

static BOOL IsLoginCallback(NSString *url) {
    return [url.lowercaseString hasPrefix:@"fb-viewapp:"] || [url containsString:@"frl_login"];
}

/** Scheme, host and path only: queries can carry tokens, so they're never logged. */
static NSString *Describe(NSURL *url) {
    return [NSString stringWithFormat:@"%@://%@%@", url.scheme ?: @"", url.host ?: @"", url.path ?: @""];
}

static NSString *StringValue(id value) {
    if ([value isKindOfClass:[NSString class]]) return [(NSString *)value length] ? value : nil;
    if ([value isKindOfClass:[NSNumber class]]) return [(NSNumber *)value stringValue];
    return nil;
}

static UIViewController *TopController(void) {
    UIViewController *presenter = nil;
    for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
        if (![scene isKindOfClass:UIWindowScene.class] || scene.activationState != UISceneActivationStateForegroundActive) continue;
        for (UIWindow *window in ((UIWindowScene *)scene).windows) {
            if (window.isKeyWindow) presenter = window.rootViewController;
        }
    }
    if (!presenter) {
        for (UIScene *scene in UIApplication.sharedApplication.connectedScenes) {
            if (![scene isKindOfClass:UIWindowScene.class]) continue;
            UIWindow *window = ((UIWindowScene *)scene).windows.firstObject;
            if (window.rootViewController) { presenter = window.rootViewController; break; }
        }
    }
    while (presenter.presentedViewController) presenter = presenter.presentedViewController;
    return presenter;
}

#pragma mark - The sign-in page

@interface FaceclawMetaSignInController : UIViewController <WKNavigationDelegate, WKUIDelegate>
@property (nonatomic, copy) void (^finished)(NSString *error);
@end

@interface FaceclawMetaAuth ()
@property (nonatomic, strong) NSURLSession *http;
@property (nonatomic, strong) FaceclawMetaSignInController *signInPage;
- (void)postForm:(NSString *)url fields:(NSArray<NSArray<NSString *> *> *)fields multipart:(BOOL)multipart
    authorization:(NSString *)authorization completion:(JsonCompletion)completion;
- (BOOL)saveSessionToken:(NSString *)token userId:(NSString *)userId;
@end

@implementation FaceclawMetaSignInController {
    WKWebView *_web;
    UILabel *_status;
    NSString *_ssoToken;
    BOOL _exchanging;
    BOOL _done;
}

- (void)viewDidLoad {
    [super viewDidLoad];
    self.view.backgroundColor = [UIColor systemBackgroundColor];
    self.title = @"Sign in with Meta";
    self.navigationItem.leftBarButtonItem = [[UIBarButtonItem alloc] initWithBarButtonSystemItem:UIBarButtonSystemItemCancel
                                                                                          target:self action:@selector(cancelTapped)];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    // A throwaway store per sign-in: Meta's cookies don't persist or mix with other web views.
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    _web = [[WKWebView alloc] initWithFrame:self.view.bounds configuration:config];
    _web.autoresizingMask = UIViewAutoresizingFlexibleWidth | UIViewAutoresizingFlexibleHeight;
    _web.customUserAgent = kDesktopUserAgent;
    _web.allowsBackForwardNavigationGestures = YES;
    _web.navigationDelegate = self;
    // Meta's "Continue as …" opens a new window: it loads here instead (as kinesis does).
    _web.UIDelegate = self;
    _web.hidden = YES;
    [self.view addSubview:_web];
    _status = [UILabel new];
    _status.numberOfLines = 0;
    _status.textAlignment = NSTextAlignmentCenter;
    _status.textColor = [UIColor secondaryLabelColor];
    _status.translatesAutoresizingMaskIntoConstraints = NO;
    [self.view addSubview:_status];
    [NSLayoutConstraint activateConstraints:@[
        [_status.leadingAnchor constraintEqualToAnchor:self.view.layoutMarginsGuide.leadingAnchor],
        [_status.trailingAnchor constraintEqualToAnchor:self.view.layoutMarginsGuide.trailingAnchor],
        [_status.centerYAnchor constraintEqualToAnchor:self.view.centerYAnchor],
    ]];
    [self begin];
}

- (void)setStatus:(NSString *)text {
    _status.text = text;
    _status.hidden = text.length == 0;
}

- (void)cancelTapped {
    [self finish:@"cancelled"];
}

- (void)finish:(NSString *)error {
    if (_done) return;
    _done = YES;
    [_web stopLoading];
    _web.navigationDelegate = nil;
    _web.UIDelegate = nil;
    void (^finished)(NSString *) = self.finished;
    self.finished = nil;
    [self.navigationController dismissViewControllerAnimated:YES completion:nil];
    if (finished) finished(error);
}

/** Step 1: the anonymous tokens query, then Meta's page. */
- (void)begin {
    [self setStatus:@"Opening Meta's sign-in page…"];
    NSString *lsd = MakeLsd();
    __weak typeof(self) weakSelf = self;
    [[FaceclawMetaAuth shared] postForm:kTokensQueryUrl
                                 fields:@[@[@"access_token", kFrlClient], @[@"lsd", lsd], @[@"jazoest", Jazoest(lsd)]]
                              multipart:YES authorization:nil
                             completion:^(NSDictionary *json, NSInteger status, NSString *error) {
        FaceclawMetaSignInController *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_done) return;
        NSString *token = StringValue(json[@"native_sso_token"]);
        NSString *etoken = StringValue(json[@"native_sso_etoken"]);
        if (error || !token || !etoken) {
            [[FaceclawMetaAuth shared] log:[NSString stringWithFormat:@"tokens query failed: %@", error ?: @"no tokens"]];
            [strongSelf setStatus:error ?: @"Meta didn't return sign-in tokens. Try again."];
            return;
        }
        strongSelf->_ssoToken = token;
        NSURL *url = [NSURL URLWithString:[kAuthEntryBase stringByAppendingString:FormEncode(etoken)]];
        [strongSelf setStatus:@""];
        strongSelf->_web.hidden = NO;
        [strongSelf->_web loadRequest:[NSURLRequest requestWithURL:url]];
    }];
}

/** The callback's token and blob, percent-decoded as JavaScript's decodeURIComponent does ('+' stays '+'). */
- (void)handleCallback:(NSString *)url {
    if (_exchanging || _done || !_ssoToken) return;
    NSRange mark = [url rangeOfString:@"?"];
    NSString *query = mark.location == NSNotFound ? @"" : [url substringFromIndex:mark.location + 1];
    NSRange hash = [query rangeOfString:@"#"];
    if (hash.location != NSNotFound) query = [query substringToIndex:hash.location];
    NSString *token = nil;
    NSString *blob = nil;
    for (NSString *pair in [query componentsSeparatedByString:@"&"]) {
        NSRange equals = [pair rangeOfString:@"="];
        if (equals.location == NSNotFound) continue;
        NSString *key = [pair substringToIndex:equals.location];
        NSString *value = [[pair substringFromIndex:equals.location + 1] stringByRemovingPercentEncoding];
        if (!value) continue;
        if ([key isEqualToString:@"token"]) token = value;
        if ([key isEqualToString:@"blob"]) blob = value;
    }
    NSString *expected = [Sha256Hex(_ssoToken) substringToIndex:kCallbackTokenLength];
    BOOL matches = token.length == kCallbackTokenLength && [token isEqualToString:expected];
    [[FaceclawMetaAuth shared] log:[NSString stringWithFormat:@"login callback: blob %@, token %@", blob ? @"present" : @"missing", matches ? @"matches" : @"doesn't match"]];
    if (!blob || !matches) {
        [self setStatus:@"Meta didn't confirm this sign-in. Try again."];
        return;
    }
    [self exchangeBlob:blob];
}

/** Steps 3 and 4: decrypt the blob into the FRL token, then exchange that for the account session. */
- (void)exchangeBlob:(NSString *)blob {
    _exchanging = YES;
    _web.hidden = YES;
    [self setStatus:@"Finishing the sign-in…"];
    NSString *lsd = MakeLsd();
    FaceclawMetaAuth *auth = [FaceclawMetaAuth shared];
    __weak typeof(self) weakSelf = self;
    void (^failed)(NSString *) = ^(NSString *message) {
        [[FaceclawMetaAuth shared] log:[@"exchange failed: " stringByAppendingString:message]];
        FaceclawMetaSignInController *strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_done) return;
        strongSelf->_exchanging = NO;
        strongSelf->_web.hidden = NO;
        [strongSelf setStatus:message];
    };
    [auth postForm:kBlobsDecryptUrl
            fields:@[@[@"blob", blob], @[@"request_token", _ssoToken], @[@"access_token", kFrlClient], @[@"lsd", lsd], @[@"jazoest", Jazoest(lsd)]]
         multipart:YES authorization:nil
        completion:^(NSDictionary *json, NSInteger status, NSString *error) {
        NSString *frl = StringValue(json[@"access_token"]);
        if (error || !frl) { failed(error ?: @"Meta didn't confirm the sign-in. Try again."); return; }
        [auth postForm:kLoginUrl
                fields:@[@[@"frl_access_token", frl], @[@"logging_session_id", RandomId()], @[@"format", @"json"],
                         @[@"device_id", RandomId()], @[@"generate_session_cookies", @"1"],
                         @[@"generate_analytics_claim", @"1"], @[@"method", @"POST"]]
             multipart:NO authorization:[@"OAuth " stringByAppendingString:kArClient]
            completion:^(NSDictionary *login, NSInteger loginStatus, NSString *loginError) {
            NSString *access = StringValue(login[@"access_token"]);
            NSString *userId = StringValue(login[@"user_id"]);
            if (loginError || !access || !userId) { failed(loginError ?: @"Meta didn't return an account session. Try again."); return; }
            if (![auth saveSessionToken:access userId:userId]) { failed(@"Couldn't store the Meta session on this phone."); return; }
            [auth log:@"signed in"];
            FaceclawMetaSignInController *strongSelf = weakSelf;
            [strongSelf finish:nil];
        }];
    }];
}

#pragma mark WKNavigationDelegate

- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decisionHandler {
    NSURL *url = action.request.URL;
    NSString *text = url.absoluteString ?: @"";
    if (IsLoginCallback(text)) {
        decisionHandler(WKNavigationActionPolicyCancel);
        [self handleCallback:text];
        return;
    }
    BOOL allowed = [url.scheme isEqualToString:@"https"] || [text isEqualToString:@"about:blank"];
    if (action.targetFrame.isMainFrame) [[FaceclawMetaAuth shared] log:[@"navigate " stringByAppendingString:Describe(url)]];
    decisionHandler(allowed ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}

- (void)webView:(WKWebView *)webView didCommitNavigation:(WKNavigation *)navigation {
    if (webView.URL.host) self.title = webView.URL.host;
}

- (void)webView:(WKWebView *)webView didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    // An unhandled custom-scheme redirect fails here: it is still the callback.
    NSString *failing = error.userInfo[NSURLErrorFailingURLStringErrorKey];
    if ([failing isKindOfClass:[NSString class]] && IsLoginCallback(failing)) {
        [self handleCallback:failing];
        return;
    }
    if (error.code == NSURLErrorCancelled) return;
    [[FaceclawMetaAuth shared] log:[NSString stringWithFormat:@"load failed (%ld)", (long)error.code]];
    if (!_exchanging) [self setStatus:[NSString stringWithFormat:@"Meta's page failed to load (%@). Cancel and try again.", error.localizedDescription]];
}

#pragma mark WKUIDelegate

/** A new window (target=_blank, window.open): load it in this one. */
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
   forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)windowFeatures {
    [[FaceclawMetaAuth shared] log:[@"new window " stringByAppendingString:Describe(action.request.URL)]];
    if (!action.targetFrame) [webView loadRequest:action.request];
    return nil;
}

- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))completionHandler {
    UIAlertController *alert = [UIAlertController alertControllerWithTitle:nil message:message preferredStyle:UIAlertControllerStyleAlert];
    [alert addAction:[UIAlertAction actionWithTitle:@"OK" style:UIAlertActionStyleDefault handler:^(UIAlertAction *a) { completionHandler(); }]];
    [self presentViewController:alert animated:YES completion:nil];
}

- (void)webView:(WKWebView *)webView didReceiveServerRedirectForProvisionalNavigation:(WKNavigation *)navigation {
    NSString *url = webView.URL.absoluteString;
    if (url && IsLoginCallback(url)) {
        [webView stopLoading];
        [self handleCallback:url];
    }
}
@end

#pragma mark - FaceclawMetaAuth

@implementation FaceclawMetaAuth

+ (instancetype)shared {
    static FaceclawMetaAuth *instance;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        instance = [FaceclawMetaAuth new];
        NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
        config.timeoutIntervalForRequest = kRequestTimeout;
        instance.http = [NSURLSession sessionWithConfiguration:config];
    });
    return instance;
}

- (void)log:(NSString *)line {
    NSLog(@"[FaceclawMetaAuth] %@", line);
    if (self.logHandler) self.logHandler([@"meta sign-in: " stringByAppendingString:line]);
}

#pragma mark The session in the Keychain

- (NSDictionary *)keychainQuery {
    return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
             (__bridge id)kSecAttrService: kKeychainService,
             (__bridge id)kSecAttrAccount: kKeychainAccount};
}

- (NSDictionary *)loadSession {
    NSMutableDictionary *query = [[self keychainQuery] mutableCopy];
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef item = NULL;
    if (SecItemCopyMatching((__bridge CFDictionaryRef)query, &item) != errSecSuccess || !item) return nil;
    NSData *data = (__bridge_transfer NSData *)item;
    id session = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![session isKindOfClass:[NSDictionary class]]) return nil;
    return StringValue(session[@"access_token"]) && StringValue(session[@"user_id"]) ? session : nil;
}

- (BOOL)saveSessionToken:(NSString *)token userId:(NSString *)userId {
    NSData *data = [NSJSONSerialization dataWithJSONObject:@{@"access_token": token, @"user_id": userId} options:0 error:nil];
    if (!data) return NO;
    SecItemDelete((__bridge CFDictionaryRef)[self keychainQuery]);
    NSMutableDictionary *add = [[self keychainQuery] mutableCopy];
    add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    add[(__bridge id)kSecValueData] = data;
    return SecItemAdd((__bridge CFDictionaryRef)add, NULL) == errSecSuccess;
}

- (BOOL)signedIn { return [self loadSession] != nil; }

- (void)signOut { SecItemDelete((__bridge CFDictionaryRef)[self keychainQuery]); }

#pragma mark Sign-in

- (BOOL)signIn:(void (^)(NSString *_Nullable))completion {
    UIViewController *presenter = TopController();
    if (!presenter || !presenter.view.window || presenter.isBeingDismissed || presenter.isBeingPresented) return NO;
    FaceclawMetaSignInController *page = [FaceclawMetaSignInController new];
    __weak typeof(self) weakSelf = self;
    page.finished = ^(NSString *error) {
        weakSelf.signInPage = nil;
        if (completion) completion(error);
    };
    self.signInPage = page;
    UINavigationController *navigation = [[UINavigationController alloc] initWithRootViewController:page];
    navigation.modalPresentationStyle = UIModalPresentationFullScreen;
    [presenter presentViewController:navigation animated:YES completion:nil];
    return YES;
}

#pragma mark HTTP

- (void)postForm:(NSString *)url fields:(NSArray<NSArray<NSString *> *> *)fields multipart:(BOOL)multipart
    authorization:(NSString *)authorization completion:(JsonCompletion)completion {
    NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:[NSURL URLWithString:url]];
    request.HTTPMethod = @"POST";
    [request setValue:@"application/json" forHTTPHeaderField:@"Accept"];
    if (authorization) [request setValue:authorization forHTTPHeaderField:@"Authorization"];
    NSMutableData *body = [NSMutableData data];
    if (multipart) {
        NSString *boundary = [@"faceclaw-" stringByAppendingString:[NSUUID UUID].UUIDString];
        [request setValue:[@"multipart/form-data; boundary=" stringByAppendingString:boundary] forHTTPHeaderField:@"Content-Type"];
        [request setValue:@"https://auth.meta.com" forHTTPHeaderField:@"Origin"];
        for (NSArray<NSString *> *field in fields) {
            NSString *part = [NSString stringWithFormat:@"--%@\r\nContent-Disposition: form-data; name=\"%@\"\r\n\r\n%@\r\n",
                              boundary, field[0], field[1]];
            [body appendData:[part dataUsingEncoding:NSUTF8StringEncoding]];
        }
        [body appendData:[[NSString stringWithFormat:@"--%@--\r\n", boundary] dataUsingEncoding:NSUTF8StringEncoding]];
    } else {
        [request setValue:@"application/x-www-form-urlencoded" forHTTPHeaderField:@"Content-Type"];
        NSMutableArray<NSString *> *pairs = [NSMutableArray array];
        for (NSArray<NSString *> *field in fields) {
            [pairs addObject:[NSString stringWithFormat:@"%@=%@", FormEncode(field[0]), FormEncode(field[1])]];
        }
        [body appendData:[[pairs componentsJoinedByString:@"&"] dataUsingEncoding:NSUTF8StringEncoding]];
    }
    request.HTTPBody = body;
    NSURLSessionDataTask *task = [self.http dataTaskWithRequest:request
                                              completionHandler:^(NSData *data, NSURLResponse *response, NSError *error) {
        NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]] ? ((NSHTTPURLResponse *)response).statusCode : 0;
        id json = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
        NSDictionary *object = [json isKindOfClass:[NSDictionary class]] ? json : nil;
        NSString *message = nil;
        if (error) {
            message = [NSString stringWithFormat:@"Couldn't reach Meta (%@). Check the connection and try again.", error.localizedDescription];
        } else if (status != kHttpOk || !object) {
            message = [NSString stringWithFormat:@"Meta's service failed (HTTP %ld). Try again.", (long)status];
        } else if ([object[@"error"] isKindOfClass:[NSDictionary class]]) {
            NSDictionary *graphError = object[@"error"];
            message = [NSString stringWithFormat:@"Meta's service refused (code %@, subcode %@). Try again.",
                       StringValue(graphError[@"code"]) ?: @"-1", StringValue(graphError[@"error_subcode"]) ?: @"-1"];
        }
        dispatch_async(dispatch_get_main_queue(), ^{ completion(object, status, message); });
    }];
    [task resume];
}

#pragma mark The ownership requests

- (void)answerClaim:(NSDictionary *)request completion:(void (^)(NSString *_Nullable, NSString *_Nullable))completion {
    NSDictionary *session = [self loadSession];
    if (!session) { completion(nil, @"Sign in with Meta first."); return; }
    NSString *kind = StringValue(request[@"kind"]);
    NSMutableArray<NSArray<NSString *> *> *fields = [@[
        @[@"access_token", kHwClient],
        @[@"user_access_token", StringValue(session[@"access_token"])],
        @[@"user_token_universe", kUniverse],
        @[@"pair_protocol_version", kPairProtocolVersion],
    ] mutableCopy];
    NSString *endpoint;
    if ([kind isEqualToString:@"pair_request"]) {
        NSString *additional = [NSString stringWithFormat:@"{\"device_nonce\":\"%@\",\"app_pubkey\":\"%@\",\"secondary_cert\":\"%@\"}",
                                StringValue(request[@"nonce"]) ?: @"", StringValue(request[@"app_public_key"]) ?: @"",
                                StringValue(request[@"secondary_cert"]) ?: @""];
        [fields addObjectsFromArray:@[
            @[@"device_cert", StringValue(request[@"device_cert"]) ?: @""],
            @[@"serial_number", StringValue(request[@"serial"]) ?: @""],
            @[@"additional_data", additional],
        ]];
        endpoint = @"pair_request";
    } else if ([kind isEqualToString:@"pair"]) {
        [fields addObjectsFromArray:@[
            @[@"device_pending_ownership_receipt", StringValue(request[@"receipt"]) ?: @""],
            @[@"device_pending_ownership_receipt_signature", StringValue(request[@"signature"]) ?: @""],
        ]];
        endpoint = @"pair";
    } else {
        completion(nil, @"Unknown claim step.");
        return;
    }
    __weak typeof(self) weakSelf = self;
    [self postForm:[NSString stringWithFormat:@"%@/%@", kPairHost, endpoint] fields:fields multipart:NO authorization:nil
        completion:^(NSDictionary *json, NSInteger status, NSString *error) {
        NSDictionary *graphError = [json[@"error"] isKindOfClass:[NSDictionary class]] ? json[@"error"] : nil;
        if (status == kHttpUnauthorized || status == kHttpForbidden || [graphError[@"code"] integerValue] == kGraphExpiredToken) {
            [weakSelf signOut];
            completion(nil, @"Your Meta session expired. Sign in again to claim the band.");
            return;
        }
        if (error) { completion(nil, [NSString stringWithFormat:@"The band claim service: %@", error]); return; }
        BOOL pairRequest = [endpoint isEqualToString:@"pair_request"];
        NSString *receipt = StringValue(json[pairRequest ? @"pending_ownership_receipt" : @"final_ownership_receipt"]);
        NSString *signature = NormalizeBase64(StringValue(json[@"receipt_signature"]));
        if (!receipt || !signature) { completion(nil, @"The band claim service didn't return a receipt. Try again."); return; }
        NSMutableDictionary *reply = [@{@"kind": endpoint, @"receipt": receipt, @"signature": signature} mutableCopy];
        if (!pairRequest) {
            // The live server may omit the band's key here, or carry it inside the receipt.
            NSString *deviceKey = [weakSelf deviceKeyIn:json];
            if (!deviceKey) {
                id inner = [NSJSONSerialization JSONObjectWithData:[receipt dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
                if ([inner isKindOfClass:[NSDictionary class]]) deviceKey = [weakSelf deviceKeyIn:inner];
            }
            if (deviceKey) reply[@"device_key"] = deviceKey;
        }
        NSData *data = [NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
        completion(data ? [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] : nil, data ? nil : @"Couldn't read the claim service's answer.");
    }];
}

- (NSString *)deviceKeyIn:(NSDictionary *)json {
    id additional = json[@"additional_data"];
    if ([additional isKindOfClass:[NSString class]]) {
        additional = [NSJSONSerialization JSONObjectWithData:[additional dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    }
    if (![additional isKindOfClass:[NSDictionary class]]) return nil;
    return NormalizeBase64(StringValue(additional[@"device_ec_public_key"]));
}

@end
