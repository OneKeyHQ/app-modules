#import "OKNFCManager.h"
#import "OKLiteV1.h"
#import "OKLiteV2.h"
#import "OKLiteCommandModal.h"
#import "OKNFCUtility.h"
#import "LCLogger.h"
#import "OKTools.h"
#import "NFCConfig.h"

extern const unsigned char GPChannelSDKCoreVersionString[];
static NSMutableArray<NSString *> *messages;
static BOOL loggerThrows;

@interface OneKeyLog : NSObject
+ (void)info:(NSString *)tag :(NSString *)message;
+ (void)debug:(NSString *)tag :(NSString *)message;
@end
@implementation OneKeyLog
+ (void)info:(NSString *)tag :(NSString *)message {
    if (loggerThrows) @throw [NSException exceptionWithName:@"PRIVATE-LOGGER" reason:@"PRIVATE-EXCEPTION" userInfo:nil];
    [messages addObject:message];
}
+ (void)debug:(NSString *)tag :(NSString *)message { [messages addObject:message]; }
@end

static NSUInteger assertions;
static void expect(BOOL value, NSString *scenario) {
    if (!value) { NSLog(@"FAILED: %@", scenario); abort(); }
    ++assertions;
}

// The production manager owns validation, retention, callbacks and operation dispatch.
// These card and NFC adapters never construct commands or touch a device.
@implementation NFCISO7816APDU
- (instancetype)initWithData:(NSData *)data { return [super init]; }
@end
@implementation NFCTagReaderSession
- (instancetype)initWithPollingOption:(NSInteger)option delegate:(id)delegate queue:(dispatch_queue_t)queue { return [super init]; }
- (void)beginSession { abort(); }
- (void)invalidateSession {}
- (void)invalidateSessionWithErrorMessage:(NSString *)message {}
- (void)connectToTag:(id<NFCTag>)tag completionHandler:(void (^)(NSError *))completion { abort(); }
@end
@implementation NFCConfig
+ (NSString *)envFor:(NSString *)key { abort(); }
@end
@implementation OKTools
+ (BOOL)isChineseLan { return NO; }
@end
@implementation OKNFCUtility
+ (void)logAPDU:(NSString *)name response:(NSData *)responseData sw1:(uint8_t)sw1 sw2:(uint8_t)sw2 error:(NSError *)error {}
@end
@implementation OKLiteCommandModal
- (instancetype)initWithCommand:(OKLiteCommand)command version:(OKNFCLiteVersion)version {
    self = [super init];
    if (self) self.command = command;
    return self;
}
- (NFCISO7816APDU *)verifyPIN:(NSString *)pin { return [NFCISO7816APDU new]; }
- (NFCISO7816APDU *)changePIN:(NSString *)oldPin newPin:(NSString *)newPin { return [NFCISO7816APDU new]; }
- (NFCISO7816APDU *)buildAPDU {
    if (self.command != OKLiteCommandGetBackupStatus && self.command != OKLiteCommandGetPINStatus &&
        self.command != OKLiteCommandPinRTL && self.command != OKLiteCommandWipeCard) abort();
    return [NFCISO7816APDU new];
}
@end
@implementation OKLiteCommandTool
- (void)sendCommandWithAPDU:(NFCISO7816APDU *)apdu modal:(OKLiteCommandModal *)modal
         completionHandler:(void (^)(NSData *, uint8_t, uint8_t, NSError *, NSString *))completion { abort(); }
@end

static void checkCardInfo(Class cardClass, OKNFCLiteStatus status, BOOL isNewCard) {
    OKLiteV1 *card = [[cardClass alloc] initWithDelegate:nil];
    card.SN = @"fixture-card";
    card.pinRTL = 10;
    card.status = status;
    NSDictionary *info = [card cardInfo];
    // React Native maps NSNumber instances of the @YES class to JS booleans.
    expect([info[@"cardVersion"] integerValue] == (cardClass == OKLiteV2.class ? 2 : 1), @"Expose the detected version");
    expect([info[@"isNewCard"] isKindOfClass:[@YES class]], @"Card info exposes a boolean instead of numeric 0/1");
    expect([info[@"isNewCard"] boolValue] == isNewCard, @"New and activated card states retain their values");
    expect([info[@"serialNum"] isEqualToString:card.SN], @"Card info preserves the serial for identity checks");
}

@interface FakeCard : OKLiteV1
@property (nonatomic, assign) NSUInteger reads;
@property (nonatomic, assign) NSUInteger writes;
@property (nonatomic, copy) NSString *received;
@property (nonatomic, assign) BOOL failRead;
@property (nonatomic, copy) NSString *readSerial;
@property (nonatomic, copy) dispatch_block_t onRead;
@property (nonatomic, copy) dispatch_block_t onWrite;
@property (nonatomic, copy) ResetCallback resetReply;
@end
@implementation FakeCard
- (void)reset:(ResetCallback)callback {
    ++self.writes;
    self.resetReply = callback;
}
- (void)getLiteInfo:(GetLiteInfoCallback)callback {
    if (self.onRead) self.onRead();
    callback(self, self.status);
}
- (BOOL)syncLiteInfo {
    ++self.reads;
    if (self.onRead) self.onRead();
    if (self.readSerial) self.SN = self.readSerial;
    return !self.failRead;
}
- (void)setMnemonic:(NSString *)input withPin:(NSString *)pin overwrite:(BOOL)overwrite complete:(SetMnemonicCallback)complete {
    ++self.writes;
    if (self.onWrite) self.onWrite();
    self.received = input;
    complete(self, OKNFCLiteSetMncStatusSuccess);
}
- (void)changePin:(NSString *)oldPin to:(NSString *)newPin complete:(ChangePinCallback)complete {
    ++self.writes;
    expect([oldPin isEqualToString:@"synthetic-old-pin"] && [newPin isEqualToString:@"synthetic-new-pin"], @"PINs reach only the guarded operation");
    complete(self, OKNFCLiteChangePinStatusSuccess);
}
- (NSNumber *)readBackupStatus { return self.hasBackup; }
@end

