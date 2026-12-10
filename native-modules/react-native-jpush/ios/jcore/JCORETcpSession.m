#import "JCORETcpSession.h"
#import "JCOREConfiguration.h"
#import "JCORESisResolver.h"
#if __has_include("JPUSHService.h")
#import "JPUSHService.h"
#else
#import "../include/JPUSHService.h"
#endif
#import <Network/Network.h>
#if __has_include(<UIKit/UIKit.h>)
#import <UIKit/UIKit.h>
#endif

NSString *const kJPFNetworkIsConnectingNotification = @"kJPFNetworkIsConnectingNotification";
NSString *const kJPFNetworkDidSetupNotification = @"kJPFNetworkDidSetupNotification";
NSString *const kJPFNetworkDidCloseNotification = @"kJPFNetworkDidCloseNotification";
NSString *const kJPFNetworkDidRegisterNotification = @"kJPFNetworkDidRegisterNotification";
NSString *const kJPFNetworkFailedRegisterNotification = @"kJPFNetworkFailedRegisterNotification";
NSString *const kJPFNetworkDidLoginNotification = @"kJPFNetworkDidLoginNotification";
NSString *const kJPFNetworkDidReceiveMessageNotification = @"kJPFNetworkDidReceiveMessageNotification";
NSString *const kJPFServiceErrorNotification = @"kJPFServiceErrorNotification";

@interface JCOREQueuedWireRequest : NSObject
@property (nonatomic, assign) uint8_t command;
@property (nonatomic, assign) uint8_t version;
@property (nonatomic, assign) NSUInteger policyGeneration;
@property (nonatomic, strong) NSData *bodyData;
@property (nonatomic, copy, nullable) NSData *(^buildBody)(void);
@property (nonatomic, copy, nullable) JCORETcpResponseHandler completion;
@end

@implementation JCOREQueuedWireRequest
@end

@interface JCOREInFlightRequest : NSObject
@property (nonatomic, assign) uint16_t requestId;
@property (nonatomic, assign) uint8_t command;
@property (nonatomic, assign) uint8_t version;
@property (nonatomic, strong) NSData *packetData;
@property (nonatomic, copy, nullable) JCORETcpResponseHandler completion;
@property (nonatomic, strong, nullable) dispatch_source_t resendTimer;
@property (nonatomic, strong, nullable) dispatch_source_t timeoutTimer;
- (void)cancelTimers;
@end

@implementation JCOREInFlightRequest
- (void)cancelTimers {
    if (_resendTimer != nil) {
        dispatch_source_cancel(_resendTimer);
        _resendTimer = nil;
    }
    if (_timeoutTimer != nil) {
        dispatch_source_cancel(_timeoutTimer);
        _timeoutTimer = nil;
    }
}
@end

@interface JCORETcpSession () {
    dispatch_queue_t _sessionQueue;
    nw_connection_t _connection;
    nw_connection_t _receiptDrainConnection;
    dispatch_group_t _pendingReceipts;
    nw_path_monitor_t _pathMonitor;
    dispatch_source_t _heartbeatTimer;
    dispatch_source_t _connectTimeoutTimer;
    dispatch_source_t _reconnectTimer;
    NSMutableData *_receiveBuffer;
    NSMutableDictionary<NSNumber *, JCOREInFlightRequest *> *_inFlightRequests;
    NSMutableArray<JCOREQueuedWireRequest *> *_queuedRequests;
    NSArray<JCORESisEndpoint *> *_candidateEndpoints;
    NSUInteger _currentEndpointIndex;
    NSUInteger _reconnectAttempt;
    uint32_t _sessionId;
    uint16_t _serverVersion;
    uint32_t _serverTimestamp;
    BOOL _connecting;
    BOOL _connected;
    BOOL _loggedIn;
    BOOL _notifiedConnected;
    BOOL _pushResumeInFlight;
    NSString *_loggedInAppKey;
    BOOL _userDisconnected;
    BOOL _isInBackground;
    BOOL _initialized;
    NSUInteger _policyGeneration;
    NSUInteger _attemptGeneration;
    NSString *_inFlightDeviceTokenHex;
    NSString *_inFlightVoipTokenHex;
    NSUInteger _deviceTokenReportGeneration;
    NSUInteger _voipTokenReportGeneration;
    NSString *_lastReportedDeviceTokenKey;
    NSString *_lastReportedVoipTokenKey;
}
@end

@implementation JCORETcpSession

+ (instancetype)shared {
    static JCORETcpSession *instance = nil;
    static dispatch_once_t onceToken;
    dispatch_once(&onceToken, ^{
        instance = [[JCORETcpSession alloc] init];
    });
    return instance;
}

- (instancetype)init {
    self = [super init];
    if (self) {
        _sessionQueue = dispatch_queue_create("cn.jiguang.jcore.tcp.session", DISPATCH_QUEUE_SERIAL);
        _receiveBuffer = [NSMutableData data];
        _inFlightRequests = [NSMutableDictionary dictionary];
        _queuedRequests = [NSMutableArray array];
        [[NSNotificationCenter defaultCenter] addObserver:self selector:@selector(policyDidChange:) name:JCOREPolicyDidChangeNotification object:nil];
        [self setupNetworkAndLifecycleMonitors];
    }
    return self;
}

- (BOOL)ownsCurrentPolicy {
    return [[JCOREConfiguration shared] allowsPolicyGeneration:_policyGeneration];
}

- (void)failQueuedRequestsLocked {
    NSArray<JCOREQueuedWireRequest *> *snapshot = [_queuedRequests copy];
    [_queuedRequests removeAllObjects];
    NSError *error = [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002
                                    userInfo:@{NSLocalizedDescriptionKey: @"Request cancelled"}];
    for (JCOREQueuedWireRequest *request in snapshot) {
        if (request.completion) { request.completion(nil, error); }
    }
}

- (void)discardQueuedRequestsOutsideGenerationLocked:(NSUInteger)generation {
    NSArray<JCOREQueuedWireRequest *> *snapshot = [_queuedRequests copy];
    [_queuedRequests removeAllObjects];
    for (JCOREQueuedWireRequest *request in snapshot) {
        if (request.policyGeneration == generation) { [_queuedRequests addObject:request]; }
        else if (request.completion) {
            request.completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002 userInfo:nil]);
        }
    }
}

