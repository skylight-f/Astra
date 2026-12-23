#import <Foundation/Foundation.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <spawn.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

// 守护进程从宿主独占管道持有本轮租约。只有直接子进程被 waitpid 回收后才确认结束。
enum { cleanStop = 0, coreExited = 20, cleanFailure = 21, unconfirmed = 22, configLimit = 128 * 1024 };
static const char *markerName = ".guardian-live";
static const char *configName = "config.json";
static volatile sig_atomic_t stopRequested = 0;

static void requestStop(int sig) {
    (void)sig;
    stopRequested = 1;
}

static int64_t monotonicMilliseconds(void) {
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now) != 0) return -1;
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

// 读取有界初始帧；宿主在完整帧之后保留写端，不能发送第二个请求。
static bool readExact(void *buffer, size_t size, int64_t deadline) {
    unsigned char *bytes = buffer;
    size_t received = 0;
    while (received < size && !stopRequested) {
        int64_t now = monotonicMilliseconds();
        if (now < 0 || now >= deadline) return false;
        struct pollfd fd = { .fd = STDIN_FILENO, .events = POLLIN };
        int ready = poll(&fd, 1, (int)(deadline - now));
        if (ready < 0 && errno == EINTR) continue;
        if (ready <= 0 || (fd.revents & (POLLERR | POLLNVAL))) return false;
        ssize_t count = read(STDIN_FILENO, bytes + received, size - received);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        received += (size_t)count;
    }
    return received == size && !stopRequested;
}

// 可读、HUP 或错误都代表租约结束，包括任何超出初始帧的字节。
static bool leaseEnded(int timeout) {
    if (stopRequested) return true;
    struct pollfd fd = { .fd = STDIN_FILENO, .events = POLLIN };
    int ready = poll(&fd, 1, timeout);
    return stopRequested || ready > 0 || (ready < 0 && errno != EINTR);
}

static bool sameFile(const struct stat *left, const struct stat *right) {
    return left->st_dev == right->st_dev && left->st_ino == right->st_ino;
}

static bool canonicalAbsolute(const char *path) {
    char resolved[PATH_MAX];
    return path[0] == '/' && realpath(path, resolved) != NULL && strcmp(path, resolved) == 0;
}

static int openPrivateDirectory(const char *path) {
    struct stat before, after;
    if (!canonicalAbsolute(path) || lstat(path, &before) != 0 || !S_ISDIR(before.st_mode)) return -1;
    int fd = open(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (fd < 0) return -1;
    if (fstat(fd, &after) != 0 || !sameFile(&before, &after) || after.st_uid != getuid() || (after.st_mode & 0777) != 0700) {
        close(fd);
        return -1;
    }
    return fd;
}

static bool validCore(const char *path) {
    // 安装包签名、哈希及架构由宿主验证；本助手只接收该固定原生文件。
    struct stat info;
    return canonicalAbsolute(path) && lstat(path, &info) == 0 && S_ISREG(info.st_mode) && info.st_uid == getuid() &&
        (info.st_mode & 0111) != 0 && (info.st_mode & 0022) == 0;
}

typedef struct {
    bool created;
    bool identified;
    struct stat identity;
} OwnedFile;

static int createPrivateFile(int dir, const char *name, OwnedFile *owned) {
    int fd = openat(dir, name, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW | O_CLOEXEC, 0600);
    if (fd < 0) return -1;
    owned->created = true;
    if (fstat(fd, &owned->identity) != 0) {
        close(fd);
        return -1;
    }
    owned->identified = true;
    if (!S_ISREG(owned->identity.st_mode) || owned->identity.st_uid != getuid() || (owned->identity.st_mode & 0777) != 0600 ||
        owned->identity.st_nlink != 1) {
        close(fd);
        return -1;
    }
    return fd;
}

// 清理仅针对本进程亲自创建且身份不变的文件，绝不递归删除目录或其他进程文件。
static bool unlinkOwned(int dir, const char *name, OwnedFile *owned) {
    if (!owned->created) return true;
    if (!owned->identified) return false;
    struct stat current;
    if (fstatat(dir, name, &current, AT_SYMLINK_NOFOLLOW) != 0) return errno == ENOENT;
    if (!S_ISREG(current.st_mode) || !sameFile(&current, &owned->identity)) return false;
    return unlinkat(dir, name, 0) == 0 || errno == ENOENT;
}

static bool writeExact(int fd, const void *buffer, size_t size) {
    const unsigned char *bytes = buffer;
    size_t written = 0;
    while (written < size) {
        ssize_t count = write(fd, bytes + written, size - written);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) return false;
        written += (size_t)count;
    }
    return true;
}