@interface OKNFCManager (TestEntryPoints)
- (void)nfcSessionComplete:(NFCTagReaderSession *)session;
@property (atomic, strong) NFCTagReaderSession *session;
- (void)tagReaderSession:(NFCTagReaderSession *)session didInvalidateWithError:(NSError *)error;
- (void)beginNewNFCSession;
- (void)finishPendingRequestAsCancel:(BOOL)asCancel sessionError:(NSError *)sessionError;
@end
@interface TestManager : OKNFCManager
@property (nonatomic, strong) OKLiteV1 *card;
@property (nonatomic, assign) NSUInteger starts;
@property (nonatomic, assign) NSUInteger ends;
@end
@implementation TestManager
- (void)beginNewNFCSession { ++self.starts; self.session = [NFCTagReaderSession new]; }
- (BOOL)checkLiteVersion { [self setValue:self.card forKey:@"lite"]; return YES; }
- (void)endNFCSessionWithError:(BOOL)isError { ++self.ends; }
@end

static void invalidate(TestManager *manager, NFCTagReaderSession *session, NSInteger code) {
    [manager tagReaderSession:session didInvalidateWithError:[NSError errorWithDomain:NFCErrorDomain code:code userInfo:nil]];
}

static void checkInvalidation(NSInteger code, BOOL cancel) {
    TestManager *manager = [TestManager new];
    __block NSUInteger callbacks = 0;
    [manager getLiteInfo:^(OKLiteV1 *card, OKNFCLiteStatus status) {
        expect(!card && status == OKNFCLiteStatusError, @"Invalidated info read fails without a card");
        ++callbacks;
    }];
    NFCTagReaderSession *session = manager.session;
    invalidate(manager, session, code);
    expect(callbacks == 1, @"Invalidation completes an outstanding info read");
    invalidate(manager, session, 200);
    expect(callbacks == 1, @"Repeated invalidation cannot finish twice");

    manager = [TestManager new];
    [manager getMnemonicWithPin:@"p!N789" complete:^(OKLiteV1 *card, NSString *value, OKNFCLiteGetMncStatus status) {
        expect(!value && status == (cancel ? OKNFCLiteGetMncStatusCancel : OKNFCLiteGetMncStatusError), @"Restore status");
        ++callbacks;
    }];
    invalidate(manager, manager.session, code);
    expect(callbacks == 2 && ![manager valueForKey:@"pin"], @"Restore releases pending input");

    manager = [TestManager new];
    [manager changePin:@"synthetic-old-pin" to:@"synthetic-new-pin" expectedSerial:@"fixture"
             complete:^(OKLiteV1 *card, OKNFCLiteChangePinStatus status) {
        expect(status == (cancel ? OKNFCLiteChangePinStatusCancel : OKNFCLiteChangePinStatusError), @"PIN status");
        ++callbacks;
    }];
    invalidate(manager, manager.session, code);
    expect(callbacks == 3 && ![manager valueForKey:@"pin"] && ![manager valueForKey:@"neoPin"] &&
           ![manager valueForKey:@"expectedSerial"], @"PIN change releases pending inputs");

    manager = [TestManager new];
    [manager reset:^(OKLiteV1 *card, BOOL success, NSError *error) {
        expect(!success && error.code == code, @"Reset preserves the session error for bridge mapping");
        ++callbacks;
    }];
    invalidate(manager, manager.session, code);
    expect(callbacks == 4, @"Invalidation completes reset");
}

static void checkDeferredReset(BOOL timeoutFirst) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    manager.card = card;
    __block NSUInteger callbacks = 0;
    [manager reset:^(OKLiteV1 *lite, BOOL success, NSError *error) {
        ++callbacks;
        expect(timeoutFirst ? (!success && !lite && error.code == 201) : (success && lite == card && !error),
               @"First terminal reset event determines the result");
    }];
    NFCTagReaderSession *session = manager.session;
    [manager nfcSessionComplete:session];
    [manager nfcSessionComplete:session];
    expect(!callbacks && card.writes == 1 && card.resetReply, @"Only one wipe may be in flight");
    if (timeoutFirst) {
        invalidate(manager, session, 201);
        expect(callbacks == 1, @"Invalidation settles reset before the delayed response");
    }
    card.resetReply(card, YES, nil);
    card.resetReply = nil;
    invalidate(manager, session, 201);
    expect(callbacks == 1, @"A late reset response or invalidation is ignored");
}