- (void)policyDidChange:(NSNotification *)notification {
    NSUInteger generation = [notification.userInfo[@"generation"] unsignedIntegerValue];
    dispatch_async(_sessionQueue, ^{
        JCOREConfiguration *config = [JCOREConfiguration shared];
        if (generation != config.policyGeneration ||
            (config.policyAllowsPush && self->_policyGeneration == generation)) { return; }
        self->_attemptGeneration++;
        self->_notifiedConnected = NO;
        self->_lastReportedDeviceTokenKey = nil;
        self->_lastReportedVoipTokenKey = nil;
        self->_inFlightDeviceTokenHex = nil;
        self->_inFlightVoipTokenHex = nil;
        [self finishReceiptDrainLockedForConnection:self->_receiptDrainConnection];
        [self cancelReconnectTimerLocked];
        if (config.policyAllowsPush) {
            [self discardQueuedRequestsOutsideGenerationLocked:generation];
        } else {
            [self failQueuedRequestsLocked];
        }
        // Stop control is the final write on the old connection; all content is already gated.
        if (generation == config.policyGeneration && config.collectionAuthorized && config.pushStopped &&
            [self->_loggedInAppKey isEqualToString:config.appKey] &&
            self->_connected && self->_loggedIn && self->_connection != nil) {
            nw_connection_t connection = self->_connection;
            NSData *packet = [JCOREWireProtocol encodeFrameWithCommand:JCOREWireCommandPushCtrl version:1
                requestId:[config nextRequestId] sessionId:self->_sessionId uid:config.uid
                bodyData:[JCOREWireProtocol buildPushControlPayloadWithStopped:YES]];
            if (generation != config.policyGeneration || !config.collectionAuthorized || !config.pushStopped) {
                self->_connecting = NO;
                [self tearDownConnectionLocked];
                return;
            }
            dispatch_data_t data = dispatch_data_create(packet.bytes, packet.length, self->_sessionQueue, DISPATCH_DATA_DESTRUCTOR_DEFAULT);
            nw_connection_send(connection, data, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
                (void)error;
                if (self->_connection == connection) {
                    self->_connecting = NO;
                    [self tearDownConnectionLocked];
                }
            });
            [self stopHeartbeatLocked];
            [self failAllInFlightRequestsLockedWithError:[NSError errorWithDomain:@"cn.jiguang.jpush" code:6002 userInfo:nil]];
            return;
        }
        self->_connecting = NO;
        [self tearDownConnectionLocked];
        if (generation == config.policyGeneration && config.policyAllowsPush && self->_initialized && !self->_userDisconnected) {
            [self startLockedForceReconnect:NO];
        }
    });
}

- (void)setupNetworkAndLifecycleMonitors {
    nw_path_monitor_t monitor = nw_path_monitor_create();
    if (monitor != nil) {
        _pathMonitor = monitor;
        nw_path_monitor_set_queue(monitor, _sessionQueue);
        __weak typeof(self) weakSelf = self;
        nw_path_monitor_set_update_handler(monitor, ^(nw_path_t path) {
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf) {
                return;
            }
            if (nw_path_get_status(path) == nw_path_status_satisfied) {
                if (!strongSelf->_userDisconnected &&
                    !strongSelf->_connected &&
                    !strongSelf->_connecting &&
                    [JCOREConfiguration shared].appKey.length > 0 &&
                    [JCOREConfiguration shared].policyAllowsPush) {
                    strongSelf->_reconnectAttempt = 0;
                    [strongSelf startLockedForceReconnect:NO];
                }
            }
        });
        nw_path_monitor_start(monitor);
    }

#if __has_include(<UIKit/UIKit.h>)
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handleAppWillEnterForeground:)
                                                 name:UIApplicationWillEnterForegroundNotification
                                               object:nil];
    [[NSNotificationCenter defaultCenter] addObserver:self
                                             selector:@selector(handleAppDidEnterBackground:)
                                                 name:UIApplicationDidEnterBackgroundNotification
                                               object:nil];
#endif
}

- (void)handleAppDidEnterBackground:(NSNotification *)note {
    (void)note;
    dispatch_async(_sessionQueue, ^{
        // Keep periodic heartbeat and backoff reconnect timers paused while iOS
        // is in the background, including if an in-flight login finishes or a
        // socket drops during a background execution window.
        self->_isInBackground = YES;
        [self stopHeartbeatLocked];
        [self cancelReconnectTimerLocked];
    });
}

- (void)handleAppWillEnterForeground:(NSNotification *)note {
    (void)note;
    dispatch_async(_sessionQueue, ^{
        self->_isInBackground = NO;
        if (self->_userDisconnected || ![JCOREConfiguration shared].policyAllowsPush) {
            return;
        }
        if (!self->_connected && !self->_connecting) {
            self->_reconnectAttempt = 0;
            [self startLockedForceReconnect:NO];
        } else if (self->_connected && self->_loggedIn) {
            [self startHeartbeatLocked];
            [self sendHeartbeatProbeLocked];
        }
    });
}

- (void)postDisconnectIfNeededLocked {
    if (!_notifiedConnected) {
        return;
    }
    _notifiedConnected = NO;
    [self postNotificationOnMain:kJPFNetworkDidCloseNotification userInfo:nil];
}

- (NSString *)tokenBindingKeyForTokenHex:(NSString *)tokenHex
                                  config:(JCOREConfiguration *)config {
    return [NSString stringWithFormat:@"%lu|%@|%llu|%@|%d|%@",
            (unsigned long)_policyGeneration,
            config.appKey ?: @"",
            config.uid,
            config.registrationID ?: @"",
            config.isProduction ? 1 : 0,
            tokenHex ?: @""];
}

- (BOOL)isConnected {
    return _connected;
}

- (BOOL)isLoggedIn {
    return _loggedIn;
}

- (uint32_t)sessionId {
    return _sessionId;
}

- (uint16_t)serverVersion {
    return _serverVersion;
}

- (uint32_t)serverTimestamp {
    return _serverTimestamp;
}

- (NSUInteger)reconnectAttemptCount {
    return _reconnectAttempt;
}

- (void)setCustomConnectHost:(NSString *)host
                        port:(uint16_t)port
                      useSSL:(BOOL)useSSL {
    [[JCOREConfiguration shared] setCustomConnectHost:host port:port useSSL:useSSL];
}

- (void)postNotificationOnMain:(NSString *)name userInfo:(nullable NSDictionary *)userInfo {
    NSUInteger generation = [name isEqualToString:kJPFNetworkDidReceiveMessageNotification]
        ? _policyGeneration : [JCOREConfiguration shared].policyGeneration;
    dispatch_async(dispatch_get_main_queue(), ^{
        if ([name isEqualToString:kJPFNetworkDidReceiveMessageNotification] &&
            ![[JCOREConfiguration shared] allowsPolicyGeneration:generation]) { return; }
        NSDictionary *notificationInfo = userInfo;
        if ([name isEqualToString:kJPFNetworkDidReceiveMessageNotification]) {
            NSMutableDictionary *info = [NSMutableDictionary dictionaryWithDictionary:userInfo ?: @{}];
            info[@"_j_InternalPolicyGeneration"] = @(generation);
            notificationInfo = info;
        }
        [[NSNotificationCenter defaultCenter] postNotificationName:name object:userInfo userInfo:notificationInfo];
    });
}

- (void)startIfNeeded {
    dispatch_async(_sessionQueue, ^{
        self->_initialized = YES;
        self->_userDisconnected = NO;
        [self startLockedForceReconnect:NO];
    });
}

- (void)reconnect {
    dispatch_async(_sessionQueue, ^{
        self->_initialized = YES;
        self->_userDisconnected = NO;
        self->_reconnectAttempt = 0;
        [self startLockedForceReconnect:YES];
    });
}

