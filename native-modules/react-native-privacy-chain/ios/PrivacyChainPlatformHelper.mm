#import <CFNetwork/CFNetwork.h>
#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>

#include "PrivacyChainPlatform.hpp"
#include "privacy_chain_ffi.h"

namespace margelo::nitro::reactnativeprivacychain::platform {

namespace {
id g_memory_warning_observer = nil;
} // namespace

std::string getDefaultDataDir() {
  @autoreleasepool {
    NSFileManager* fm = [NSFileManager defaultManager];
    NSURL* appSupport = [[fm URLsForDirectory:NSApplicationSupportDirectory
                                    inDomains:NSUserDomainMask] firstObject];
    if (appSupport == nil) {
      appSupport = [NSURL fileURLWithPath:NSTemporaryDirectory() isDirectory:YES];
    }

    NSURL* targetDir =
        [appSupport URLByAppendingPathComponent:@"onekey-privacy-chains"
                                    isDirectory:YES];
    NSError* error = nil;
    [fm createDirectoryAtURL:targetDir
        withIntermediateDirectories:YES
                         attributes:nil
                              error:&error];

    // Exclude rebuildable chain SQLite caches from iCloud/iTunes backup
    // per Apple App Store Data Storage Guidelines.
    [targetDir setResourceValue:@YES
                         forKey:NSURLIsExcludedFromBackupKey
                          error:&error];

    NSString* path = [targetDir path];
    return path != nil ? std::string([path UTF8String]) : std::string();
  }
}

std::optional<std::string> getSystemProxyUrl() {
  @autoreleasepool {
    CFDictionaryRef rawSettings = CFNetworkCopySystemProxySettings();
    if (rawSettings == nullptr) {
      return std::nullopt;
    }
    NSDictionary* settings = CFBridgingRelease(rawSettings);

    // On iOS, kCFNetworkProxiesSOCKS* and kCFNetworkProxiesHTTPS* symbols are
    // marked unavailable in CFProxySupport.h even though the dictionary still
    // contains these string keys when a VPN/manual proxy is configured.
    NSNumber* socksEnabled = settings[@"SOCKSEnable"];
    if ([socksEnabled boolValue]) {
      NSString* host = settings[@"SOCKSProxy"];
      NSNumber* port = settings[@"SOCKSPort"];
      if (host.length > 0 && port != nil && port.intValue > 0) {
        NSString* url = [NSString stringWithFormat:@"socks5://%@:%d", host, port.intValue];
        return std::string([url UTF8String]);
      }
    }

    NSNumber* httpsEnabled = settings[@"HTTPSEnable"];
    if ([httpsEnabled boolValue]) {
      NSString* host = settings[@"HTTPSProxy"];
      NSNumber* port = settings[@"HTTPSPort"];
      if (host.length > 0 && port != nil && port.intValue > 0) {
        NSString* url = [NSString stringWithFormat:@"http://%@:%d", host, port.intValue];
        return std::string([url UTF8String]);
      }
    }

    NSNumber* httpEnabled = settings[(NSString*)kCFNetworkProxiesHTTPEnable];
    if ([httpEnabled boolValue]) {
      NSString* host = settings[(NSString*)kCFNetworkProxiesHTTPProxy];
      NSNumber* port = settings[(NSString*)kCFNetworkProxiesHTTPPort];
      if (host.length > 0 && port != nil && port.intValue > 0) {
        NSString* url = [NSString stringWithFormat:@"http://%@:%d", host, port.intValue];
        return std::string([url UTF8String]);
      }
    }

    return std::nullopt;
  }
}

void installMemoryWarningObserver() {
  @autoreleasepool {
    if (g_memory_warning_observer != nil) {
      return;
    }
    g_memory_warning_observer = [[NSNotificationCenter defaultCenter]
        addObserverForName:UIApplicationDidReceiveMemoryWarningNotification
                    object:nil
                     queue:nil
                usingBlock:^(__unused NSNotification* note) {
                  onekey_pc_memory_warning();
                }];
  }
}

} // namespace margelo::nitro::reactnativeprivacychain::platform