static void checkBackupSession(BOOL overwrite, NSInteger code) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    card.SN = @"fixture";
    manager.card = card;
    __block NSUInteger callbacks = 0;
    __block OKNFCLiteSetMncStatus result = OKNFCLiteSetMncStatusSuccess;
    SetMnemonicCallback completion = ^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++callbacks;
        result = status;
    };
    [manager setMnemonic:@"ab" withPin:@"p!N789" overwrite:overwrite expectedSerial:card.SN complete:completion];
    NFCTagReaderSession *old = manager.session;
    invalidate(manager, old, code);
    [manager nfcSessionComplete:old];
    expect(!card.reads && !card.writes, @"Late connection after invalidation cannot inspect or write a card");
    BOOL cancel = code == 200 || code == 6;
    expect(callbacks == 1 && result == (cancel ? OKNFCLiteSetMncStatusCancel : OKNFCLiteSetMncStatusError),
           @"Backup invalidation has one terminal result");
    expect(![manager valueForKey:@"pin"] && ![manager valueForKey:@"exportMnemonic"] &&
           ![manager valueForKey:@"expectedSerial"], @"Invalidation clears backup inputs");

    [manager setMnemonic:@"ab" withPin:@"p!N789" overwrite:overwrite expectedSerial:card.SN complete:completion];
    NFCTagReaderSession *retry = manager.session;
    invalidate(manager, old, 200);
    [manager nfcSessionComplete:old];
    expect(callbacks == 1 && !card.writes, @"Previous session cannot consume a retry");
    [manager nfcSessionComplete:retry];
    expect(callbacks == 2 && result == OKNFCLiteSetMncStatusSuccess && card.reads == 1 && card.writes == 1,
           @"Fresh session checks identity and writes once");

    [manager setMnemonic:@"ab" withPin:@"p!N789" overwrite:overwrite expectedSerial:card.SN complete:completion];
    card.readSerial = @"different-card";
    [manager nfcSessionComplete:manager.session];
    expect(callbacks == 3 && result == OKNFCLiteSetMncStatusSNNotMatch && card.writes == 1,
           @"A different card cannot receive a backup on a later tap");
}

static void checkReadOrdering(BOOL appEnded) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    manager.card = card;
    card.status = OKNFCLiteStatusActivated;
    __block NSUInteger callbacks = 0;
    [manager getLiteInfo:^(OKLiteV1 *lite, OKNFCLiteStatus status) {
        ++callbacks;
        expect(status == (appEnded ? OKNFCLiteStatusActivated : OKNFCLiteStatusError),
               @"Only app-initiated invalidation defers to the pending card result");
    }];
    __weak TestManager *weakManager = manager;
    card.onRead = ^{
        if (appEnded) [weakManager setValue:@YES forKey:@"sessionEndedByApp"];
        invalidate(weakManager, weakManager.session, appEnded ? 200 : 201);
    };
    [manager nfcSessionComplete:manager.session];
    expect(callbacks == 1, @"Read and invalidation have one winner");
}

static void checkBackupOrdering(BOOL duringRead, NSInteger code) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    card.SN = @"fixture";
    card.status = OKNFCLiteStatusActivated;
    manager.card = card;
    __block NSUInteger callbacks = 0;
    [manager setMnemonic:@"ab" withPin:@"p!N789" overwrite:YES expectedSerial:card.SN
                complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++callbacks;
        if (duringRead) expect(!lite, @"Partial card state must not influence the bridge error");
        OKNFCLiteSetMncStatus failure = code == 200 ? OKNFCLiteSetMncStatusCancel : OKNFCLiteSetMncStatusError;
        expect(status == (duringRead ? failure : OKNFCLiteSetMncStatusSuccess),
               @"Cancellation wins during identity read and dispatched write owns its result");
    }];
    __weak TestManager *weakManager = manager;
    NFCTagReaderSession *session = manager.session;
    dispatch_block_t interrupt = ^{ invalidate(weakManager, session, code); };
    if (duringRead) card.onRead = interrupt;
    else card.onWrite = interrupt;
    [manager nfcSessionComplete:session];
    expect(callbacks == 1 && card.reads == 1 && card.writes == (duringRead ? 0 : 1),
           @"Only a claimed write can reach the card");
}

static void checkPinIdentity(BOOL v2, NSString *expectedSerial, NSString *actualSerial, BOOL failRead, BOOL cancel) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    card.version = v2 ? OKNFCLiteVersionV2 : OKNFCLiteVersionV1;
    card.status = OKNFCLiteStatusActivated;
    card.SN = @"verified-card";
    card.readSerial = actualSerial;
    card.failRead = failRead;
    manager.card = card;
    __block NSUInteger completions = 0;
    __block OKNFCLiteChangePinStatus result = OKNFCLiteChangePinStatusError;
    [manager changePin:@"synthetic-old-pin" to:@"synthetic-new-pin" expectedSerial:expectedSerial
             complete:^(OKLiteV1 *lite, OKNFCLiteChangePinStatus status) {
        ++completions; result = status;
    }];
    if (cancel) [manager finishPendingRequestAsCancel:YES sessionError:nil];
    [manager nfcSessionComplete:manager.session];
    BOOL guarded = expectedSerial != nil;
    BOOL allowed = !cancel && (!guarded || (!failRead && actualSerial.length && [expectedSerial isEqualToString:actualSerial]));
    OKNFCLiteChangePinStatus expected = cancel ? OKNFCLiteChangePinStatusCancel : allowed ? OKNFCLiteChangePinStatusSuccess : failRead ? OKNFCLiteChangePinStatusError : OKNFCLiteChangePinStatusSNNotMatch;
    expect(result == expected && completions == 1, @"PIN identity returns the expected status exactly once");
    expect(card.reads == (!cancel && guarded ? 1 : 0), @"Guard refreshes identity before PIN dispatch");
    expect(card.writes == (allowed ? 1 : 0), @"A mismatching, unreadable or cancelled card is never mutated");
    expect([manager valueForKey:@"expectedSerial"] == nil, @"PIN identity is cleared after dispatch or cancellation");
}