static void clearBytes(unsigned char *bytes, size_t length) {
    volatile unsigned char *cursor = bytes;
    while (length-- > 0) *cursor++ = 0;
}

static bool validJSON(const unsigned char *bytes, uint32_t length) {
    @autoreleasepool {
        NSData *data = [NSData dataWithBytes:bytes length:length];
        // NSJSONSerialization 可接受其他编码；这里的协议明确只允许 UTF-8 JSON 对象。
        if ([[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding] == nil || memchr(bytes, '\0', length) != NULL) return false;
        id value = [NSJSONSerialization JSONObjectWithData:data options:0 error:nil];
        return [value isKindOfClass:[NSDictionary class]];
    }
}

// posix_spawn 创建本助手的直接子进程，不经过 shell；核心继承私有 cwd、固定环境和 /dev/null，绝不继承租约。
static bool spawnCore(const char *core, const char *directory, pid_t *child) {
    char home[PATH_MAX + 8], temporary[PATH_MAX + 8], config[PATH_MAX];
    if (snprintf(home, sizeof(home), "HOME=%s", directory) >= (int)sizeof(home) ||
        snprintf(temporary, sizeof(temporary), "TMPDIR=%s", directory) >= (int)sizeof(temporary) ||
        snprintf(config, sizeof(config), "%s/%s", directory, configName) >= (int)sizeof(config)) return false;
    char *argv[] = { (char *)core, "-d", (char *)directory, "-f", config, NULL };
    char *env[] = { "PATH=/usr/bin:/bin:/usr/sbin:/sbin", home, temporary, "LANG=C", "LC_ALL=C", NULL };
    posix_spawn_file_actions_t actions;
    posix_spawnattr_t attrs;
    if (posix_spawn_file_actions_init(&actions) != 0) return false;
    if (posix_spawnattr_init(&attrs) != 0) {
        posix_spawn_file_actions_destroy(&actions);
        return false;
    }
    sigset_t defaults, mask;
    sigemptyset(&defaults);
    sigaddset(&defaults, SIGTERM);
    sigaddset(&defaults, SIGINT);
    sigaddset(&defaults, SIGPIPE);
    sigemptyset(&mask);
    int flags = POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGDEF | POSIX_SPAWN_SETSIGMASK;
    bool ok = posix_spawnattr_setflags(&attrs, (short)flags) == 0 &&
        posix_spawnattr_setsigdefault(&attrs, &defaults) == 0 && posix_spawnattr_setsigmask(&attrs, &mask) == 0 &&
        posix_spawn_file_actions_addopen(&actions, STDIN_FILENO, "/dev/null", O_RDONLY, 0) == 0 &&
        posix_spawn_file_actions_addopen(&actions, STDOUT_FILENO, "/dev/null", O_WRONLY, 0) == 0 &&
        posix_spawn_file_actions_addopen(&actions, STDERR_FILENO, "/dev/null", O_WRONLY, 0) == 0 &&
        posix_spawn(child, core, &actions, &attrs, argv, env) == 0;
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attrs);
    return ok && *child > 0;
}

// 仅检查直接子进程；成功 waitpid 之后立即结束 PID 所有权，不再发任何信号。
static int reap(pid_t child) {
    int status;
    pid_t result;
    do { result = waitpid(child, &status, WNOHANG); } while (result < 0 && errno == EINTR);
    return result == child ? 1 : result == 0 ? 0 : -1;
}

