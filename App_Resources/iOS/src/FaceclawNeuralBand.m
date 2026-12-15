#import "FaceclawNeuralBand.h"
#import "FaceclawMetaAuth.h"
#import <CoreBluetooth/CoreBluetooth.h>
#import <Security/Security.h>
#import "band_ffi.h"

// The band: name starts "Meta Band"; GATT service FEB8 holds a characteristic whose value
// is the input channel's L2CAP PSM (little-endian u16). Reading it needs an encrypted link,
// so the first read makes iOS show its pairing prompt. Same as air-gesturesd's bluez.rs.
static NSString *const kBandService = @"FEB8";
static NSString *const kPsmCharacteristic = @"2d41da7c-82b6-42aa-b34e-e2e01df8cc1a";
static NSString *const kNamePrefix = @"Meta Band";
static NSString *const kKeychainService = @"com.faceclaw.neuralband";
static NSString *const kKeychainAccount = @"band";
static NSString *const kBandFileFormat = @"air-gestures-band";
static NSString *const kKnownPeripheral = @"faceclaw.neuralband.peripheral";
static NSString *const kRestoreIdentifier = @"faceclaw.neuralband.central";
// The link's tick keeps only deadlines of a second or more (queries, stalls, the settings
// pass): gestures are handled as they arrive. 20 wakeups a second for the whole connection
// cost the phone for nothing (Rokid Lumen idles at 250 ms too).
static const NSTimeInterval kTickInterval = 0.25;
static const NSTimeInterval kReconnectDelay = 3.0;
static const NSTimeInterval kStopGrace = 1.5;
static const NSUInteger kReadChunk = 4096;

@interface FaceclawNeuralBand () <CBCentralManagerDelegate, CBPeripheralDelegate, NSStreamDelegate>
@property (nonatomic, strong) CBCentralManager *central;
@property (nonatomic, strong, nullable) CBPeripheral *peripheral;
@property (nonatomic, strong, nullable) CBL2CAPChannel *channel;
@property (nonatomic, strong) NSMutableData *outbox;
@property (nonatomic, strong, nullable) NSTimer *timer;
@property (nonatomic, copy) NSString *phase;
@property (nonatomic, copy, nullable) NSString *message;
@property (nonatomic, strong, nullable) NSNumber *battery;
@property (nonatomic, strong, nullable) NSNumber *charging;
// Not "writing": its setter would be -setWriting:, the method that tells the band (an endless loop).
@property (nonatomic) BOOL bandIsWriting;
/** The user wants the band connected: reconnect after drops. */
@property (nonatomic) BOOL wanted;
/** The link being opened claims the band (band_link_new_claim) instead of connecting as its owner. */
@property (nonatomic) BOOL claiming;
@property (nonatomic) BOOL scanning;
/** Bands seen by the scan, by identifier, for claim:. */
@property (nonatomic, strong) NSMutableDictionary<NSString *, CBPeripheral *> *discovered;
@end

@implementation FaceclawNeuralBand {
    Link *_link;
}

+ (instancetype)shared {
    static FaceclawNeuralBand *instance;
    static dispatch_once_t once;
    dispatch_once(&once, ^{ instance = [FaceclawNeuralBand new]; });
    return instance;
}

- (instancetype)init {
    if ((self = [super init])) {
        _outbox = [NSMutableData data];
        _discovered = [NSMutableDictionary dictionary];
        __weak typeof(self) weakSelf = self;
        [FaceclawMetaAuth shared].logHandler = ^(NSString *line) { [weakSelf emit:@{@"t": @"log", @"message": line}]; };
        _phase = [self loadBandFile] ? @"idle" : @"nokey";
        _central = [[CBCentralManager alloc] initWithDelegate:self queue:dispatch_get_main_queue()
                                                      options:@{CBCentralManagerOptionRestoreIdentifierKey: kRestoreIdentifier,
                                                                CBCentralManagerOptionShowPowerAlertKey: @NO}];
    }
    return self;
}

#pragma mark - Events to JavaScript