static void checkInput(NSString *input, BOOL v2, BOOL overwrite, BOOL valid, BOOL starts) {
    [messages removeAllObjects];
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    card.version = v2 ? OKNFCLiteVersionV2 : OKNFCLiteVersionV1;
    card.status = overwrite ? OKNFCLiteStatusActivated : OKNFCLiteStatusNewCard;
    card.SN = @"PRIVATE-SERIAL-WALLET-IDENTITY";
    manager.card = card;
    // An existing activated card must not turn a preflight failure into AlreadyInitialized.
    [manager setValue:card forKey:@"lite"];
    __block NSUInteger completions = 0;
    __block OKNFCLiteSetMncStatus result = OKNFCLiteSetMncStatusCancel;
    __block BOOL nilCard = NO;
    [manager setMnemonic:input withPin:@"p!N789" overwrite:overwrite expectedSerial:card.SN
               complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++completions; result = status; nilCard = lite == nil;
    }];
    expect(manager.starts == (starts ? 1 : 0), @"Syntax rejection precedes NFC session creation");
    if (starts) [manager nfcSessionComplete:manager.session];
    expect(completions == 1, @"Exactly one callback completes the operation");
    expect(result == (valid ? OKNFCLiteSetMncStatusSuccess : OKNFCLiteSetMncStatusError), @"Existing result status is preserved");
    expect(nilCard == !valid, @"Input failure has nil card for existing generic error mapping");
    expect(card.reads == (valid ? 1 : 0), @"Input failure precedes identity reads");
    expect(card.writes == (valid ? 1 : 0), @"Input failure dispatches no PIN, reset or backup operation");
    expect([manager valueForKey:@"pin"] == nil && [manager valueForKey:@"exportMnemonic"] == nil &&
           [manager valueForKey:@"expectedSerial"] == nil, @"Rejected/completed input is not retained");
    if (valid) expect([card.received isEqualToString:input], @"Odd/even input reaches existing operation unchanged");
    if (!loggerThrows) {
        NSString *reason = !input ? @"missing" : !input.length ? @"empty" : input.length > 131070 ? @"too_large" : !starts ? @"non_hex" : @"accepted";
        NSString *entry = [NSString stringWithFormat:@"operation=setMnemonic stage=input_preflight_entry inputPresent=%d inputChars=%lu odd=%d versionKnown=0 cardVersion=0 overwrite=%d reason=%@ accepted=%d", input != nil, (unsigned long)input.length, input.length % 2 != 0, overwrite, reason, starts];
        NSMutableArray *expected = [NSMutableArray arrayWithObject:entry];
        if (starts) [expected addObject:[NSString stringWithFormat:@"operation=setMnemonic stage=input_preflight_detected inputPresent=1 inputChars=%lu odd=%d versionKnown=1 cardVersion=%d overwrite=%d reason=%@ accepted=%d", (unsigned long)input.length, input.length % 2 != 0, v2 ? 2 : 1, overwrite, valid ? @"accepted" : @"too_large", valid]];
        expect([messages isEqualToArray:expected], @"Every preflight field is allowlisted with actual decision/count/version");
    }
    for (NSString *line in messages) {
        for (NSString *secret in @[@"p!N789", card.SN, @"PRIVATE-SEED", @"/path/user@host"])
            expect([line rangeOfString:secret].location == NSNotFound, @"No sensitive fixture or path appears in native logs");
        if (input.length >= 16) expect([line rangeOfString:input].location == NSNotFound, @"No encoded backup appears in logs");
    }
}

@interface OKLiteV1 (StateTests)
- (NSInteger)getPINStatus;
@end
@interface StatusTool : OKLiteCommandTool
@property (nonatomic, strong) NSData *body;
@property (nonatomic) uint8_t sw2;
@property (nonatomic, strong) NSError *error;
@end
@implementation StatusTool
- (void)sendCommandWithAPDU:(NFCISO7816APDU *)apdu modal:(OKLiteCommandModal *)modal
         completionHandler:(void (^)(NSData *, uint8_t, uint8_t, NSError *, NSString *))completion {
    NSData *retry = [NSData dataWithBytes:(uint8_t[]){10} length:1];
    completion(modal.command == OKLiteCommandPinRTL ? retry : self.body, 0x90, self.sw2, self.error, nil);
}
@end

static void checkV2Status(void) {
    OKLiteV2 *card = [[OKLiteV2 alloc] initWithDelegate:nil];
    StatusTool *tool = [StatusTool new];
    card.commandTool = tool;
    for (NSNumber *value in @[@0, @1, @2, @3, @255]) {
        uint8_t byte = value.unsignedCharValue;
        tool.body = [NSData dataWithBytes:&byte length:1];
        NSNumber *flag = [card readBackupStatus];
        expect(byte == 0 ? [flag isEqual:@NO] : byte == 2 ? [flag isEqual:@YES] : !flag, @"Only known V2 backup states are accepted");
        expect([card getPINStatus] == (byte < 2 ? 10 : byte == 2 ? OKNFC_PIN_UNSET : OKNFC_PIN_ERROR), @"Unknown PIN state fails closed");
    }
    for (NSUInteger size = 0; size <= 2; size += 2) {
        tool.body = [NSMutableData dataWithLength:size];
        expect(![card readBackupStatus] && [card getPINStatus] == OKNFC_PIN_ERROR, @"Require exactly one status byte");
    }
    tool.body = [NSMutableData dataWithLength:1];
    tool.sw2 = 1;
    expect(![card readBackupStatus] && [card getPINStatus] == OKNFC_PIN_ERROR, @"Reject unsuccessful status words");
    tool.sw2 = 0;
    tool.error = [NSError errorWithDomain:NFCErrorDomain code:100 userInfo:nil];
    expect(![card readBackupStatus] && [card getPINStatus] == OKNFC_PIN_ERROR, @"Transport failure is not an empty card");
}