- (void)startLockedForceReconnect:(BOOL)forceReconnect {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *appKey = config.appKey;
    if (!_initialized || appKey.length == 0 || !config.policyAllowsPush) {
        return;
    }
    [self cancelReconnectTimerLocked];
    if (forceReconnect) {
        [self tearDownConnectionLocked];
        _connecting = NO;
    }
    if (_connected || _connecting) {
        return;
    }
    _connecting = YES;
    _policyGeneration = config.policyGeneration;
    [self discardQueuedRequestsOutsideGenerationLocked:_policyGeneration];
    NSUInteger attemptGeneration = ++_attemptGeneration;
    _inFlightDeviceTokenHex = nil;
    _inFlightVoipTokenHex = nil;
    [self postNotificationOnMain:kJPFNetworkIsConnectingNotification userInfo:nil];

    [[JCORESisResolver shared] resolveEndpointsWithResponse:^(NSArray<JCORESisEndpoint *> *endpoints,
                                                               NSDictionary *response, NSString *udpServer, BOOL customSis) {
        dispatch_async(self->_sessionQueue, ^{
            if (attemptGeneration != self->_attemptGeneration || ![self ownsCurrentPolicy]) return;
            if (self->_userDisconnected) {
                self->_connecting = NO;
                return;
            }
            BOOL accepted = [appKey isEqualToString:config.appKey];
            if (accepted && response != nil && endpoints.count > 0) {
                accepted = [config commitSisDictionary:response
                                              addresses:[endpoints valueForKey:@"addressString"]
                                              udpServer:udpServer
                                              customSis:customSis
                                                 appKey:appKey
                                       policyGeneration:self->_policyGeneration];
            }
            if (!accepted) {
                self->_connecting = NO;
                if ([self ownsCurrentPolicy]) [self startLockedForceReconnect:NO];
                return;
            }
            if (endpoints.count == 0) {
                self->_connecting = NO;
                [self scheduleReconnectLocked];
                return;
            }
            self->_candidateEndpoints = [endpoints copy];
            self->_currentEndpointIndex = 0;
            [self connectToCurrentCandidateLocked];
        });
    }];
}

- (void)connectToCurrentCandidateLocked {
    if (_currentEndpointIndex >= _candidateEndpoints.count) {
        _connecting = NO;
        [self tearDownConnectionLocked];
        [self scheduleReconnectLocked];
        return;
    }
    JCORESisEndpoint *endpoint = _candidateEndpoints[_currentEndpointIndex];
    [self connectToEndpoint:endpoint];
}

- (void)advanceToNextCandidateAfterFailureOfEndpoint:(JCORESisEndpoint *)failedEndpoint {
    if (failedEndpoint.host.length > 0 && failedEndpoint.port > 0) {
        NSString *ipPort = [NSString stringWithFormat:@"%@:%u", failedEndpoint.host, failedEndpoint.port];
        [[JCOREConfiguration shared] addFailedIp:ipPort];
    }
    [self tearDownConnectionLocked];

    _currentEndpointIndex++;
    if (_currentEndpointIndex < _candidateEndpoints.count) {
        _connecting = YES;
        [self connectToCurrentCandidateLocked];
    } else {
        _connecting = NO;
        [self scheduleReconnectLocked];
    }
}

- (void)connectToEndpoint:(JCORESisEndpoint *)endpoint {
    [self tearDownConnectionLocked];
    _connecting = YES;

    const char *hostStr = endpoint.host.UTF8String;
    NSString *portString = [NSString stringWithFormat:@"%u", endpoint.port];
    const char *portStr = portString.UTF8String;
    if (hostStr == NULL || portStr == NULL) {
        [self advanceToNextCandidateAfterFailureOfEndpoint:endpoint];
        return;
    }

    nw_endpoint_t nwEndpoint = nw_endpoint_create_host(hostStr, portStr);
    nw_parameters_configure_protocol_block_t tlsConfig = endpoint.useSSL
        ? NW_PARAMETERS_DEFAULT_CONFIGURATION
        : NW_PARAMETERS_DISABLE_PROTOCOL;
    nw_parameters_t parameters = nw_parameters_create_secure_tcp(tlsConfig, NW_PARAMETERS_DEFAULT_CONFIGURATION);
    nw_connection_t connection = nw_connection_create(nwEndpoint, parameters);
    _connection = connection;
    _pendingReceipts = dispatch_group_create();
    nw_connection_set_queue(connection, _sessionQueue);

    [self startConnectTimeoutTimerLockedForConnection:connection endpoint:endpoint];

    __weak typeof(self) weakSelf = self;
    nw_connection_set_state_changed_handler(connection, ^(nw_connection_state_t state, nw_error_t error) {
        (void)error;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != connection || ![strongSelf ownsCurrentPolicy]) {
            return;
        }
        if (state == nw_connection_state_ready) {
            [strongSelf cancelConnectTimeoutTimerLocked];
            strongSelf->_connecting = NO;
            strongSelf->_connected = YES;
            [strongSelf postNotificationOnMain:kJPFNetworkDidSetupNotification userInfo:nil];
            [strongSelf receiveLoopForConnection:connection endpoint:endpoint];
            [strongSelf performHandshakeLocked];
        } else if (state == nw_connection_state_waiting || state == nw_connection_state_failed) {
            if (!strongSelf->_loggedIn) {
                [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:endpoint];
            } else {
                strongSelf->_connecting = NO;
                [strongSelf tearDownConnectionLocked];
                [strongSelf postDisconnectIfNeededLocked];
                if (!strongSelf->_userDisconnected && ![JCOREConfiguration shared].pushStopped && !strongSelf->_connecting) {
                    [strongSelf scheduleReconnectLocked];
                }
            }
        } else if (state == nw_connection_state_cancelled) {
            strongSelf->_connected = NO;
            strongSelf->_loggedIn = NO;
            strongSelf->_sessionId = 0;
            [strongSelf stopHeartbeatLocked];
            if (strongSelf->_inFlightRequests.count > 0) {
                NSError *closeErr = [NSError errorWithDomain:@"cn.jiguang.jpush"
                                                        code:6002
                                                    userInfo:@{NSLocalizedDescriptionKey: @"Connection closed"}];
                [strongSelf failAllInFlightRequestsLockedWithError:closeErr];
            }
            if (strongSelf->_connection == connection) {
                [strongSelf postDisconnectIfNeededLocked];
            }
        }
    });

    nw_connection_start(connection);
}

- (void)startConnectTimeoutTimerLockedForConnection:(nw_connection_t)connection
                                           endpoint:(JCORESisEndpoint *)endpoint {
    [self cancelConnectTimeoutTimerLocked];
    NSTimeInterval timeout = [JCOREConfiguration shared].connectTimeoutInterval;
    if (timeout <= 0) {
        timeout = (_candidateEndpoints.count > 1) ? 1.5 : 5.0;
    } else if (_candidateEndpoints.count > 1 && timeout > 1.5) {
        timeout = 1.5;
    }
    uint64_t timeoutNs = (uint64_t)(timeout * (double)NSEC_PER_SEC);
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _sessionQueue);
    dispatch_source_set_timer(timer,
                              dispatch_time(DISPATCH_TIME_NOW, (int64_t)timeoutNs),
                              DISPATCH_TIME_FOREVER,
                              (uint64_t)(0.05 * NSEC_PER_SEC));
    __weak typeof(self) weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != connection || strongSelf->_connected || ![strongSelf ownsCurrentPolicy]) {
            return;
        }
        [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:endpoint];
    });
    _connectTimeoutTimer = timer;
    dispatch_resume(timer);
}

- (void)cancelConnectTimeoutTimerLocked {
    if (_connectTimeoutTimer != nil) {
        dispatch_source_cancel(_connectTimeoutTimer);
        _connectTimeoutTimer = nil;
    }
}