- (void)emit:(NSDictionary *)event {
    if (!self.eventHandler) return;
    // A float the core couldn't represent would make the JSON writer throw; skip that event.
    if (![NSJSONSerialization isValidJSONObject:event]) return;
    NSData *data = [NSJSONSerialization dataWithJSONObject:event options:0 error:nil];
    if (!data) return;
    // An error in the app's handler must not take the whole app down.
    @try {
        self.eventHandler([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding]);
    } @catch (NSException *exception) {
        NSLog(@"[FaceclawNeuralBand] event handler failed: %@", exception.reason);
    }
}

- (void)setPhase:(NSString *)phase message:(nullable NSString *)message {
    self.phase = phase;
    self.message = message;
    [self emit:@{@"t": @"state", @"phase": phase, @"message": message ?: [NSNull null]}];
}

- (void)publish {
    [self emit:@{@"t": @"state", @"phase": self.phase, @"message": self.message ?: [NSNull null]}];
    [self emit:@{@"t": @"battery", @"level": self.battery ?: [NSNull null], @"charging": self.charging ?: [NSNull null]}];
    [self emit:@{@"t": @"writing", @"on": @(self.bandIsWriting)}];
}

#pragma mark - The band file (owner key) in the Keychain

- (NSDictionary *)keychainQuery {
    return @{(__bridge id)kSecClass: (__bridge id)kSecClassGenericPassword,
             (__bridge id)kSecAttrService: kKeychainService,
             (__bridge id)kSecAttrAccount: kKeychainAccount};
}

- (nullable NSDictionary *)loadBandFile {
    NSMutableDictionary *query = [[self keychainQuery] mutableCopy];
    query[(__bridge id)kSecReturnData] = @YES;
    query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
    CFTypeRef item = NULL;
    if (SecItemCopyMatching((__bridge CFDictionaryRef)query, &item) != errSecSuccess || !item) return nil;
    NSData *data = (__bridge_transfer NSData *)item;
    id file = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    return [file isKindOfClass:[NSDictionary class]] ? file : nil;
}

- (nullable NSData *)ownerKey:(NSDictionary *)file {
    id encoded = file[@"owner_key"];
    if (![encoded isKindOfClass:[NSString class]]) return nil;
    NSData *key = [[NSData alloc] initWithBase64EncodedString:encoded options:0];
    return (key.length == 32 || key.length == 97) ? key : nil;
}

- (nullable NSString *)importBandFile:(NSString *)json {
    NSData *data = [json dataUsingEncoding:NSUTF8StringEncoding];
    id file = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    if (![file isKindOfClass:[NSDictionary class]] || ![file[@"format"] isEqual:kBandFileFormat]) {
        return @"That isn't an air-gestures band file (make one with `air-gestures export`).";
    }
    if (![self ownerKey:file]) return @"The owner key in that file is damaged.";
    [self disconnect];
    NSString *error = [self storeBandFile:data];
    if (error) return error;
    [[NSUserDefaults standardUserDefaults] removeObjectForKey:kKnownPeripheral];
    [self setPhase:@"idle" message:nil];
    return nil;
}