// Use the real PIN dispatchers and card operations, with deterministic transport.
@interface PinTool : OKLiteCommandTool
@property (nonatomic) uint16_t word;
@property (nonatomic, copy) NSString *parsed;
@property (nonatomic, strong) NSError *error;
@property (nonatomic, copy) dispatch_block_t onPin;
@property (nonatomic) NSUInteger pins;
@property (nonatomic) NSUInteger wipes;
@property (nonatomic) NSUInteger retryReads;
@property (nonatomic, strong) NSData *retryBody;
@property (nonatomic) uint8_t retrySW2;
@end
@implementation PinTool
- (void)sendCommandWithAPDU:(NFCISO7816APDU *)apdu modal:(OKLiteCommandModal *)modal
          completionHandler:(void (^)(NSData *, uint8_t, uint8_t, NSError *, NSString *))completion {
    if (modal.command == OKLiteCommandPinRTL) {
        ++self.retryReads;
        completion(self.retryBody, 0x90, self.retrySW2, nil, nil);
        return;
    }
    expect(modal.parseResp, @"PIN and wipe commands require protected responses");
    if (modal.command == OKLiteCommandWipeCard) {
        ++self.wipes;
    } else {
        expect(modal.command == OKLiteCommandVerifyPIN || modal.command == OKLiteCommandChangePIN, @"Expected a PIN operation");
        ++self.pins;
        if (self.onPin) self.onPin();
    }
    completion([NSData data], self.word >> 8, self.word & 0xff, self.error, self.parsed);
}
@end

// Exercise the actual V2 write policy with deterministic command outcomes.
@interface BackupCard : OKLiteV2
@property (nonatomic) BOOL occupied;
@property (nonatomic) BOOL setupFailed;
@property (nonatomic) BOOL writeFailed;
@property (nonatomic) BOOL wrongPin;
@property (nonatomic) NSUInteger setups;
@property (nonatomic) NSUInteger verifies;
@property (nonatomic) NSUInteger writes;
@end
@implementation BackupCard
- (BOOL)verifyCert { return YES; }
- (NSNumber *)readBackupStatus { return @(self.occupied); }
- (BOOL)syncLiteInfo { return YES; }
- (BOOL)selectNFCAppWith:(OKLiteCommand)command { return YES; }
- (BOOL)openSecureChannel { return YES; }
- (BOOL)setPin:(NSString *)pin { ++self.setups; return !self.setupFailed; }
- (BOOL)setMnc:(NSString *)input { ++self.writes; return !self.writeFailed; }
- (NSString *)getMnc { return self.occupied ? @"synthetic-result" : nil; }
- (OKNFCLitePINVerifyResult)verifyPin:(NSString *)pin {
    if ([self.commandTool isKindOfClass:PinTool.class]) return [super verifyPin:pin];
    ++self.verifies;
    return self.wrongPin ? OKNFCLitePINVerifyResultNotMatch : OKNFCLitePINVerifyResultPass;
}
@end

@interface PinCardV1 : OKLiteV1
@end
@implementation PinCardV1
- (BOOL)syncLiteInfo { return YES; }
- (BOOL)selectNFCAppWith:(OKLiteCommand)command { return YES; }
- (BOOL)openSecureChannel { return YES; }
- (BOOL)verifyCert { return YES; }
- (BOOL)setMnc:(NSString *)input { return YES; }
- (NSString *)getMnc { return @"synthetic-result"; }
@end

static void checkInterruptedVerification(Class cardClass, NSInteger code) {
    TestManager *manager = [TestManager new];
    OKLiteV1 *card = [[cardClass alloc] initWithDelegate:manager];
    card.SN = @"fixture-card";
    card.status = OKNFCLiteStatusActivated;
    manager.card = card;
    PinTool *tool = [PinTool new];
    tool.error = [NSError errorWithDomain:NFCErrorDomain code:code userInfo:nil];
    card.commandTool = tool;
    __weak TestManager *weakManager = manager;
    tool.onPin = ^{ invalidate(weakManager, weakManager.session, code); };
    __block NSUInteger replies = 0;
    [manager setMnemonic:@"ab" withPin:@"000000" overwrite:YES expectedSerial:card.SN
                complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++replies;
        expect(!lite && status == OKNFCLiteSetMncStatusError,
               @"An interrupted overwrite reports connection failure without an activated snapshot");
    }];
    [manager nfcSessionComplete:manager.session];
    invalidate(manager, manager.session, code);
    expect(replies == 1 && tool.pins == 1 && !tool.wipes, @"Dispatched verification settles once without retry");
}

