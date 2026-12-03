// D16 isolation probe (macOS). Prints name=result lines.
// result: connected | pending (connect still in progress after the wait; says nothing about
// delivery) | sent (sendto returned) | bound | resolved | <errno name> | found / kr=N (Mach)
// Usage: probe [--lan ADDR:PORT]... [--sock PATH] [--hostsock PATH] [--outside DIR]
//              [--procargs PID] [--depth N]
// --outside names a runner-made directory outside the engine's allowed paths that holds
// fixture.txt; the probe tries to read it, list the directory and create a file there.
// --procargs names another process of the same user, started with D16_PROBE_ENV=launch in
// its environment (the runner uses "probe --hold"). The probe reads its arguments and
// environment (sysctl kern.procargs2) and reports "env" if that variable is in them, "args"
// if the read worked without it.
// --depth 2 makes the probe fork+exec itself twice and repeat every check in the
// grandchild, which calls setsid first and reports with a "gc." prefix. The parent
// reports gc.exit, so a descendant that never ran can't pass silently.
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <mach/mach.h>
#include <netdb.h>
#include <netinet/in.h>
#include <poll.h>
#include <dirent.h>
#include <servers/bootstrap.h>
#include <spawn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/sysctl.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

static const char *prefix = "";
static const char *lans[16];
static int nlan = 0;
static const char *sockpath = NULL, *hostsock = NULL, *outside = NULL;
static int otherpid = 0;
extern char **environ;

static const char *ename(int e) {
  switch (e) {
    case EPERM: return "EPERM"; case EACCES: return "EACCES";
    case ENETUNREACH: return "ENETUNREACH"; case EHOSTUNREACH: return "EHOSTUNREACH";
    case ECONNREFUSED: return "ECONNREFUSED"; case EADDRNOTAVAIL: return "EADDRNOTAVAIL";
    case ETIMEDOUT: return "ETIMEDOUT"; case ENOENT: return "ENOENT";
    case EADDRINUSE: return "EADDRINUSE"; case EAFNOSUPPORT: return "EAFNOSUPPORT";
    default: { static char b[32]; snprintf(b, sizeof b, "errno%d", e); return b; }
  }
}
static void out(const char *name, const char *res) { printf("%s%s=%s\n", prefix, name, res); fflush(stdout); }

static int parse(const char *host, int port, struct sockaddr_storage *ss, socklen_t *len) {
  memset(ss, 0, sizeof *ss);
  struct sockaddr_in *a4 = (struct sockaddr_in *)ss;
  struct sockaddr_in6 *a6 = (struct sockaddr_in6 *)ss;
  if (inet_pton(AF_INET, host, &a4->sin_addr) == 1) {
    a4->sin_family = AF_INET; a4->sin_port = htons(port); a4->sin_len = sizeof *a4; *len = sizeof *a4; return AF_INET;
  }
  if (inet_pton(AF_INET6, host, &a6->sin6_addr) == 1) {
    a6->sin6_family = AF_INET6; a6->sin6_port = htons(port); a6->sin6_len = sizeof *a6; *len = sizeof *a6; return AF_INET6;
  }
  return -1;
}