- (nullable NSString *)storeBandFile:(NSData *)data {
    SecItemDelete((__bridge CFDictionaryRef)[self keychainQuery]);
    NSMutableDictionary *add = [[self keychainQuery] mutableCopy];
    add[(__bridge id)kSecAttrAccessible] = (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly;
    add[(__bridge id)kSecValueData] = data;
    OSStatus status = SecItemAdd((__bridge CFDictionaryRef)add, NULL);
    return status == errSecSuccess ? nil : [NSString stringWithFormat:@"Couldn't save the key (%d).", (int)status];
}

/** Keep a key the claim produced (base64, 32 or 97 bytes) as this phone's band file. */
- (BOOL)storeClaimedKey:(NSString *)key {
    NSDictionary *file = @{@"format": kBandFileFormat, @"owner_key": key,
                           @"band": @{@"name": self.peripheral.name ?: kNamePrefix}};
    if (![self ownerKey:file]) return NO;
    NSData *data = [NSJSONSerialization dataWithJSONObject:file options:0 error:nil];
    NSString *error = data ? [self storeBandFile:data] : @"unreadable";
    if (error) NSLog(@"[FaceclawNeuralBand] couldn't store the claimed key: %@", error);
    return error == nil;
}

#pragma mark - Claiming (Meta sign-in, scan, claim)

- (BOOL)metaSignedIn { return [[FaceclawMetaAuth shared] signedIn]; }

- (BOOL)startMetaSignIn {
    __weak typeof(self) weakSelf = self;
    return [[FaceclawMetaAuth shared] signIn:^(NSString *error) {
        if (error && ![error isEqualToString:@"cancelled"]) [weakSelf setPhase:weakSelf.phase message:error];
        [weakSelf emit:@{@"t": @"meta"}];
    }];
}

- (void)signOutMeta {
    [[FaceclawMetaAuth shared] signOut];
    [self emit:@{@"t": @"meta"}];
}

- (void)startScan {
    if (self.central.state != CBManagerStatePoweredOn) { [self setPhase:@"off" message:nil]; return; }
    [self.discovered removeAllObjects];
    self.scanning = YES;
    [self.central scanForPeripheralsWithServices:nil options:nil];
    [self emit:@{@"t": @"scanning", @"on": @YES}];
}

- (void)stopScan {
    if (!self.scanning) return;
    self.scanning = NO;
    if (![self.phase isEqualToString:@"searching"]) [self.central stopScan];
    [self emit:@{@"t": @"scanning", @"on": @NO}];
}

- (void)claim:(NSString *)address {
    [self stopScan];
    if (![self metaSignedIn]) { [self setPhase:@"failed" message:@"Sign in with Meta first."]; return; }
    if (self.central.state != CBManagerStatePoweredOn) { [self setPhase:@"off" message:nil]; return; }
    CBPeripheral *band = self.discovered[address];
    if (!band) {
        NSUUID *identifier = [[NSUUID alloc] initWithUUIDString:address];
        band = identifier ? [self.central retrievePeripheralsWithIdentifiers:@[identifier]].firstObject : nil;
    }
    if (!band) { [self setPhase:@"failed" message:@"That band is out of reach. Scan again."]; return; }
    // Leave any current link first (its disconnect must land before the claim's connect);
    // a failed claim doesn't retry by itself.
    self.wanted = NO;
    BOOL wasOpen = _link || self.channel || [self busy];
    if (wasOpen) [self tearDown:nil];
    self.claiming = YES;
    [self setPhase:@"claiming" message:@"connecting"];
    __weak typeof(self) weakSelf = self;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)((wasOpen ? kStopGrace : 0) * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
        FaceclawNeuralBand *strongSelf = weakSelf;
        if (strongSelf && strongSelf.claiming && !strongSelf.channel) [strongSelf openPeripheral:band];
    });
}

- (BOOL)hasBand { return [self loadBandFile] != nil; }

- (nullable NSString *)bandName {
    id band = [self loadBandFile][@"band"];
    id name = [band isKindOfClass:[NSDictionary class]] ? band[@"name"] : nil;
    return [name isKindOfClass:[NSString class]] ? name : ([self hasBand] ? kNamePrefix : nil);
}

- (void)forgetBand {
    [self disconnect];
    SecItemDelete((__bridge CFDictionaryRef)[self keychainQuery]);
    [[NSUserDefaults standardUserDefaults] removeObjectForKey:kKnownPeripheral];
    [self setPhase:@"nokey" message:nil];
}

#pragma mark - Connecting

- (BOOL)busy {
    return ![@[@"idle", @"nokey", @"off", @"failed"] containsObject:self.phase];
}

- (void)connect {
    if (![self hasBand]) { [self setPhase:@"nokey" message:nil]; return; }
    self.wanted = YES;
    if (self.central.state != CBManagerStatePoweredOn) { [self setPhase:@"off" message:nil]; return; }
    if ([self busy]) return;
    [self findBand];
}

- (void)disconnect {
    self.wanted = NO;
    if (_link) {
        [self handleStep:band_link_stop(_link, [self now])];
        __weak typeof(self) weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kStopGrace * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            [weakSelf tearDown:nil];
        });
    } else {
        [self tearDown:nil];
    }
}

- (void)setWriting:(BOOL)on {
    if (!_link || ![self.phase isEqualToString:@"live"]) return;
    [self handleStep:band_link_set_writing(_link, on)];
}

