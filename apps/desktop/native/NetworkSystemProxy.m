#import <Foundation/Foundation.h>
#import <Security/Authorization.h>
#import <SystemConfiguration/SystemConfiguration.h>
#include <errno.h>
#include <poll.h>
#include <signal.h>
#include <string.h>
#include <unistd.h>

// 独立进程持有系统授权和原配置。主进程退出（包括异常退出）时管道 EOF 触发恢复。
static volatile sig_atomic_t stopping;
static void stop(int signalNumber) {
    (void)signalNumber;
    stopping = 1;
}
static BOOL ended(int milliseconds) {
    struct pollfd fd = { .fd = STDIN_FILENO, .events = POLLIN };
    int result = poll(&fd, 1, milliseconds);
    return stopping || result > 0 || (result < 0 && errno != EINTR);
}

static NSString *primaryService(void) {
    for (NSString *key in @[@"State:/Network/Global/IPv4", @"State:/Network/Global/IPv6"]) {
        NSDictionary *state = CFBridgingRelease(SCDynamicStoreCopyValue(NULL, (__bridge CFStringRef)key));
        NSString *service = state[@"PrimaryService"];
        if ([service isKindOfClass:NSString.class] && service.length) return service;
    }
    return nil;
}

// 只给主进程返回复用既有本机代理所需的出口和绕过规则。认证字段、远端代理与已有 PAC 不进入脚本。
static NSDictionary *baseline(NSDictionary *config, NSString *ownedURL) {
    if (!config || [config[@"ProxyAutoDiscoveryEnable"] boolValue] || config[@"ProxyAutoConfigJavaScript"]) return nil;
    if ([config[@"ProxyAutoConfigEnable"] boolValue] && ![config[@"ProxyAutoConfigURLString"] isEqual:ownedURL]) return nil;
    NSMutableDictionary *result = [NSMutableDictionary dictionary];
    for (NSString *kind in @[@"HTTP", @"HTTPS", @"SOCKS"]) {
        if (![config[[kind stringByAppendingString:@"Enable"]] boolValue]) continue;
        NSString *host = config[[kind stringByAppendingString:@"Proxy"]];
        NSNumber *port = config[[kind stringByAppendingString:@"Port"]];
        if (![@[@"127.0.0.1", @"localhost", @"::1"] containsObject:host] || ![port isKindOfClass:NSNumber.class] ||
            port.integerValue < 1 || port.integerValue > 65535 || config[[kind stringByAppendingString:@"User"]] ||
            config[[kind stringByAppendingString:@"Password"]]) return nil;
        result[kind] = @[host, port];
    }
    if (result.count) {
        result[@"exceptions"] = config[@"ExceptionsList"] ?: @[];
        result[@"simple"] = @([config[@"ExcludeSimpleHostnames"] boolValue]);
    }
    return result;
}

static NSDictionary *liveBaseline(NSString *ownedURL) {
    return baseline(CFBridgingRelease(SCDynamicStoreCopyProxies(NULL)), ownedURL);
}

static BOOL compatible(SCNetworkServiceRef service, SCNetworkProtocolRef protocol, NSDictionary *original) {
    if (!service || !protocol || !SCNetworkProtocolGetEnabled(protocol)) return NO;
    SCNetworkInterfaceRef interface = SCNetworkServiceGetInterface(service);
    CFStringRef type = interface ? SCNetworkInterfaceGetInterfaceType(interface) : NULL;
    if (!type || !(CFEqual(type, kSCNetworkInterfaceTypeEthernet) || CFEqual(type, kSCNetworkInterfaceTypeIEEE80211))) return NO;
    NSDictionary *config = (__bridge NSDictionary *)SCNetworkProtocolGetConfiguration(protocol) ?: @{};
    return [baseline(config, nil) isEqual:original];
}

// 先只读检查活动服务，避免在配置不兼容时请求系统权限。获得写锁后仍需再次核对。
static BOOL preflight(NSString *serviceID, NSDictionary *original) {
    SCPreferencesRef prefs = SCPreferencesCreate(NULL, CFSTR("Astra"), NULL);
    if (!prefs) return NO;
    SCNetworkServiceRef service = SCNetworkServiceCopy(prefs, (__bridge CFStringRef)serviceID);
    SCNetworkProtocolRef protocol = service ? SCNetworkServiceCopyProtocol(service, kSCNetworkProtocolTypeProxies) : NULL;
    BOOL supported = compatible(service, protocol, original);
    if (protocol) CFRelease(protocol);
    if (service) CFRelease(service);
    CFRelease(prefs);
    return supported;
}

static BOOL effective(NSString *url) {
    NSDictionary *proxies = CFBridgingRelease(SCDynamicStoreCopyProxies(NULL));
    return [proxies[@"ProxyAutoConfigEnable"] boolValue] && [proxies[@"ProxyAutoConfigURLString"] isEqual:url];
}

static BOOL waitForChange(NSString *url, BOOL enabled) {
    for (int i = 0; i < 40; ++i) {
        if (effective(url) == enabled) return YES;
        if (enabled && ended(0)) break;
        usleep(50000);
    }
    return NO;
}