- (void)scheduleReconnectLocked {
    [self cancelReconnectTimerLocked];
    if (_isInBackground || _userDisconnected || ![JCOREConfiguration shared].policyAllowsPush || [JCOREConfiguration shared].appKey.length == 0) {
        return;
    }
    NSTimeInterval base = [JCOREConfiguration shared].reconnectBaseInterval;
    if (base <= 0) {
        base = 3.0;
    }
    double multiplier = pow(2.0, (double)MIN(_reconnectAttempt, (NSUInteger)6));
    NSTimeInterval delay = MIN(base * multiplier, 120.0);
    _reconnectAttempt++;

    uint64_t delayNs = (uint64_t)(delay * (double)NSEC_PER_SEC);
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _sessionQueue);
    dispatch_source_set_timer(timer,
                              dispatch_time(DISPATCH_TIME_NOW, (int64_t)delayNs),
                              DISPATCH_TIME_FOREVER,
                              (uint64_t)(0.05 * NSEC_PER_SEC));
    __weak typeof(self) weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf) {
            return;
        }
        strongSelf->_reconnectTimer = nil;
        if (!strongSelf->_userDisconnected && !strongSelf->_connected && !strongSelf->_connecting) {
            [strongSelf startLockedForceReconnect:NO];
        }
    });
    _reconnectTimer = timer;
    dispatch_resume(timer);
}

- (void)cancelReconnectTimerLocked {
    if (_reconnectTimer != nil) {
        dispatch_source_cancel(_reconnectTimer);
        _reconnectTimer = nil;
    }
}

- (void)performHandshakeLocked {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    if (config.uid == 0 || config.password.length == 0 || config.registrationID.length == 0) {
        [self sendRegisterRequestLocked];
    } else {
        // Registered Device Fast-Login: skip Register (cmd=0) and send Login (cmd=1) directly
        [self sendLoginRequestLocked];
    }
}

- (void)sendRegisterRequestLocked {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *bundleId = [config bundleIdentifierString];
    NSData *regBody = [JCOREWireProtocol buildRegisterPayloadWithAppKey:config.appKey ?: @""
                                                                channel:config.channel
                                                           bundleIdHash:bundleId];
    nw_connection_t activeConnection = _connection;
    __weak typeof(self) weakSelf = self;
    [self sendRawCommandLocked:JCOREWireCommandRegister
                       version:30
                      bodyData:regBody
                    completion:^(JCOREWireFrame *responseFrame, NSError *error) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != activeConnection || ![strongSelf ownsCurrentPolicy]) {
            return;
        }
        JCORERegisterResponse *parsed = [JCOREWireProtocol parseRegisterResponse:responseFrame];
        if (error == nil && parsed != nil && parsed.statusCode == 0 && parsed.uid > 0 &&
            parsed.password.length > 0 && parsed.registrationID.length > 0) {
            if (![config commitRegistrationWithUid:parsed.uid password:parsed.password registrationID:parsed.registrationID
                                          deviceID:parsed.deviceID policyGeneration:strongSelf->_policyGeneration]) return;
            // Invalidate acknowledged token bindings whenever a registration is
            // committed so a replacement registration (even if the server reuses
            // the same UID) re-reports APNs and VoIP tokens on login.
            strongSelf->_lastReportedDeviceTokenKey = nil;
            strongSelf->_lastReportedVoipTokenKey = nil;
            strongSelf->_inFlightDeviceTokenHex = nil;
            strongSelf->_inFlightVoipTokenHex = nil;
            [JCOREConfiguration logInfo:[NSString stringWithFormat:@"TCP register success uid=%llu registrationId=%@",
                                         parsed.uid, parsed.registrationID]];
            [strongSelf postNotificationOnMain:kJPFNetworkDidRegisterNotification
                                      userInfo:@{
                                          @"registrationID": parsed.registrationID,
                                          @"uid": @(parsed.uid),
                                      }];
            [strongSelf sendLoginRequestLocked];
        } else {
            uint16_t errCode = parsed != nil ? parsed.statusCode : 1011;
            [JCOREConfiguration logWarn:[NSString stringWithFormat:@"TCP register failed code=%u", errCode]];
            [strongSelf postNotificationOnMain:kJPFNetworkFailedRegisterNotification
                                      userInfo:@{@"code": @(errCode)}];
            JCORESisEndpoint *currentEndpoint = (strongSelf->_currentEndpointIndex < strongSelf->_candidateEndpoints.count)
                ? strongSelf->_candidateEndpoints[strongSelf->_currentEndpointIndex]
                : nil;
            [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:currentEndpoint];
        }
    }];
}

- (void)sendLoginRequestLocked {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *loginAppKey = config.appKey ?: @"";
    NSData *loginBody = [JCOREWireProtocol buildLoginPayloadWithPassword:config.password ?: @""
                                                                  appKey:loginAppKey];
    nw_connection_t activeConnection = _connection;
    __weak typeof(self) weakSelf = self;
    [self sendRawCommandLocked:JCOREWireCommandLogin
                       version:27
                      bodyData:loginBody
                    completion:^(JCOREWireFrame *responseFrame, NSError *error) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != activeConnection || ![strongSelf ownsCurrentPolicy]) {
            return;
        }
        JCORESisEndpoint *currentEndpoint = (strongSelf->_currentEndpointIndex < strongSelf->_candidateEndpoints.count)
            ? strongSelf->_candidateEndpoints[strongSelf->_currentEndpointIndex]
            : nil;
        if (error != nil || responseFrame == nil) {
            [JCOREConfiguration logWarn:[NSString stringWithFormat:@"TCP login failed error=%@",
                                         error.localizedDescription ?: @"no_response"]];
            [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:currentEndpoint];
            return;
        }
        JCORELoginResponse *login = [JCOREWireProtocol parseLoginResponse:responseFrame];
        if (login != nil && login.statusCode == 108) {
            // Status 108: uid unregistered/invalid on server -> clear credentials and re-register immediately
            [JCOREConfiguration logWarn:@"TCP login rejected code=108, resetting registration and re-registering"];
            if ([config resetRegistrationForPolicyGeneration:strongSelf->_policyGeneration]) {
                strongSelf->_lastReportedDeviceTokenKey = nil;
                strongSelf->_lastReportedVoipTokenKey = nil;
                strongSelf->_inFlightDeviceTokenHex = nil;
                strongSelf->_inFlightVoipTokenHex = nil;
                [strongSelf sendRegisterRequestLocked];
            }
            return;
        }
        if (login != nil && login.statusCode == 1012) {
            // Status 1012: server requests SIS cache reset and re-resolution
            [JCOREConfiguration logWarn:@"TCP login rejected code=1012, resetting SIS cache"];
            [config resetSisCache];
            [strongSelf startLockedForceReconnect:YES];
            return;
        }
        if (login != nil && login.statusCode != 0) {
            [JCOREConfiguration logWarn:[NSString stringWithFormat:@"TCP login failed code=%u", login.statusCode]];
            [strongSelf postNotificationOnMain:kJPFServiceErrorNotification
                                      userInfo:@{@"code": @(login.statusCode)}];
            [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:currentEndpoint];
            return;
        }

        if (login != nil) {
            strongSelf->_sessionId = login.sessionId;
            strongSelf->_serverVersion = login.serverVersion;
            strongSelf->_serverTimestamp = login.serverTimestamp;
        }
        strongSelf->_loggedIn = YES;
        strongSelf->_loggedInAppKey = loginAppKey;
        strongSelf->_reconnectAttempt = 0;
        [config clearFailedIps];
        [JCOREConfiguration logInfo:[NSString stringWithFormat:@"TCP login success uid=%llu sid=%u registrationId=%@",
                                     config.uid,
                                     strongSelf->_sessionId,
                                     config.registrationID ?: @""]];
        [strongSelf startHeartbeatLocked];
        [strongSelf reportDeviceTokenLocked];
        [strongSelf reportVoipTokenLocked];
        [strongSelf sendPendingPushResumeLocked];
        [strongSelf flushQueuedRequestsLocked];
        strongSelf->_notifiedConnected = YES;
        [strongSelf postNotificationOnMain:kJPFNetworkDidLoginNotification
                                  userInfo:@{
                                      @"registrationID": config.registrationID ?: @"",
                                      @"sessionId": @(strongSelf->_sessionId),
                                      @"serverVersion": @(strongSelf->_serverVersion),
                                      @"serverTimestamp": @(strongSelf->_serverTimestamp),
                                  }];
    }];
}