- (void)setPointer:(BOOL)on {
    if (!_link || ![self.phase isEqualToString:@"live"]) return;
    [self handleStep:band_link_set_pointer(_link, on)];
}

- (void)setTwist:(BOOL)on {
    if (!_link || ![self.phase isEqualToString:@"live"]) return;
    [self handleStep:band_link_set_twist(_link, on)];
}

- (void)setHoldWaits:(BOOL)on {
    if (!_link || ![self.phase isEqualToString:@"live"]) return;
    [self handleStep:band_link_set_hold_waits(_link, on)];
}

- (void)setStandby:(BOOL)on {
    if (!_link || ![self.phase isEqualToString:@"live"]) return;
    [self handleStep:band_link_set_standby(_link, on, [self now])];
}

- (void)findBand {
    CBUUID *service = [CBUUID UUIDWithString:kBandService];
    NSString *saved = [[NSUserDefaults standardUserDefaults] stringForKey:kKnownPeripheral];
    NSUUID *savedId = saved ? [[NSUUID alloc] initWithUUIDString:saved] : nil;
    CBPeripheral *known = savedId ? [self.central retrievePeripheralsWithIdentifiers:@[savedId]].firstObject : nil;
    if (known) { [self openPeripheral:known]; return; }
    for (CBPeripheral *linked in [self.central retrieveConnectedPeripheralsWithServices:@[service]]) {
        if ([linked.name hasPrefix:kNamePrefix]) { [self openPeripheral:linked]; return; }
    }
    [self setPhase:@"searching" message:nil];
    [self.central scanForPeripheralsWithServices:nil options:nil];
}

- (void)openPeripheral:(CBPeripheral *)found {
    [self.central stopScan];
    if (self.scanning) {
        self.scanning = NO;
        [self emit:@{@"t": @"scanning", @"on": @NO}];
    }
    self.peripheral = found;
    found.delegate = self;
    if (!self.claiming) [self setPhase:@"connecting" message:nil];
    // A pending connect never times out on iOS: it completes whenever the band is in reach.
    [self.central connectPeripheral:found options:nil];
}

#pragma mark - The protocol (Rust)

- (double)now { return [NSProcessInfo processInfo].systemUptime; }

- (void)startProtocol {
    if (self.claiming) {
        _link = band_link_new_claim([self now]);
        [self setPhase:@"claiming" message:@"reading the band identity"];
        [self startLink];
        return;
    }
    NSDictionary *file = [self loadBandFile];
    NSData *key = file ? [self ownerKey:file] : nil;
    if (!key) { [self tearDown:@"No band key on this phone."]; return; }
    id band = file[@"band"];
    id guess = [band isKindOfClass:[NSDictionary class]] ? band[@"scheme_guess"] : nil;
    uint32_t scheme = [guess isKindOfClass:[NSNumber class]] ? (uint32_t)[guess unsignedIntValue] : 0;
    char *error = NULL;
    _link = band_link_new(key.bytes, key.length, scheme, [self now], &error);
    if (!_link) {
        NSString *message = error ? [NSString stringWithUTF8String:error] : @"could not start the band protocol";
        if (error) band_string_free(error);
        [self tearDown:message];
        return;
    }
    [self setPhase:@"starting" message:nil];
    [self startLink];
}

- (void)startLink {
    [self handleStep:band_link_request(_link)];
    [self.timer invalidate];
    __weak typeof(self) weakSelf = self;
    self.timer = [NSTimer scheduledTimerWithTimeInterval:kTickInterval repeats:YES block:^(NSTimer *timer) {
        FaceclawNeuralBand *strongSelf = weakSelf;
        if (strongSelf && strongSelf->_link) [strongSelf handleStep:band_link_tick(strongSelf->_link, [strongSelf now])];
    }];
}