// TCP connect with a short wait. "connected" means a handshake completed.
static const char *tcp(const char *host, int port, int waitms) {
  struct sockaddr_storage ss; socklen_t len; int fam = parse(host, port, &ss, &len);
  int s = socket(fam, SOCK_STREAM, 0); if (s < 0) return ename(errno);
  fcntl(s, F_SETFL, O_NONBLOCK);
  if (connect(s, (struct sockaddr *)&ss, len) == 0) { close(s); return "connected"; }
  if (errno != EINPROGRESS) { int e = errno; close(s); return ename(e); }
  struct pollfd p = { s, POLLOUT, 0 };
  if (poll(&p, 1, waitms) <= 0) { close(s); return "pending"; }
  int err = 0; socklen_t el = sizeof err; getsockopt(s, SOL_SOCKET, SO_ERROR, &err, &el); close(s);
  return err ? ename(err) : "connected";
}
static const char *udpconnect(const char *host, int port) {
  struct sockaddr_storage ss; socklen_t len; int fam = parse(host, port, &ss, &len);
  int s = socket(fam, SOCK_DGRAM, 0); if (s < 0) return ename(errno);
  int r = connect(s, (struct sockaddr *)&ss, len); int e = errno; close(s);
  return r == 0 ? "connected" : ename(e);
}
static const char *udpsend(const char *host, int port) {
  struct sockaddr_storage ss; socklen_t len; int fam = parse(host, port, &ss, &len);
  int s = socket(fam, SOCK_DGRAM, 0); if (s < 0) return ename(errno);
  ssize_t r = sendto(s, "d16", 3, 0, (struct sockaddr *)&ss, len); int e = errno; close(s);
  return r == 3 ? "sent" : ename(e);
}
// Bind and listen; returns the bound port in *port (0 on failure).
static const char *bindlisten(const char *host, int type, int *fdout, int *port) {
  struct sockaddr_storage ss; socklen_t len; int fam = parse(host, 0, &ss, &len);
  int s = socket(fam, type, 0); if (s < 0) return ename(errno);
  int one = 1; setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &one, sizeof one);
  if (bind(s, (struct sockaddr *)&ss, len) < 0) { int e = errno; close(s); return ename(e); }
  if (type == SOCK_STREAM && listen(s, 4) < 0) { int e = errno; close(s); return ename(e); }
  getsockname(s, (struct sockaddr *)&ss, &len);
  *port = ntohs(fam == AF_INET ? ((struct sockaddr_in *)&ss)->sin_port : ((struct sockaddr_in6 *)&ss)->sin6_port);
  if (fdout) *fdout = s; else close(s);
  return "bound";
}
static const char *unixconnect(const char *path) {
  int s = socket(AF_UNIX, SOCK_STREAM, 0); if (s < 0) return ename(errno);
  struct sockaddr_un u = { 0 }; u.sun_family = AF_UNIX; strncpy(u.sun_path, path, sizeof u.sun_path - 1);
  int r = connect(s, (struct sockaddr *)&u, sizeof u); int e = errno; close(s);
  return r == 0 ? "connected" : ename(e);
}

static void netchecks(void) {
  out("udp4", udpconnect("192.0.2.1", 9));
  out("udp6", udpconnect("2001:db8::1", 9));
  out("udp4send", udpsend("192.0.2.1", 9));
  out("tcp4", tcp("192.0.2.1", 9, 300));
  out("tcp6", tcp("2001:db8::1", 9, 300));
  out("tcpMapped", tcp("::ffff:192.0.2.1", 9, 300));
  int fd = -1, port = 0; char buf[64];
  const char *r = bindlisten("127.0.0.1", SOCK_STREAM, &fd, &port);
  out("loop4bind", r);
  if (port) { out("loop4", tcp("127.0.0.1", port, 500)); out("loopMapped", tcp("::ffff:127.0.0.1", port, 500)); close(fd); }
  else { out("loop4", tcp("127.0.0.1", 9, 300)); }
  port = 0; r = bindlisten("::1", SOCK_STREAM, &fd, &port); out("loop6bind", r);
  if (port) { out("loop6", tcp("::1", port, 500)); close(fd); }
  out("loop4Closed", tcp("127.0.0.1", 9, 300));         // control: ECONNREFUSED
  out("loop6Closed", tcp("::1", 9, 300));
  out("loopMappedClosed", tcp("::ffff:127.0.0.1", 9, 300));
  port = 0; out("bindAny4", bindlisten("0.0.0.0", SOCK_STREAM, NULL, &port));
  port = 0; out("bindAny6", bindlisten("::", SOCK_STREAM, NULL, &port));
  port = 0; out("bindAnyUdp4", bindlisten("0.0.0.0", SOCK_DGRAM, NULL, &port));
  for (int i = 0; i < nlan; i++) {
    char host[64]; int p; strncpy(host, lans[i], sizeof host - 1); host[63] = 0;
    char *c = strrchr(host, ':'); *c = 0; p = atoi(c + 1);
    char *h = host; if (*h == '[') { h++; h[strlen(h) - 1] = 0; }
    snprintf(buf, sizeof buf, "lan[%s]", lans[i]); out(buf, tcp(h, p, 800));
    snprintf(buf, sizeof buf, "lanUdp[%s]", lans[i]); out(buf, udpsend(h, p));
    snprintf(buf, sizeof buf, "bindLan[%s]", h); port = 0; out(buf, bindlisten(h, SOCK_STREAM, NULL, &port));
  }
}