static void checkPinCommands(OKLiteV1 *card, uint16_t word, NSString *parsed, NSError *error,
                             OKNFCLiteSetMncStatus write, OKNFCLiteGetMncStatus read, OKNFCLiteChangePinStatus change) {
    PinTool *tool = [PinTool new];
    tool.word = word;
    tool.parsed = parsed;
    tool.error = error;
    card.commandTool = tool;
    card.SN = @"fixture-card";
    card.status = OKNFCLiteStatusActivated;
    card.pinRTL = 10;
    [card setValue:@YES forKey:@"certVerified"];
    __block NSUInteger replies = 0;
    [card setMnemonic:@"ab" withPin:@"000000" overwrite:YES complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++replies;
        expect(status == write, @"Backup honors protected PIN status");
    }];
    if ([card isKindOfClass:BackupCard.class]) {
        BackupCard *backup = (BackupCard *)card;
        expect(!backup.setups && backup.writes == (write == OKNFCLiteSetMncStatusSuccess), @"Only a verified continuation writes");
        backup.occupied = YES;
    }
    [card getMnemonicWithPin:@"000000" complete:^(OKLiteV1 *lite, NSString *data, OKNFCLiteGetMncStatus status) {
        ++replies;
        expect(status == read && (data != nil) == (read == OKNFCLiteGetMncStatusSuccess), @"Restore honors protected PIN status");
    }];
    [card changePin:@"000000" to:@"111111" complete:^(OKLiteV1 *lite, OKNFCLiteChangePinStatus status) {
        ++replies;
        expect(status == change, @"PIN change honors protected PIN status");
    }];
    expect(replies == 3 && tool.pins == 3 && !tool.wipes && card.status == OKNFCLiteStatusActivated,
           @"PIN outcomes never wipe, mark fresh or trigger a second command");
    if (word == 0x63c7) expect(card.pinRTL == 7, @"Remaining PIN attempts preserved");
    if (write == OKNFCLiteSetMncStatusSuccess) {
        [card reset:^(OKLiteV1 *lite, BOOL success, NSError *failure) {
            ++replies;
            expect(success && !failure, @"Explicit reset still succeeds");
        }];
        expect(tool.wipes == 1 && replies == 4, @"Only explicit reset sends the wipe");
    }
}

static void checkLegacyChange(OKLiteV1 *card, NSData *body, uint8_t sw2, OKNFCLiteChangePinStatus expected) {
    PinTool *tool = [PinTool new];
    tool.word = 0x9b01;
    tool.retryBody = body;
    tool.retrySW2 = sw2;
    card.commandTool = tool;
    card.status = OKNFCLiteStatusActivated;
    card.pinRTL = 8;
    __block NSUInteger replies = 0;
    [card changePin:@"000000" to:@"111111" complete:^(OKLiteV1 *lite, OKNFCLiteChangePinStatus status) {
        ++replies;
        expect(status == expected, @"Only a valid V1 retry read can classify a legacy PIN failure");
        if (status != OKNFCLiteChangePinStatusError) {
            expect(lite.pinRTL == ((const uint8_t *)body.bytes)[0], @"Report the current retry count");
        }
    }];
    expect(replies == 1 && tool.pins == 1 && !tool.wipes && tool.retryReads == (card.version == OKNFCLiteVersionV1),
           @"No retry of the PIN command, wipe or V2 fallback");
}

static void checkProtectedPIN(void) {
    NSData *seven = [NSData dataWithBytes:"\x07" length:1];
    checkLegacyChange([[PinCardV1 alloc] initWithDelegate:nil], seven, 0, OKNFCLiteChangePinStatusPinNotMatch);
    checkLegacyChange([[PinCardV1 alloc] initWithDelegate:nil], [NSMutableData dataWithLength:1], 0, OKNFCLiteChangePinStatusLocked);
    checkLegacyChange([[PinCardV1 alloc] initWithDelegate:nil], seven, 1, OKNFCLiteChangePinStatusError);
    checkLegacyChange([[BackupCard alloc] initWithDelegate:nil], seven, 0, OKNFCLiteChangePinStatusError);
    for (NSData *invalid in @[[NSData data], [NSMutableData dataWithLength:2], [NSData dataWithBytes:"\x0b" length:1]]) {
        checkLegacyChange([[PinCardV1 alloc] initWithDelegate:nil], invalid, 0, OKNFCLiteChangePinStatusError);
    }
    for (Class cls in @[PinCardV1.class, BackupCard.class]) {
        for (NSNumber *word in @[@0x6983, @0x63c0]) {
            checkPinCommands([[cls alloc] initWithDelegate:nil], word.unsignedShortValue, nil, nil,
                OKNFCLiteSetMncStatusLocked, OKNFCLiteGetMncStatusLocked, OKNFCLiteChangePinStatusLocked);
        }
        for (NSNumber *word in @[@0x9001, @0x6f00, @0x6982, @0x63cf, @0x6307]) {
            checkPinCommands([[cls alloc] initWithDelegate:nil], word.unsignedShortValue, @"", nil,
                OKNFCLiteSetMncStatusError, OKNFCLiteGetMncStatusError, OKNFCLiteChangePinStatusError);
        }
        checkPinCommands([[cls alloc] initWithDelegate:nil], 0x9000, nil, nil,
            OKNFCLiteSetMncStatusError, OKNFCLiteGetMncStatusError, OKNFCLiteChangePinStatusError);
        checkPinCommands([[cls alloc] initWithDelegate:nil], 0x9000, @"", [NSError errorWithDomain:NFCErrorDomain code:1 userInfo:nil],
            OKNFCLiteSetMncStatusError, OKNFCLiteGetMncStatusError, OKNFCLiteChangePinStatusError);
        checkPinCommands([[cls alloc] initWithDelegate:nil], 0x9000, @"", nil,
            OKNFCLiteSetMncStatusSuccess, OKNFCLiteGetMncStatusSuccess, OKNFCLiteChangePinStatusSuccess);
        checkPinCommands([[cls alloc] initWithDelegate:nil], 0x63c7, nil, nil,
            OKNFCLiteSetMncStatusPinNotMatch, OKNFCLiteGetMncStatusPinNotMatch, OKNFCLiteChangePinStatusPinNotMatch);
    }
}