/** Take one JSON answer from the core: write its bytes, pass on its events, end the link if it says so. */
- (void)handleStep:(char *)raw {
    if (!raw) return;
    NSData *data = [NSData dataWithBytes:raw length:strlen(raw)];
    band_string_free(raw);
    NSDictionary *step = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
    if (![step isKindOfClass:[NSDictionary class]]) return;
    NSArray *events = [step[@"events"] isKindOfClass:[NSArray class]] ? step[@"events"] : @[];
    for (NSDictionary *event in events) {
        // The band may commit the new owner without confirming: keep its key before telling it to.
        if ([event isKindOfClass:[NSDictionary class]] && [event[@"t"] isEqual:@"claim-pending"] && [event[@"key"] isKindOfClass:[NSString class]]) {
            [self storeClaimedKey:event[@"key"]];
        }
    }
    NSString *out = step[@"out"];
    if ([out isKindOfClass:[NSString class]] && out.length) {
        NSData *bytes = [[NSData alloc] initWithBase64EncodedString:out options:0];
        if (bytes.length) { [self.outbox appendData:bytes]; [self flush]; }
    }
    for (NSDictionary *event in events) {
        if ([event isKindOfClass:[NSDictionary class]]) [self handleEvent:event];
    }
    id end = step[@"end"];
    if ([end isKindOfClass:[NSString class]]) [self tearDown:[end isEqualToString:@"disconnected"] ? nil : end];
}

- (void)handleEvent:(NSDictionary *)event {
    NSString *type = event[@"t"];
    if ([type isEqualToString:@"connected"]) {
        if (self.peripheral) {
            [[NSUserDefaults standardUserDefaults] setObject:self.peripheral.identifier.UUIDString forKey:kKnownPeripheral];
        }
        [self setPhase:@"live" message:nil];
        return;
    }
    if ([type isEqualToString:@"claim-pending"]) return;
    if ([type isEqualToString:@"claim-stage"]) {
        [self setPhase:@"claiming" message:[event[@"stage"] isKindOfClass:[NSString class]] ? event[@"stage"] : nil];
        return;
    }
    if ([type isEqualToString:@"claim-http"]) {
        [self answerClaim:event];
        return;
    }
    if ([type isEqualToString:@"claimed"]) {
        if ([event[@"key"] isKindOfClass:[NSString class]]) [self storeClaimedKey:event[@"key"]];
        // Owned now: the link goes on as the owner's, and reconnects like any other.
        self.claiming = NO;
        self.wanted = YES;
        [[FaceclawMetaAuth shared] signOut];
        [self emit:@{@"t": @"meta"}];
        return;
    }
    if ([type isEqualToString:@"battery"]) {
        self.battery = [event[@"level"] isKindOfClass:[NSNumber class]] ? event[@"level"] : nil;
        self.charging = [event[@"charging"] isKindOfClass:[NSNumber class]] ? event[@"charging"] : nil;
    } else if ([type isEqualToString:@"writing"]) {
        self.bandIsWriting = [event[@"on"] boolValue];
    }
    [self emit:event];
}

/** Ask Meta's ownership service, then hand its answer to the same link (if it is still open). */
- (void)answerClaim:(NSDictionary *)request {
    Link *asked = _link;
    __weak typeof(self) weakSelf = self;
    [[FaceclawMetaAuth shared] answerClaim:request completion:^(NSString *reply, NSString *error) {
        FaceclawNeuralBand *strongSelf = weakSelf;
        if (!strongSelf || !strongSelf->_link || strongSelf->_link != asked) return;
        if (error || !reply) {
            [strongSelf emit:@{@"t": @"meta"}];
            [strongSelf tearDown:error ?: @"The band claim failed."];
            return;
        }
        [strongSelf handleStep:band_link_claim_reply(strongSelf->_link, reply.UTF8String, [strongSelf now])];
    }];
}

#pragma mark - The channel's byte streams

- (void)flush {
    NSOutputStream *output = self.channel.outputStream;
    if (!output || !output.hasSpaceAvailable || self.outbox.length == 0) return;
    NSInteger written = [output write:self.outbox.bytes maxLength:self.outbox.length];
    if (written > 0) [self.outbox replaceBytesInRange:NSMakeRange(0, (NSUInteger)written) withBytes:NULL length:0];
}