// 安装前在锁内重新读。恢复只改仍归本次随机 URL 所有的两个键，保留同时期其他程序的修改。
static int update(SCPreferencesRef prefs, NSString *serviceID, NSString *url, NSDictionary *original, NSDictionary **saved, BOOL install) {
    SCPreferencesSynchronize(prefs);
    if (!SCPreferencesLock(prefs, false)) return 11;
    SCNetworkServiceRef service = SCNetworkServiceCopy(prefs, (__bridge CFStringRef)serviceID);
    SCNetworkProtocolRef protocol = service ? SCNetworkServiceCopyProtocol(service, kSCNetworkProtocolTypeProxies) : NULL;
    @try {
        if (!service || !protocol) return 10;
        NSDictionary *current = (__bridge NSDictionary *)SCNetworkProtocolGetConfiguration(protocol) ?: @{};
        NSMutableDictionary *next = [current mutableCopy];
        if (install) {
            if (![primaryService() isEqual:serviceID] || !compatible(service, protocol, original) || ![liveBaseline(nil) isEqual:original]) return 10;
            // 等待授权时用户可能已停止代理。没有主进程最后一次许可就绝不提交。
            char answer[16];
            if (ended(0) || write(STDOUT_FILENO, "LOCKED\n", 7) != 7 || !ended(2500) || stopping ||
                !fgets(answer, sizeof(answer), stdin) || strcmp(answer, "APPLY\n") || ended(0)) return 13;
            *saved = [current copy];
            next[@"ProxyAutoConfigEnable"] = @1;
            next[@"ProxyAutoConfigURLString"] = url;
        } else {
            if (![current[@"ProxyAutoConfigURLString"] isEqual:url]) return 0;
            for (NSString *key in @[@"ProxyAutoConfigEnable", @"ProxyAutoConfigURLString"]) {
                if ((*saved)[key]) next[key] = (*saved)[key];
                else [next removeObjectForKey:key];
            }
        }
        if (!SCNetworkProtocolSetConfiguration(protocol, (__bridge CFDictionaryRef)next) || !SCPreferencesCommitChanges(prefs)) return 11;
        if (!SCPreferencesApplyChanges(prefs)) return 12;
        return 0;
    } @finally {
        if (protocol) CFRelease(protocol);
        if (service) CFRelease(service);
        SCPreferencesUnlock(prefs);
    }
}

int main(void) {
    @autoreleasepool {
        signal(SIGPIPE, SIG_IGN);
        signal(SIGTERM, stop);
        signal(SIGINT, stop);
        signal(SIGHUP, stop);
        NSString *service = primaryService();
        NSDictionary *original = liveBaseline(nil);
        if (!service || !original || ![NSJSONSerialization isValidJSONObject:original] || !preflight(service, original)) return 10;
        NSData *policy = [NSJSONSerialization dataWithJSONObject:original options:0 error:nil];
        if (!policy || policy.length > 32768 || fwrite(policy.bytes, 1, policy.length, stdout) != policy.length ||
            fputc('\n', stdout) == EOF || fflush(stdout) != 0) return 10;
        // 只有主进程确认可以保留现有出口并返回回环 PAC 地址后，才请求系统授权。
        char line[160];
        if (!fgets(line, sizeof(line), stdin)) return 0;
        NSString *url = [[NSString stringWithUTF8String:line] stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet];
        NSPredicate *format = [NSPredicate predicateWithFormat:@"SELF MATCHES %@", @"http://127\\.0\\.0\\.1:[1-9][0-9]{3,4}/astra-[a-f0-9]{48}\\.pac"];
        if (![format evaluateWithObject:url] || [NSURL URLWithString:url].port.intValue > 65535 || ended(0)) return 13;
        AuthorizationRef authorization = NULL;
        if (AuthorizationCreate(NULL, kAuthorizationEmptyEnvironment, kAuthorizationFlagDefaults, &authorization) != errAuthorizationSuccess) return 11;
        SCPreferencesRef prefs = SCPreferencesCreateWithAuthorization(NULL, CFSTR("Astra"), NULL, authorization);
        NSDictionary *saved = nil;
        int status = prefs ? update(prefs, service, url, original, &saved, YES) : 11;
        if (!status && !waitForChange(url, YES)) status = 12;
        if (!status && !ended(0)) {
            if (write(STDOUT_FILENO, "READY\n", 6) == 6) {
                while (!ended(1500)) {
                    @autoreleasepool {
                        if (![primaryService() isEqual:service] || !effective(url) || ![liveBaseline(url) isEqual:original]) {
                            status = 14;
                            break;
                        }
                    }
                }
            }
        }
        if (saved) {
            int restored = 11;
            for (int i = 0; i < 8 && restored != 0; ++i) {
                restored = update(prefs, service, url, original, &saved, NO);
                if (restored) usleep(200000);
            }
            if (restored || !waitForChange(url, NO)) status = 15;
        }
        if (prefs) CFRelease(prefs);
        AuthorizationFree(authorization, kAuthorizationFlagDefaults);
        return status;
    }
}