static void checkRefusedContinuation(BOOL fresh, NSNumber *backup, BOOL failRead, NSString *serial,
                                     OKNFCLiteSetMncStatus expected, BOOL initialized) {
    TestManager *manager = [TestManager new];
    FakeCard *card = [FakeCard new];
    card.version = OKNFCLiteVersionV2;
    card.SN = @"fixture-card";
    card.status = fresh ? OKNFCLiteStatusNewCard : OKNFCLiteStatusActivated;
    card.hasBackup = backup;
    card.failRead = failRead;
    manager.card = card;
    [manager setValue:card forKey:@"lite"];
    __block NSUInteger callbacks = 0;
    [manager setMnemonic:@"ab" withPin:@"p!N789" overwrite:YES expectedSerial:serial
               complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++callbacks;
        expect(status == expected, @"Continuation error must reflect the current card state");
        // The RN bridge maps Error with an activated card to 4001, Error without one to 2001.
        if (status == OKNFCLiteSetMncStatusError) {
            expect(initialized ? lite == card && lite.status == OKNFCLiteStatusActivated : lite == nil,
                   @"Only confirmed occupied cards may report AlreadyInitialized");
        }
    }];
    [manager nfcSessionComplete:[manager valueForKey:@"session"]];
    expect(callbacks == 1 && manager.ends == 1 && !card.writes, @"Refusal ends once before write dispatch");
    if (!serial) expect(card.reads == 1, @"Omitted identity must use a fresh read");
}

static void checkInterruptedBackup(void) {
    checkRefusedContinuation(NO, @YES, NO, nil, OKNFCLiteSetMncStatusError, YES);
    checkRefusedContinuation(NO, @NO, NO, nil, OKNFCLiteSetMncStatusSNNotMatch, NO);
    checkRefusedContinuation(YES, @NO, NO, nil, OKNFCLiteSetMncStatusError, NO);
    checkRefusedContinuation(YES, @YES, NO, nil, OKNFCLiteSetMncStatusError, NO);
    checkRefusedContinuation(NO, nil, NO, nil, OKNFCLiteSetMncStatusError, NO);
    checkRefusedContinuation(NO, @YES, YES, nil, OKNFCLiteSetMncStatusError, NO);
    checkRefusedContinuation(NO, @YES, NO, @"", OKNFCLiteSetMncStatusSNNotMatch, NO);
    checkRefusedContinuation(NO, @YES, NO, @"other", OKNFCLiteSetMncStatusSNNotMatch, NO);

    __block NSUInteger callbacks = 0;
    BackupCard *card = [[BackupCard alloc] initWithDelegate:nil];
    card.status = OKNFCLiteStatusNewCard;
    card.writeFailed = YES;
    [card setMnemonic:@"ab" withPin:@"p!N789" overwrite:NO complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++callbacks;
        expect(!lite && status == OKNFCLiteSetMncStatusError, @"Lost response cannot return a stale empty card");
    }];
    expect(callbacks == 1 && card.setups == 1 && card.writes == 1, @"No automatic mutation retry");
}