- (void)readAvailable:(NSInputStream *)input {
    uint8_t buffer[kReadChunk];
    while (input.hasBytesAvailable && _link) {
        NSInteger count = [input read:buffer maxLength:kReadChunk];
        if (count <= 0) break;
        [self handleStep:band_link_feed(_link, buffer, (size_t)count, [self now])];
    }
}

- (void)tearDown:(nullable NSString *)reason {
    [self.timer invalidate];
    self.timer = nil;
    if (self.channel) {
        for (NSStream *stream in @[self.channel.inputStream, self.channel.outputStream]) {
            stream.delegate = nil;
            [stream close];
            [stream removeFromRunLoop:[NSRunLoop mainRunLoop] forMode:NSDefaultRunLoopMode];
        }
    }
    self.channel = nil;
    if (_link) { band_link_free(_link); _link = NULL; }
    if (self.claiming) {
        // A claim isn't retried on its own: the band must be in pairing mode for it.
        self.claiming = NO;
        self.wanted = NO;
        if (reason) reason = [reason stringByAppendingString:@" (Claiming needs the band in pairing mode: hold its button 3 s.)"];
    }
    [self.outbox setLength:0];
    BOOL wasWriting = self.bandIsWriting;
    self.bandIsWriting = NO;
    self.battery = nil;
    self.charging = nil;
    if (self.peripheral) [self.central cancelPeripheralConnection:self.peripheral];
    if (wasWriting) [self emit:@{@"t": @"writing", @"on": @NO}];
    [self emit:@{@"t": @"battery", @"level": [NSNull null], @"charging": [NSNull null]}];
    if (reason) {
        // A refused key won't work on retry: wait for the user.
        if ([reason containsString:@"owner key"] || [reason containsString:@"refused"]) self.wanted = NO;
        [self setPhase:@"failed" message:reason];
    } else {
        [self setPhase:[self hasBand] ? @"idle" : @"nokey" message:nil];
    }
    if (self.wanted) {
        __weak typeof(self) weakSelf = self;
        dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(kReconnectDelay * NSEC_PER_SEC)), dispatch_get_main_queue(), ^{
            FaceclawNeuralBand *strongSelf = weakSelf;
            if (!strongSelf || !strongSelf.wanted || strongSelf->_link || [strongSelf busy]) return;
            strongSelf.peripheral = nil;
            if (strongSelf.central.state == CBManagerStatePoweredOn) [strongSelf findBand];
        });
    }
}

#pragma mark - CBCentralManagerDelegate

- (void)centralManagerDidUpdateState:(CBCentralManager *)central {
    if (central.state == CBManagerStatePoweredOn) {
        if (self.wanted) [self connect];
        else if ([self.phase isEqualToString:@"off"]) [self setPhase:[self hasBand] ? @"idle" : @"nokey" message:nil];
    } else if ([self hasBand]) {
        if (_link || self.channel) [self tearDown:nil];
        [self setPhase:@"off" message:nil];
    }
}

- (void)centralManager:(CBCentralManager *)central willRestoreState:(NSDictionary<NSString *, id> *)state {
    // Relaunched in the background by iOS: pick the band back up once Bluetooth is on.
    CBPeripheral *restored = [state[CBCentralManagerRestoredStatePeripheralsKey] firstObject];
    if (restored) {
        self.peripheral = restored;
        restored.delegate = self;
        self.wanted = YES;
    }
}

- (void)centralManager:(CBCentralManager *)central didDiscoverPeripheral:(CBPeripheral *)found
     advertisementData:(NSDictionary<NSString *, id> *)advertisementData RSSI:(NSNumber *)RSSI {
    NSString *name = advertisementData[CBAdvertisementDataLocalNameKey] ?: found.name ?: @"";
    if (![name hasPrefix:kNamePrefix]) return;
    if (self.scanning) {
        NSString *address = found.identifier.UUIDString;
        if (!self.discovered[address]) {
            self.discovered[address] = found;
            [self emit:@{@"t": @"discovered", @"name": name, @"address": address, @"rssi": RSSI ?: @0}];
        }
    }
    if ([self.phase isEqualToString:@"searching"]) [self openPeripheral:found];
}

- (void)centralManager:(CBCentralManager *)central didConnectPeripheral:(CBPeripheral *)connected {
    if (!self.claiming) [self setPhase:@"pairing" message:nil];
    [connected discoverServices:@[[CBUUID UUIDWithString:kBandService]]];
}