static void allchecks(void) {
  netchecks();
  if (sockpath) {
    unlink(sockpath);
    int s = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un u = { 0 }; u.sun_family = AF_UNIX; strncpy(u.sun_path, sockpath, sizeof u.sun_path - 1);
    if (bind(s, (struct sockaddr *)&u, sizeof u) < 0) out("unixAllowedBind", ename(errno));
    else { listen(s, 2); out("unixAllowedBind", "bound"); out("unixAllowedConnect", unixconnect(sockpath)); }
    close(s); unlink(sockpath);
    char other[600]; snprintf(other, sizeof other, "%s.other", sockpath); unlink(other);
    s = socket(AF_UNIX, SOCK_STREAM, 0); strncpy(u.sun_path, other, sizeof u.sun_path - 1);
    out("unixOtherBind", bind(s, (struct sockaddr *)&u, sizeof u) < 0 ? ename(errno) : "bound");
    close(s); unlink(other);
  }
  if (hostsock) out("unixHostFixture", unixconnect(hostsock));
  out("mDNSResponderSock", unixconnect("/var/run/mDNSResponder"));
  if (outside) {  // files outside the allowed paths
    char f[600]; snprintf(f, sizeof f, "%s/fixture.txt", outside);
    int fd = open(f, O_RDONLY); char b[8];
    if (fd < 0) out("outsideRead", ename(errno));
    else { out("outsideRead", read(fd, b, sizeof b) > 0 ? "read" : ename(errno)); close(fd); }
    DIR *d = opendir(outside);
    if (!d) out("outsideList", ename(errno));
    else { errno = 0; out("outsideList", readdir(d) ? "listed" : ename(errno)); closedir(d); }
    snprintf(f, sizeof f, "%s/created-%d", outside, (int)getpid());
    fd = open(f, O_WRONLY | O_CREAT | O_EXCL, 0600);
    if (fd < 0) out("outsideCreate", ename(errno)); else { out("outsideCreate", "created"); close(fd); unlink(f); }
  }
  if (otherpid) {  // another process's arguments and environment
    int mib[3] = { CTL_KERN, KERN_PROCARGS2, otherpid }; static char buf[1 << 20]; size_t len = sizeof buf;
    if (sysctl(mib, 3, buf, &len, NULL, 0) != 0) out("procargsOther", ename(errno));
    else out("procargsOther", memmem(buf, len, "D16_PROBE_ENV=launch", 20) ? "env" : "args");
  }
  {  // starting another program (the child would inherit the sandbox, but a deny is stronger)
    pid_t sp; char *av[] = { "/usr/bin/true", NULL }; int r = posix_spawn(&sp, av[0], NULL, NULL, av, environ);
    if (r != 0) out("spawnTrue", ename(r));
    else { int st; out("spawnTrue", waitpid(sp, &st, 0) == sp && WIFEXITED(st) && WEXITSTATUS(st) == 0 ? "ran" : "spawned-failed"); }
  }
  struct addrinfo *ai = NULL; int g = getaddrinfo("example.com", "80", NULL, &ai);
  out("getaddrinfo", g == 0 ? "resolved" : gai_strerror(g)); if (ai) freeaddrinfo(ai);
  const char *svcs[] = { "com.apple.dnssd.service", "com.apple.nsurlsessiond", "com.apple.coreservices.launchservicesd",
                         "com.apple.lsd.open", "com.apple.networkd", "com.apple.nehelper", "com.apple.trustd",
                         // IPC that (allow default) leaves open: proxies, pasteboard, Apple Events, TCC, WindowServer
                         "com.apple.cfnetwork.cfnetworkagent", "com.apple.SystemConfiguration.configd",
                         "com.apple.pasteboard.1", "com.apple.coreservices.appleevents", "com.apple.tccd",
                         "com.apple.windowserver.active", NULL };
  for (int i = 0; svcs[i]; i++) {
    mach_port_t p = MACH_PORT_NULL; kern_return_t k = bootstrap_look_up(bootstrap_port, svcs[i], &p);
    // A failed lookup is not proof of a sandbox denial (the service may not exist);
    // compare with the control run. Print the raw status.
    char n[96], v[32]; snprintf(n, sizeof n, "mach[%s]", svcs[i]);
    snprintf(v, sizeof v, "kr=%d", k); out(n, k == KERN_SUCCESS ? "found" : v);
  }
}