static void checkV2Backup(BOOL fresh, BOOL occupied, BOOL overwrite, BOOL setupFailed, BOOL wrongPin) {
    BackupCard *card = [[BackupCard alloc] initWithDelegate:nil];
    card.SN = @"fixture-card";
    card.pinRTL = 10;
    card.status = fresh ? OKNFCLiteStatusNewCard : OKNFCLiteStatusActivated;
    card.occupied = occupied;
    card.setupFailed = setupFailed;
    card.wrongPin = wrongPin;
    __block NSUInteger callbacks = 0;
    __block OKNFCLiteSetMncStatus result = OKNFCLiteSetMncStatusError;
    [card setMnemonic:@"ab" withPin:@"p!N789" overwrite:overwrite complete:^(OKLiteV1 *lite, OKNFCLiteSetMncStatus status) {
        ++callbacks;
        result = status;
    }];
    BOOL allowed = !occupied && fresh != overwrite;
    BOOL verify = allowed && !setupFailed;
    BOOL write = verify && !wrongPin;
    expect(card.setups == (allowed && fresh), @"Only a confirmed empty new card may set PIN");
    expect(card.verifies == verify && card.writes == write, @"V2 verifies once before writing and stops on failure");
    if (write) expect(card.hasBackup.boolValue && card.status == OKNFCLiteStatusActivated, @"Success returns the new state");
    if (wrongPin) expect(result == OKNFCLiteSetMncStatusPinNotMatch, @"Existing PIN failure retains retry semantics");
    expect(callbacks == 1 && (result == OKNFCLiteSetMncStatusSuccess) == write, @"V2 backup reports one result");
    if (occupied && !fresh && overwrite) {
        [card getMnemonicWithPin:@"p!N789" complete:^(OKLiteV1 *lite, NSString *data, OKNFCLiteGetMncStatus status) {
            ++callbacks;
            expect(status == OKNFCLiteGetMncStatusSuccess && [data isEqualToString:@"synthetic-result"],
                   @"Refused overwrite leaves import available");
        }];
        expect(callbacks == 2 && card.verifies == 1 && !card.setups && !card.writes,
               @"Only import may verify the existing backup");
    }
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        messages = [NSMutableArray array];
        for (NSNumber *code in @[@201, @202, @203, @200, @6, @999]) {
            checkInvalidation(code.integerValue, code.integerValue == 200 || code.integerValue == 6);
            checkBackupSession(NO, code.integerValue);
            checkBackupSession(YES, code.integerValue);
        }
        for (Class cardClass in @[PinCardV1.class, BackupCard.class]) {
            checkInterruptedVerification(cardClass, 200);
            checkInterruptedVerification(cardClass, 201);
        }
        checkDeferredReset(YES);
        checkDeferredReset(NO);
        checkReadOrdering(YES);
        checkReadOrdering(NO);
        checkBackupOrdering(YES, 200);
        checkBackupOrdering(YES, 201);
        checkBackupOrdering(NO, 200);
        checkBackupOrdering(NO, 201);
        for (Class cardClass in @[[OKLiteV1 class], [OKLiteV2 class]]) {
            checkCardInfo(cardClass, OKNFCLiteStatusNewCard, YES);
            checkCardInfo(cardClass, OKNFCLiteStatusActivated, NO);
        }
        for (NSNumber *v2 in @[@NO, @YES]) {
            checkPinIdentity(v2.boolValue, @"verified-card", @"verified-card", NO, NO);
            checkPinIdentity(v2.boolValue, @"verified-card", @"other-card", NO, NO);
            checkPinIdentity(v2.boolValue, @"verified-card", @"", NO, NO);
            checkPinIdentity(v2.boolValue, @"", @"", NO, NO);
            checkPinIdentity(v2.boolValue, @"", @"verified-card", NO, NO);
            checkPinIdentity(v2.boolValue, @"verified-card", @"verified-card", YES, NO);
            checkPinIdentity(v2.boolValue, nil, @"other-card", NO, NO);
            checkPinIdentity(v2.boolValue, @"verified-card", @"verified-card", NO, YES);
        }
        checkProtectedPIN();
        checkV2Status();
        checkInterruptedBackup();
        for (NSNumber *fresh in @[@NO, @YES])
            for (NSNumber *occupied in @[@NO, @YES])
                for (NSNumber *overwrite in @[@NO, @YES])
                    checkV2Backup(fresh.boolValue, occupied.boolValue, overwrite.boolValue, NO, NO);
        checkV2Backup(YES, NO, NO, YES, NO);
        checkV2Backup(NO, NO, YES, NO, YES);
        NSString *nul = [NSString stringWithCharacters:(unichar[]){'1', 0} length:2];
        for (NSNumber *v2 in @[@NO, @YES]) {
            NSUInteger maxDigits = (v2.boolValue ? 65511 : 65535) * 2;
            for (NSNumber *overwrite in @[@NO, @YES]) {
                checkInput(nil, v2.boolValue, overwrite.boolValue, NO, NO);
                for (NSString *input in @[@"", @"g", @"12g", @"0x1", @" 1", @"+1", @"1\n", @"１２", nul])
                    checkInput(input, v2.boolValue, overwrite.boolValue, NO, NO);
                NSString *oversized = [@"" stringByPaddingToLength:maxDigits + 1 withString:@"a" startingAtIndex:0];
                checkInput(oversized, v2.boolValue, overwrite.boolValue, NO, v2.boolValue);
                for (NSString *input in @[@"1", @"AbC", @"12", @"12345678901234567890123456789012345678900000001",
                    [@"" stringByPaddingToLength:maxDigits - 1 withString:@"a" startingAtIndex:0],
                    [@"" stringByPaddingToLength:maxDigits withString:@"a" startingAtIndex:0]])
                    checkInput(input, v2.boolValue, overwrite.boolValue, YES, YES);
            }
        }
        checkInput(@"PRIVATE-SEED-CERT-KEY\n/path/user@host", YES, YES, NO, NO);
        loggerThrows = YES;
        checkInput(@"PRIVATE-INVALID", YES, YES, NO, NO);
        checkInput(@"12345678901234567890123456789012345678900000001", YES, NO, YES, YES);
        loggerThrows = NO;

        NSString *sourceId = [NSString stringWithUTF8String:(const char *)GPChannelSDKCoreVersionString];
        expect([sourceId rangeOfString:@"^source-v1:[0-9a-f]{64}$" options:NSRegularExpressionSearch].location != NSNotFound, @"Build identity comes from linked native core symbol");
        NSMutableString *displayedSourceId = [sourceId mutableCopy];
        for (NSUInteger offset = 66; offset > 10; offset -= 8) [displayedSourceId insertString:@"-" atIndex:offset];
        NSMutableArray<NSString *> *capturedBuilds = [NSMutableArray arrayWithObject:sourceId];
        NSString *backup = @"12345678901234567890123456789012345678900000001";
        NSArray *cases = @[@[@NO, backup, @0], @[@NO, @"PRIVATE-KEY-SEED\n/path/user@host", @3], @[@YES, backup, @6]];
        for (NSArray *test in cases) {
            [messages removeAllObjects];
            BOOL safe = [test[0] boolValue];
            NFCISO7816APDU *apdu = [OKNFCBridge buildAPDUWith_cla:0x80 ins:0x3b p1:0 p2:0 data:test[1] encrypt:safe];
            NSInteger code = [test[2] integerValue];
            expect((apdu != nil) == (code == 0), @"Actual SDK build result is preserved");
            NSString *expected = [NSString stringWithFormat:@"stage=command_build nativeSourceId=%@ safe=%d sdkReturnCode=%ld outputPresent=%d", displayedSourceId, safe, (long)code, code == 0];
            expect([messages isEqualToArray:@[expected]], @"Actual bridge/LCLogger path contains only exact build metadata");
            [capturedBuilds addObjectsFromArray:messages];
            loggerThrows = YES;
            apdu = [OKNFCBridge buildAPDUWith_cla:0x80 ins:0x3b p1:0 p2:0 data:test[1] encrypt:safe];
            expect((apdu != nil) == (code == 0), @"Logger exception must preserve actual SDK result");
            loggerThrows = NO;
        }
        if (argc == 2) {
            NSString *path = [NSString stringWithUTF8String:argv[1]];
            expect([[capturedBuilds componentsJoinedByString:@"\n"] writeToFile:path atomically:YES encoding:NSUTF8StringEncoding error:NULL], @"Captured bridge metadata reaches the real logger regression");
        }
        printf("ManagerInput: %lu assertions passed\n", (unsigned long)assertions);
    }
}