- (void)startHeartbeatLocked {
    [self stopHeartbeatLocked];
    if (_isInBackground) {
        return;
    }
    NSTimeInterval interval = [JCOREConfiguration shared].heartbeatInterval;
    if (interval <= 0) {
        interval = 240.0;
    }
    uint64_t intervalNs = (uint64_t)(interval * (double)NSEC_PER_SEC);
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _sessionQueue);
    dispatch_source_set_timer(timer,
                              dispatch_time(DISPATCH_TIME_NOW, (int64_t)intervalNs),
                              intervalNs,
                              (uint64_t)(1 * NSEC_PER_SEC));
    __weak typeof(self) weakSelf = self;
    dispatch_source_set_event_handler(timer, ^{
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || ![strongSelf ownsCurrentPolicy] || !strongSelf->_connected || !strongSelf->_loggedIn) {
            return;
        }
        [strongSelf sendHeartbeatProbeLocked];
    });
    _heartbeatTimer = timer;
    dispatch_resume(timer);
}

- (void)sendHeartbeatProbeLocked {
    if (![self ownsCurrentPolicy] || !_connected || !_loggedIn || _connection == nil) {
        return;
    }
    for (JCOREInFlightRequest *request in _inFlightRequests.objectEnumerator) {
        if (request.command == JCOREWireCommandHeartbeat) { return; }
    }
    nw_connection_t activeConnection = _connection;
    NSUInteger generation = _policyGeneration;
    NSData *hb = [JCOREWireProtocol buildHeartbeatPayloadWithPushStopped:[JCOREConfiguration shared].pushStopped];
    __weak typeof(self) weakSelf = self;
    [self sendRawCommandLocked:JCOREWireCommandHeartbeat
                       version:8
                      bodyData:hb
                    completion:^(JCOREWireFrame *responseFrame, NSError *error) {
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != activeConnection || strongSelf->_policyGeneration != generation ||
            ![strongSelf ownsCurrentPolicy] || !strongSelf->_connected || !strongSelf->_loggedIn) {
            return;
        }
        if (error != nil || responseFrame == nil) {
            [JCOREConfiguration logWarn:@"TCP heartbeat timed out, reconnecting"];
            [strongSelf postDisconnectIfNeededLocked];
            [strongSelf startLockedForceReconnect:YES];
        }
    }];
}

- (void)stopHeartbeatLocked {
    if (_heartbeatTimer != nil) {
        dispatch_source_cancel(_heartbeatTimer);
        _heartbeatTimer = nil;
    }
}

- (void)sendHeartbeatNowWithCompletion:(JCORETcpResponseHandler)completion {
    dispatch_async(_sessionQueue, ^{
        NSData *hb = [JCOREWireProtocol buildHeartbeatPayloadWithPushStopped:[JCOREConfiguration shared].pushStopped];
        [self sendRawCommandLocked:JCOREWireCommandHeartbeat version:8 bodyData:hb completion:completion];
    });
}

- (void)receiveLoopForConnection:(nw_connection_t)connection endpoint:(JCORESisEndpoint *)endpoint {
    __weak typeof(self) weakSelf = self;
    nw_connection_receive(connection, 1, 65536, ^(dispatch_data_t content, nw_content_context_t context, bool is_complete, nw_error_t error) {
        (void)context;
        __strong typeof(weakSelf) strongSelf = weakSelf;
        if (!strongSelf || strongSelf->_connection != connection || ![strongSelf ownsCurrentPolicy]) {
            return;
        }
        if (content != nil) {
            NSData *chunk = (NSData *)content;
            if (chunk.length > 0) {
                [strongSelf->_receiveBuffer appendData:chunk];
                NSArray<JCOREWireFrame *> *frames = [JCOREWireProtocol decodeServerFramesFromStreamBuffer:strongSelf->_receiveBuffer
                                                                                               defaultUid:[JCOREConfiguration shared].uid];
                for (JCOREWireFrame *frame in frames) {
                    if (strongSelf->_connection != connection) return;
                    [strongSelf handleDecodedFrameLocked:frame];
                }
            }
        }
        if (strongSelf->_connection != connection) return;
        if (error == nil && !is_complete) {
            [strongSelf receiveLoopForConnection:connection endpoint:endpoint];
            return;
        }

        if (!strongSelf->_loggedIn) {
            [strongSelf advanceToNextCandidateAfterFailureOfEndpoint:endpoint];
            return;
        }

        BOOL wasConnected = strongSelf->_connected;
        strongSelf->_connecting = NO;
        if (error == nil && [strongSelf ownsCurrentPolicy]) {
            [strongSelf drainReceiptsLockedForConnection:connection];
        }
        [strongSelf tearDownConnectionLocked];
        if (wasConnected) {
            [strongSelf postDisconnectIfNeededLocked];
            [strongSelf scheduleReconnectLocked];
        }
    });
}

- (void)drainReceiptsLockedForConnection:(nw_connection_t)connection {
    [self finishReceiptDrainLockedForConnection:_receiptDrainConnection];
    _receiptDrainConnection = connection;
    _connection = nil;
    dispatch_group_notify(_pendingReceipts, _sessionQueue, ^{
        [self finishReceiptDrainLockedForConnection:connection];
    });
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 250 * NSEC_PER_MSEC), _sessionQueue, ^{
        [self finishReceiptDrainLockedForConnection:connection];
    });
}

- (void)finishReceiptDrainLockedForConnection:(nw_connection_t)connection {
    if (connection != nil && _receiptDrainConnection == connection) {
        _receiptDrainConnection = nil;
        nw_connection_cancel(connection);
    }
}

