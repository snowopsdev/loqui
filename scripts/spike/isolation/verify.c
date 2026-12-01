// Main-side check of another process's sandbox, using the kernel's policy
// evaluation (sandbox_check), not anything the child reports about itself.
#include <stdio.h>
#include <stdlib.h>
#include <sys/types.h>
enum { SANDBOX_FILTER_NONE = 0, SANDBOX_FILTER_PATH = 1 };
extern int sandbox_check(pid_t pid, const char *operation, int type, ...);
int main(int argc, char **argv) {
  pid_t pid = atoi(argv[1]);
  printf("sandboxed=%s\n", sandbox_check(pid, NULL, SANDBOX_FILTER_NONE) ? "yes" : "no");
  const char *ops[] = { "network-outbound", "network-bind", "network-inbound", "mach-lookup", "file-read-data", NULL };
  for (int i = 0; ops[i]; i++) printf("%s(no filter)=%s\n", ops[i], sandbox_check(pid, ops[i], SANDBOX_FILTER_NONE) ? "denied" : "allowed");
  return 0;
}