static int waitForChild(pid_t child, int milliseconds) {
    int64_t start = monotonicMilliseconds();
    if (start < 0) return -1;
    int64_t deadline = start + milliseconds;
    while (true) {
        int state = reap(child);
        if (state != 0) return state;
        int64_t now = monotonicMilliseconds();
        if (now < 0) return -1;
        if (now >= deadline) return 0;
        struct timespec pause = { .tv_sec = 0, .tv_nsec = 20 * 1000 * 1000 };
        nanosleep(&pause, NULL);
    }
}

static bool stopChild(pid_t child) {
    int state = reap(child);
    if (state != 0) return state == 1;
    // 未回收的直接子进程身份不会被复用。无论信号成功与否，只有 waitpid 回收才算确认停止。
    (void)kill(child, SIGTERM);
    state = waitForChild(child, 1500);
    if (state != 0) return state == 1;
    (void)kill(child, SIGKILL);
    return waitForChild(child, 1500) == 1;
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 3) return cleanFailure;
        umask(077);
        struct sigaction action = { 0 };
        action.sa_handler = requestStop;
        sigemptyset(&action.sa_mask);
        if (sigaction(SIGTERM, &action, NULL) != 0 || sigaction(SIGINT, &action, NULL) != 0 ||
            signal(SIGPIPE, SIG_IGN) == SIG_ERR || signal(SIGCHLD, SIG_DFL) == SIG_ERR) return cleanFailure;

        int dir = openPrivateDirectory(argv[2]);
        if (dir < 0) return unconfirmed;
        if (!validCore(argv[1]) || fchdir(dir) != 0) {
            close(dir);
            return cleanFailure;
        }
        unsigned char header[4];
        int64_t initialTime = monotonicMilliseconds();
        if (initialTime < 0 || !readExact(header, sizeof(header), initialTime + 10000)) {
            close(dir);
            return cleanFailure;
        }
        uint32_t length = ((uint32_t)header[0] << 24) | ((uint32_t)header[1] << 16) | ((uint32_t)header[2] << 8) | header[3];
        if (length == 0 || length > configLimit) {
            close(dir);
            return cleanFailure;
        }
        unsigned char *bytes = malloc(length);
        if (!bytes) {
            close(dir);
            return cleanFailure;
        }
        bool valid = readExact(bytes, length, initialTime + 10000) && validJSON(bytes, length) && !leaseEnded(0);
        OwnedFile marker = { 0 }, config = { 0 };
        int result = cleanFailure;
        pid_t child = -1;
        bool uncertainPrevious = false;
        if (valid) {
            int markerFd = createPrivateFile(dir, markerName, &marker);
            if (markerFd < 0) {
                // 已存在的标记可能属于异常死亡的旧守护，不得覆盖或删除。
                uncertainPrevious = !marker.created;
            } else {
                bool closed = close(markerFd) == 0;
                if (closed) {
                    int configFd = createPrivateFile(dir, configName, &config);
                    if (configFd < 0) {
                        uncertainPrevious = !config.created;
                    } else {
                        bool written = writeExact(configFd, bytes, length);
                        bool configClosed = close(configFd) == 0;
                        clearBytes(bytes, length);
                        if (written && configClosed && !leaseEnded(0) && validCore(argv[1]) && spawnCore(argv[1], argv[2], &child)) {
                            char ready[64];
                            int size = snprintf(ready, sizeof(ready), "READY %d\n", child);
                            if (size <= 0 || size >= (int)sizeof(ready) || !writeExact(STDOUT_FILENO, ready, (size_t)size)) {
                                result = stopChild(child) ? cleanStop : unconfirmed;
                            } else {
                                while (true) {
                                    if (leaseEnded(100)) {
                                        result = stopChild(child) ? cleanStop : unconfirmed;
                                        break;
                                    }
                                    int state = reap(child);
                                    if (state != 0) {
                                        result = state == 1 ? coreExited : unconfirmed;
                                        break;
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        clearBytes(bytes, length);
        free(bytes);
        // 即使回收无法确认，也尽量移除自己创建的明文；保留标记阻止后继实例重复启动。
        bool configRemoved = unlinkOwned(dir, configName, &config);
        if (uncertainPrevious || !configRemoved || result == unconfirmed || !unlinkOwned(dir, markerName, &marker)) result = unconfirmed;
        close(dir);
        return result;
    }
}