- (void)handleDecodedFrameLocked:(JCOREWireFrame *)frame {
    if (![self ownsCurrentPolicy]) { return; }
    if (frame.command == JCOREWireCommandPushMessage) {
        JCOREPushEnvelope *envelope = [JCOREWireProtocol parsePushEnvelope:frame];
        if (envelope != nil) {
            [JCOREConfiguration logInfo:[NSString stringWithFormat:@"TCP push message received msgType=%u msgId=%llu",
                                         envelope.messageType, envelope.messageId]];
            id metadata = envelope.jsonPayload[@"_j_data_"];
            [self sendReceiptLockedForMessageType:envelope.messageType
                                        messageId:envelope.messageId
                                        requestId:frame.requestId
                                         metadata:[metadata isKindOfClass:[NSString class]] ? metadata : nil];
            if (envelope.messageType == 4 && ![envelope.jsonPayload isKindOfClass:[NSDictionary class]]) {
                return;
            }
            NSMutableDictionary *payload = [NSMutableDictionary dictionary];
            if ([envelope.jsonPayload isKindOfClass:[NSDictionary class]]) {
                [payload addEntriesFromDictionary:envelope.jsonPayload];
            }
            if (payload[@"_j_msgid"] == nil) {
                payload[@"_j_msgid"] = @(envelope.messageId);
            }
            if (payload[@"content"] == nil && envelope.content != nil) {
                payload[@"content"] = envelope.content;
            }
            [self postNotificationOnMain:kJPFNetworkDidReceiveMessageNotification userInfo:[payload copy]];
        }
        return;
    }

    if (frame.command == JCOREWireCommandCtrlCommand) {
        JCORECtrlEnvelope *ctrl = [JCOREWireProtocol parseCtrlEnvelope:frame];
        if (ctrl != nil) {
            NSData *ackBody = [JCOREWireProtocol buildCtrlAckPayloadWithStatusCode:0 requestId:ctrl.requestId];
            [self sendPacketWithExplicitRequestIdLocked:(frame.requestId != 0 ? frame.requestId : [[JCOREConfiguration shared] nextRequestId])
                                                command:JCOREWireCommandCtrlCommand
                                                version:1
                                               bodyData:ackBody];
            NSMutableDictionary *info = [NSMutableDictionary dictionary];
            info[@"requestId"] = @(ctrl.requestId);
            if (ctrl.jsonPayload != nil) {
                info[@"payload"] = ctrl.jsonPayload;
            }
            [self postNotificationOnMain:@"kJPFNetworkDidReceiveCtrlCommandNotification" userInfo:info];
        }
        return;
    }

    NSNumber *key = @(frame.requestId);
    JCOREInFlightRequest *inFlight = _inFlightRequests[key];
    BOOL genericHeartbeatAck = (frame.command == 0 && frame.version == 0) || frame.command == 19;
    if (inFlight != nil && inFlight.command != frame.command &&
        !(genericHeartbeatAck && inFlight.command == JCOREWireCommandHeartbeat)) {
        return;
    }
    if (inFlight == nil && frame.requestId == 0 &&
        (frame.command == JCOREWireCommandHeartbeat || genericHeartbeatAck)) {
        for (NSNumber *candidateKey in _inFlightRequests) {
            JCOREInFlightRequest *candidate = _inFlightRequests[candidateKey];
            if (candidate.command == JCOREWireCommandHeartbeat) {
                if (inFlight != nil) { return; }
                key = candidateKey;
                inFlight = candidate;
            }
        }
    }
    if (inFlight != nil) {
        [inFlight cancelTimers];
        [_inFlightRequests removeObjectForKey:key];
        if (inFlight.completion != nil) {
            inFlight.completion(frame, nil);
        }
    }
}

- (void)reportDeviceTokenIfNeeded {
    dispatch_async(_sessionQueue, ^{
        [self reportDeviceTokenLocked];
    });
}

- (void)retryPendingPushResume {
    dispatch_async(_sessionQueue, ^{
        [self sendPendingPushResumeLocked];
    });
}

- (void)sendPendingPushResumeLocked {
    if (!_loggedIn || _connection == nil || _pushResumeInFlight || ![self ownsCurrentPolicy]) { return; }
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *appKey = _loggedInAppKey;
    if (appKey.length == 0 || ![config hasPendingPushResumeForAppKey:appKey]) { return; }
    NSUInteger generation = _policyGeneration;
    nw_connection_t connection = _connection;
    _pushResumeInFlight = YES;
    [JCOREConfiguration logInfo:@"Push resume requested"];
    __weak typeof(self) weakSelf = self;
    [self sendRawCommandLocked:JCOREWireCommandPushCtrl version:1
        bodyData:[JCOREWireProtocol buildPushControlPayloadWithStopped:NO]
        completion:^(JCOREWireFrame *frame, NSError *error) {
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf || strongSelf->_connection != connection) { return; }
            strongSelf->_pushResumeInFlight = NO;
            if (error == nil && frame != nil && frame.statusCode == 0) {
                [config acknowledgePushResumeForAppKey:appKey policyGeneration:generation];
            } else {
                NSInteger code = frame != nil ? (NSInteger)frame.statusCode : (error != nil ? error.code : 6002);
                [JCOREConfiguration logWarn:[NSString stringWithFormat:@"Push resume not acknowledged code=%ld", (long)code]];
            }
        }];
}

- (void)cancelTokenRequestsLockedForCommand:(uint8_t)command {
    NSDictionary<NSNumber *, JCOREInFlightRequest *> *snapshot = [_inFlightRequests copy];
    for (NSNumber *key in snapshot) {
        JCOREInFlightRequest *request = snapshot[key];
        if (request.command != command) { continue; }
        [request cancelTimers];
        [_inFlightRequests removeObjectForKey:key];
        if (request.completion) {
            request.completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002
                userInfo:@{NSLocalizedDescriptionKey: @"Token report superseded"}]);
        }
    }
}

- (void)reportDeviceTokenLocked {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *token = config.deviceTokenHex;
    if (![self ownsCurrentPolicy] || !_connected || !_loggedIn || token.length == 0) { return; }
    NSString *bindingKey = [self tokenBindingKeyForTokenHex:token config:config];
    if ([_lastReportedDeviceTokenKey isEqualToString:bindingKey] || [_inFlightDeviceTokenHex isEqualToString:token]) { return; }
    _lastReportedDeviceTokenKey = nil;
    _inFlightDeviceTokenHex = [token copy];
    NSUInteger reportGeneration = ++_deviceTokenReportGeneration;
    [self cancelTokenRequestsLockedForCommand:JCOREWireCommandDeviceToken];
    nw_connection_t connection = _connection;
    NSUInteger generation = _policyGeneration;
    uint64_t uid = config.uid;
    [self sendRawCommandLocked:JCOREWireCommandDeviceToken version:3
        bodyData:[JCOREWireProtocol buildDeviceTokenPayloadWithTokenHex:token]
        completion:^(JCOREWireFrame *frame, NSError *error) {
        if (self->_connection != connection || self->_policyGeneration != generation ||
            ![self ownsCurrentPolicy] || config.uid != uid || self->_deviceTokenReportGeneration != reportGeneration ||
            ![self->_inFlightDeviceTokenHex isEqualToString:token]) { return; }
        self->_inFlightDeviceTokenHex = nil;
        if (error == nil && frame != nil && frame.statusCode == 0 && [config.deviceTokenHex isEqualToString:token]) {
            self->_lastReportedDeviceTokenKey = bindingKey;
            [JCOREConfiguration logInfo:@"APNs device token reported code=0"];
        } else {
            NSInteger errCode = frame != nil ? (NSInteger)frame.statusCode : (error != nil ? error.code : 6002);
            [JCOREConfiguration logWarn:[NSString stringWithFormat:@"APNs device token report failed code=%ld", (long)errCode]];
        }
    }];
}

- (void)reportVoipTokenIfNeeded {
    dispatch_async(_sessionQueue, ^{ [self reportVoipTokenLocked]; });
}

