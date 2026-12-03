// Loqui's outside check of a launched engine's sandbox (macOS), using the
// kernel's policy evaluation (sandbox_check), not anything the engine reports
// about itself. Main runs it on the PID macos-engine-launcher reports and lets
// the engine run only if it is sandboxed and every operation printed here is
// denied.
// An unfiltered query gives the policy's decision for the operation as a whole.
// sandbox_check is a private libsystem_sandbox API: 0 = allowed, 1 = denied,
// anything else is an error and is printed as such.
//
//   macos-sandbox-check PID
#include <errno.h>
#include <limits.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
enum { SANDBOX_FILTER_NONE = 0 };
extern int sandbox_check(pid_t pid, const char *operation, int type, ...);

static const char *decide(int rc, const char *yes, const char *no) {
  static char b[48];
  if (rc == 0) return no;
  if (rc == 1) return yes;
  snprintf(b, sizeof b, "error(rc=%d,errno=%d)", rc, errno);
  return b;
}

int main(int argc, char **argv) {
  char *end = NULL;
  errno = 0;
  long pid = argc == 2 ? strtol(argv[1], &end, 10) : 0;
  if (argc != 2 || end == argv[1] || *end || errno || pid <= 0 || pid > INT_MAX) { fprintf(stderr, "usage: macos-sandbox-check PID\n"); return 2; }
  if (kill((pid_t)pid, 0) < 0 && errno == ESRCH) { fprintf(stderr, "no such process: %ld\n", pid); return 2; }
  errno = 0;
  printf("sandboxed=%s\n", decide(sandbox_check((pid_t)pid, NULL, SANDBOX_FILTER_NONE), "yes", "no"));
  const char *ops[] = { "network-outbound", "network-bind", "network-inbound", "mach-lookup", "file-read-data", "file-write-data", "process-fork", NULL };
  for (int i = 0; ops[i]; i++) {
    errno = 0;
    printf("%s(no filter)=%s\n", ops[i], decide(sandbox_check((pid_t)pid, ops[i], SANDBOX_FILTER_NONE), "denied", "allowed"));
  }
  return 0;
}