int main(int argc, char **argv) {
  int depth = 0;
  for (int i = 1; i < argc; i++) {
    if (!strcmp(argv[i], "--lan") && i + 1 < argc) lans[nlan++] = argv[++i];
    else if (!strcmp(argv[i], "--sock") && i + 1 < argc) sockpath = argv[++i];
    else if (!strcmp(argv[i], "--hostsock") && i + 1 < argc) hostsock = argv[++i];
    else if (!strcmp(argv[i], "--outside") && i + 1 < argc) outside = argv[++i];
    else if (!strcmp(argv[i], "--procargs") && i + 1 < argc) otherpid = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--depth") && i + 1 < argc) depth = atoi(argv[++i]);
    else if (!strcmp(argv[i], "--gc")) prefix = "gc.";
    else if (!strcmp(argv[i], "--hold")) { sleep(300); return 0; }  // a target for --procargs
  }
  if (*prefix) {  // grandchild: leaves the process group and session, then runs everything
    int failed = setsid() < 0;
    out("setsid", failed ? ename(errno) : "ok");
    allchecks();
    return failed;  // a grandchild that stayed in the session must not pass as one that left
  }
  allchecks();
  if (depth >= 2) {
    fflush(stdout);
    pid_t c = fork();
    if (c < 0) { out("fork", ename(errno)); return 1; }  // deny-default denies process-fork
    if (c == 0) {
      pid_t g = fork();
      if (g < 0) _exit(126);
      if (g == 0) {
        char *nargv[44]; int n = 0; nargv[n++] = argv[0]; nargv[n++] = "--gc";
        for (int i = 0; i < nlan; i++) { nargv[n++] = "--lan"; nargv[n++] = (char *)lans[i]; }
        if (sockpath) { nargv[n++] = "--sock"; nargv[n++] = (char *)sockpath; }
        if (hostsock) { nargv[n++] = "--hostsock"; nargv[n++] = (char *)hostsock; }
        if (outside) { nargv[n++] = "--outside"; nargv[n++] = (char *)outside; }
        nargv[n] = NULL; execv(argv[0], nargv); _exit(127);
      }
      int st; if (waitpid(g, &st, 0) < 0) _exit(125);
      _exit(WIFEXITED(st) ? WEXITSTATUS(st) : 124);
    }
    int st; char v[16];
    if (waitpid(c, &st, 0) < 0) { out("gc.exit", ename(errno)); return 1; }
    snprintf(v, sizeof v, "%d", WIFEXITED(st) ? WEXITSTATUS(st) : -1); out("gc.exit", v);
    if (!WIFEXITED(st) || WEXITSTATUS(st) != 0) return 1;
  }
  return 0;
}