- (void)reportVoipTokenLocked {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSString *token = config.voipTokenHex;
    if (![self ownsCurrentPolicy] || !_connected || !_loggedIn || token.length == 0) { return; }
    NSString *bindingKey = [self tokenBindingKeyForTokenHex:token config:config];
    if ([_lastReportedVoipTokenKey isEqualToString:bindingKey] || [_inFlightVoipTokenHex isEqualToString:token]) { return; }
    _lastReportedVoipTokenKey = nil;
    _inFlightVoipTokenHex = [token copy];
    NSUInteger reportGeneration = ++_voipTokenReportGeneration;
    [self cancelTokenRequestsLockedForCommand:JCOREWireCommandVoipToken];
    nw_connection_t connection = _connection;
    NSUInteger generation = _policyGeneration;
    uint64_t uid = config.uid;
    [self sendRawCommandLocked:JCOREWireCommandVoipToken version:2
        bodyData:[JCOREWireProtocol buildVoipTokenPayloadWithTokenHex:token]
        completion:^(JCOREWireFrame *frame, NSError *error) {
        if (self->_connection != connection || self->_policyGeneration != generation ||
            ![self ownsCurrentPolicy] || config.uid != uid || self->_voipTokenReportGeneration != reportGeneration ||
            ![self->_inFlightVoipTokenHex isEqualToString:token]) { return; }
        self->_inFlightVoipTokenHex = nil;
        if (error == nil && frame != nil && frame.statusCode == 0 && [config.voipTokenHex isEqualToString:token]) {
            self->_lastReportedVoipTokenKey = bindingKey;
            [JCOREConfiguration logInfo:@"VoIP token reported code=0"];
        } else {
            NSInteger errCode = frame != nil ? (NSInteger)frame.statusCode : (error != nil ? error.code : 6002);
            [JCOREConfiguration logWarn:[NSString stringWithFormat:@"VoIP token report failed code=%ld", (long)errCode]];
        }
    }];
}

- (void)sendReceiptForMessageType:(uint8_t)messageType messageId:(uint64_t)messageId {
    NSUInteger generation = [JCOREConfiguration shared].policyGeneration;
    dispatch_async(_sessionQueue, ^{
        if (![[JCOREConfiguration shared] allowsPolicyGeneration:generation]) { return; }
        [self sendReceiptLockedForMessageType:messageType messageId:messageId requestId:0 metadata:nil];
    });
}

- (void)sendReceiptLockedForMessageType:(uint8_t)messageType
                              messageId:(uint64_t)messageId
                              requestId:(uint16_t)requestId
                               metadata:(NSString *)metadata {
    if (![self ownsCurrentPolicy] || !_connected || messageId == 0) {
        return;
    }
    NSData *body = [JCOREWireProtocol buildMessageAckPayloadWithStatusCode:0
                                                             messageType:messageType
                                                               messageId:messageId
                                                                 msgData:metadata];
    uint16_t rid = (requestId != 0) ? requestId : [[JCOREConfiguration shared] nextRequestId];
    [self sendPacketWithExplicitRequestIdLocked:rid
                                        command:JCOREWireCommandMessageAck
                                        version:3
                                       bodyData:body];
}

- (void)sendPacketWithExplicitRequestIdLocked:(uint16_t)rid
                                      command:(uint8_t)command
                                      version:(uint8_t)version
                                     bodyData:(NSData *)bodyData {
    if (![self ownsCurrentPolicy] || !_connected || _connection == nil) {
        return;
    }
    JCOREConfiguration *config = [JCOREConfiguration shared];
    NSData *packet = [JCOREWireProtocol encodeFrameWithCommand:command
                                                       version:version
                                                     requestId:rid
                                                     sessionId:_sessionId
                                                           uid:config.uid
                                                      bodyData:bodyData];
    if (packet.length == 0 || ![self ownsCurrentPolicy]) {
        return;
    }
    dispatch_data_t dispatchPacket = dispatch_data_create(packet.bytes,
                                                          packet.length,
                                                          _sessionQueue,
                                                          DISPATCH_DATA_DESTRUCTOR_DEFAULT);
    dispatch_group_t receipts = command == JCOREWireCommandMessageAck ? _pendingReceipts : nil;
    if (receipts != nil) dispatch_group_enter(receipts);
    nw_connection_send(_connection, dispatchPacket, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
        (void)error;
        if (receipts != nil) dispatch_group_leave(receipts);
    });
}

- (void)sendCommand:(uint8_t)command
            version:(uint8_t)version
           bodyData:(NSData *)bodyData
         completion:(JCORETcpResponseHandler)completion {
    [self enqueueCommand:command version:version bodyData:bodyData buildBody:nil completion:completion];
}

- (void)reportLiveActivityTokenHex:(NSString *)tokenHex
             aliasOrAttributesType:(NSString *)aliasOrAttributesType
                       isPushToken:(BOOL)isPushToken
                        completion:(JCORETcpResponseHandler)completion {
    NSString *savedTokenHex = [tokenHex copy];
    NSString *savedIdentifier = [aliasOrAttributesType copy];
    [self enqueueCommand:JCOREWireCommandLiveActivity version:1 bodyData:nil buildBody:^NSData *{
        return [JCOREWireProtocol buildLiveActivityPayloadWithTokenHex:savedTokenHex
                                                 aliasOrAttributesType:savedIdentifier
                                                           isPushToken:isPushToken];
    } completion:completion];
}

- (void)enqueueCommand:(uint8_t)command
                version:(uint8_t)version
               bodyData:(NSData *)bodyData
              buildBody:(NSData *(^)(void))buildBody
             completion:(JCORETcpResponseHandler)completion {
    NSUInteger generation = [JCOREConfiguration shared].policyGeneration;
    dispatch_async(_sessionQueue, ^{
        if (![[JCOREConfiguration shared] allowsPolicyGeneration:generation] || self->_userDisconnected) {
            if (completion) { completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002 userInfo:nil]); }
            return;
        }
        if (command != JCOREWireCommandRegister &&
            command != JCOREWireCommandLogin &&
            (!self->_connected || !self->_loggedIn)) {
            if (self->_queuedRequests.count >= 128) {
                if (completion) { completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002
                    userInfo:@{NSLocalizedDescriptionKey: @"Pre-login queue full"}]); }
                return;
            }
            JCOREQueuedWireRequest *queued = [[JCOREQueuedWireRequest alloc] init];
            queued.policyGeneration = generation;
            queued.command = command;
            queued.version = version;
            queued.bodyData = bodyData ?: [NSData data];
            queued.buildBody = buildBody;
            queued.completion = completion;
            [self->_queuedRequests addObject:queued];
            if (!self->_connected && !self->_connecting && !self->_userDisconnected) {
                [self startLockedForceReconnect:NO];
            }
            return;
        }
        [self sendRawCommandLocked:command version:version bodyData:buildBody != nil ? buildBody() : bodyData completion:completion];
    });
}

- (void)flushQueuedRequestsLocked {
    if (_queuedRequests.count == 0) {
        return;
    }
    NSArray<JCOREQueuedWireRequest *> *toSend = [_queuedRequests copy];
    [_queuedRequests removeAllObjects];
    for (JCOREQueuedWireRequest *item in toSend) {
        if (![[JCOREConfiguration shared] allowsPolicyGeneration:item.policyGeneration]) {
            if (item.completion) { item.completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002 userInfo:nil]); }
            continue;
        }
        [self sendRawCommandLocked:item.command
                           version:item.version
                          bodyData:item.buildBody != nil ? item.buildBody() : item.bodyData
                        completion:item.completion];
    }
}