- (void)centralManager:(CBCentralManager *)central didFailToConnectPeripheral:(CBPeripheral *)failed error:(nullable NSError *)error {
    [self tearDown:error.localizedDescription ?: @"Couldn't connect to the band."];
}

- (void)centralManager:(CBCentralManager *)central didDisconnectPeripheral:(CBPeripheral *)gone error:(nullable NSError *)error {
    if (gone != self.peripheral) return;
    if (_link || self.channel || [self busy]) [self tearDown:nil];
}

#pragma mark - CBPeripheralDelegate

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverServices:(nullable NSError *)error {
    CBUUID *wanted = [CBUUID UUIDWithString:kBandService];
    for (CBService *service in peripheral.services) {
        if ([service.UUID isEqual:wanted]) {
            [peripheral discoverCharacteristics:@[[CBUUID UUIDWithString:kPsmCharacteristic]] forService:service];
            return;
        }
    }
    [self tearDown:[NSString stringWithFormat:@"The band's services didn't appear (%@).", error.localizedDescription ?: @"none found"]];
}

- (void)peripheral:(CBPeripheral *)peripheral didDiscoverCharacteristicsForService:(CBService *)service error:(nullable NSError *)error {
    CBUUID *wanted = [CBUUID UUIDWithString:kPsmCharacteristic];
    for (CBCharacteristic *characteristic in service.characteristics) {
        if ([characteristic.UUID isEqual:wanted]) {
            // Encrypted: the first read makes iOS ask to pair with the band.
            [peripheral readValueForCharacteristic:characteristic];
            return;
        }
    }
    [self tearDown:@"The band's input channel wasn't found."];
}

- (void)peripheral:(CBPeripheral *)peripheral didUpdateValueForCharacteristic:(CBCharacteristic *)characteristic error:(nullable NSError *)error {
    if (![characteristic.UUID isEqual:[CBUUID UUIDWithString:kPsmCharacteristic]]) return;
    if (error) {
        [self tearDown:[NSString stringWithFormat:@"Pairing with the band failed: %@. Put the band in pairing mode (hold its button 3 s) and connect again.", error.localizedDescription]];
        return;
    }
    NSData *value = characteristic.value;
    if (value.length < 2) { [self tearDown:@"The band sent an empty channel number."]; return; }
    const uint8_t *bytes = value.bytes;
    CBL2CAPPSM psm = (CBL2CAPPSM)(bytes[0] | (bytes[1] << 8));
    if (!self.claiming) [self setPhase:@"opening" message:nil];
    [peripheral openL2CAPChannel:psm];
}

- (void)peripheral:(CBPeripheral *)peripheral didOpenL2CAPChannel:(nullable CBL2CAPChannel *)opened error:(nullable NSError *)error {
    if (!opened) {
        [self tearDown:[NSString stringWithFormat:@"Opening the band's input channel failed: %@", error.localizedDescription ?: @"unknown"]];
        return;
    }
    self.channel = opened;
    for (NSStream *stream in @[opened.inputStream, opened.outputStream]) {
        stream.delegate = self;
        [stream scheduleInRunLoop:[NSRunLoop mainRunLoop] forMode:NSDefaultRunLoopMode];
        [stream open];
    }
    [self startProtocol];
}

#pragma mark - NSStreamDelegate

- (void)stream:(NSStream *)stream handleEvent:(NSStreamEvent)event {
    switch (event) {
        case NSStreamEventHasBytesAvailable:
            if ([stream isKindOfClass:[NSInputStream class]]) [self readAvailable:(NSInputStream *)stream];
            break;
        case NSStreamEventHasSpaceAvailable:
            [self flush];
            break;
        case NSStreamEventErrorOccurred:
            [self tearDown:[NSString stringWithFormat:@"The band's channel failed: %@", stream.streamError.localizedDescription ?: @"unknown"]];
            break;
        case NSStreamEventEndEncountered:
            [self tearDown:self.wanted ? @"The band closed the connection." : nil];
            break;
        default:
            break;
    }
}

@end