- (void)sendRawCommandLocked:(uint8_t)command
                     version:(uint8_t)version
                    bodyData:(NSData *)bodyData
                  completion:(JCORETcpResponseHandler)completion {
    JCOREConfiguration *config = [JCOREConfiguration shared];
    if (![self ownsCurrentPolicy] || !_connected || _connection == nil) {
        if (completion != nil) {
            NSError *err = [NSError errorWithDomain:@"cn.jiguang.jpush"
                                               code:6002
                                           userInfo:@{NSLocalizedDescriptionKey: @"Not connected"}];
            completion(nil, err);
        }
        return;
    }

    uint16_t rid = [config nextRequestId];
    uint64_t packetUid = (command == JCOREWireCommandRegister) ? 0ULL : config.uid;
    uint32_t packetSessionId = (command == JCOREWireCommandRegister || command == JCOREWireCommandLogin)
        ? 0U
        : _sessionId;
    NSData *packet = [JCOREWireProtocol encodeFrameWithCommand:command
                                                       version:version
                                                     requestId:rid
                                                     sessionId:packetSessionId
                                                           uid:packetUid
                                                      bodyData:bodyData];
    if (packet.length == 0) {
        if (completion != nil) {
            NSError *err = [NSError errorWithDomain:@"cn.jiguang.jcore" code:-1002 userInfo:nil];
            completion(nil, err);
        }
        return;
    }

    if (![self ownsCurrentPolicy]) {
        if (completion) { completion(nil, [NSError errorWithDomain:@"cn.jiguang.jpush" code:6002 userInfo:nil]); }
        return;
    }
    if (completion != nil) {
        NSNumber *ridKey = @(rid);
        JCOREInFlightRequest *inFlight = [[JCOREInFlightRequest alloc] init];
        inFlight.requestId = rid;
        inFlight.command = command;
        inFlight.version = version;
        inFlight.packetData = packet;
        inFlight.completion = completion;

        NSTimeInterval timeoutSec = config.requestTimeoutInterval > 0 ? config.requestTimeoutInterval : 20.0;
        NSTimeInterval resendSec = config.requestResendInterval > 0 ? config.requestResendInterval : 10.0;

        if (command != JCOREWireCommandHeartbeat && command != JCOREWireCommandPushCtrl &&
            resendSec > 0 && resendSec < timeoutSec) {
            uint64_t resendNs = (uint64_t)(resendSec * (double)NSEC_PER_SEC);
            dispatch_source_t rTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _sessionQueue);
            dispatch_source_set_timer(rTimer,
                                      dispatch_time(DISPATCH_TIME_NOW, (int64_t)resendNs),
                                      DISPATCH_TIME_FOREVER,
                                      (uint64_t)(0.05 * NSEC_PER_SEC));
            __weak typeof(self) weakSelf = self;
            dispatch_source_set_event_handler(rTimer, ^{
                __strong typeof(weakSelf) strongSelf = weakSelf;
                if (!strongSelf) {
                    return;
                }
                JCOREInFlightRequest *req = strongSelf->_inFlightRequests[ridKey];
                if (req != nil && [strongSelf ownsCurrentPolicy] && strongSelf->_connected && strongSelf->_connection != nil) {
                    dispatch_data_t resendData = dispatch_data_create(req.packetData.bytes,
                                                                      req.packetData.length,
                                                                      strongSelf->_sessionQueue,
                                                                      DISPATCH_DATA_DESTRUCTOR_DEFAULT);
                    nw_connection_send(strongSelf->_connection, resendData, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
                        (void)error;
                    });
                }
            });
            inFlight.resendTimer = rTimer;
            dispatch_resume(rTimer);
        }

        uint64_t timeoutNs = (uint64_t)(timeoutSec * (double)NSEC_PER_SEC);
        dispatch_source_t tTimer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER, 0, 0, _sessionQueue);
        dispatch_source_set_timer(tTimer,
                                  dispatch_time(DISPATCH_TIME_NOW, (int64_t)timeoutNs),
                                  DISPATCH_TIME_FOREVER,
                                  (uint64_t)(0.05 * NSEC_PER_SEC));
        __weak typeof(self) weakSelf = self;
        dispatch_source_set_event_handler(tTimer, ^{
            __strong typeof(weakSelf) strongSelf = weakSelf;
            if (!strongSelf) {
                return;
            }
            JCOREInFlightRequest *timedOut = strongSelf->_inFlightRequests[ridKey];
            if (timedOut != nil) {
                [timedOut cancelTimers];
                [strongSelf->_inFlightRequests removeObjectForKey:ridKey];
                if (timedOut.completion != nil) {
                    NSError *timeoutErr = [NSError errorWithDomain:@"cn.jiguang.jpush"
                                                              code:6002
                                                          userInfo:@{NSLocalizedDescriptionKey: @"Request timed out"}];
                    timedOut.completion(nil, timeoutErr);
                }
            }
        });
        inFlight.timeoutTimer = tTimer;
        dispatch_resume(tTimer);

        _inFlightRequests[ridKey] = inFlight;
    }

    dispatch_data_t dispatchPacket = dispatch_data_create(packet.bytes,
                                                          packet.length,
                                                          _sessionQueue,
                                                          DISPATCH_DATA_DESTRUCTOR_DEFAULT);
    nw_connection_send(_connection, dispatchPacket, NW_CONNECTION_DEFAULT_MESSAGE_CONTEXT, true, ^(nw_error_t error) {
        (void)error;
    });
}

- (void)failAllInFlightRequestsLockedWithError:(NSError *)error {
    NSDictionary<NSNumber *, JCOREInFlightRequest *> *snapshot = [_inFlightRequests copy];
    [_inFlightRequests removeAllObjects];
    [snapshot enumerateKeysAndObjectsUsingBlock:^(NSNumber *key, JCOREInFlightRequest *req, BOOL *stop) {
        (void)key;
        (void)stop;
        [req cancelTimers];
        if (req.completion != nil) {
            req.completion(nil, error);
        }
    }];
}

- (void)tearDownConnectionLocked {
    [self cancelConnectTimeoutTimerLocked];
    [self stopHeartbeatLocked];
    if (_connection != nil) {
        nw_connection_t oldConnection = _connection;
        _connection = nil;
        nw_connection_cancel(oldConnection);
    }
    _pendingReceipts = nil;
    [_receiveBuffer setLength:0];
    _connected = NO;
    _loggedIn = NO;
    _sessionId = 0;
    _serverVersion = 0;
    _serverTimestamp = 0;
    _pushResumeInFlight = NO;
    _loggedInAppKey = nil;
    if (_inFlightRequests.count > 0) {
        NSError *err = [NSError errorWithDomain:@"cn.jiguang.jpush"
                                           code:6002
                                       userInfo:@{NSLocalizedDescriptionKey: @"Connection closed"}];
        [self failAllInFlightRequestsLockedWithError:err];
    }
}

- (void)disconnect {
    dispatch_async(_sessionQueue, ^{
        self->_userDisconnected = YES;
        self->_attemptGeneration++;
        self->_lastReportedDeviceTokenKey = nil;
        self->_lastReportedVoipTokenKey = nil;
        self->_inFlightDeviceTokenHex = nil;
        self->_inFlightVoipTokenHex = nil;
        [self finishReceiptDrainLockedForConnection:self->_receiptDrainConnection];
        [self failQueuedRequestsLocked];
        [self cancelReconnectTimerLocked];
        self->_connecting = NO;
        [self tearDownConnectionLocked];
        NSError *err = [NSError errorWithDomain:@"cn.jiguang.jpush"
                                           code:6002
                                       userInfo:@{NSLocalizedDescriptionKey: @"Disconnected"}];
        [self failAllInFlightRequestsLockedWithError:err];
        [self postDisconnectIfNeededLocked];
    });
}

@end

@implementation JCORETcpClient
@end
