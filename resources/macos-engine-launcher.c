// Loqui's engine launcher (macOS). Main spawns this instead of a local engine:
//
//   macos-engine-launcher -C WORK PROFILE.sb KEY=VALUE... -- ENGINE [ARGS...]
//
// with a control channel on fd 3. The launcher
//   1. reads the profile and changes to WORK (getcwd is denied outside WORK);
//   2. applies the profile to itself with sandbox_init_with_parameters, or exits 70;
//   3. writes "sandboxed PID\n" on fd 3 and blocks;
//   4. execs ENGINE only after main writes exactly "exec\n". EOF, any other bytes,
//      or a read error exit 71 without exec (other bytes also get "no-exec" back).
// fd 3 is close-on-exec, so the engine never holds it. After the go-ahead, every
// failure writes "exec-failed REASON" before exiting 72, so EOF on fd 3 with no
// such line means the exec succeeded. The sandbox cannot be removed, and it
// carries across exec, so the PID main checked is the engine.
// sandbox_init_with_parameters is a private libsystem_sandbox API. Main checks
// the result from outside with macos-sandbox-check before it says "exec".
// See docs/security/native-isolation-spike.md, "The pre-exec handshake".
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

extern int sandbox_init_with_parameters(const char *profile, uint64_t flags, const char *const parameters[], char **errorbuf);
extern void sandbox_free_error(char *errorbuf);

enum { CTL = 3, MAXPARAMS = 16 };

static int fail(int code, const char *what, const char *detail) {
  fprintf(stderr, "launcher: %s%s%s\n", what, detail ? ": " : "", detail ? detail : "");
  return code;
}

static char *slurp(const char *path) {
  FILE *f = fopen(path, "r");
  if (!f) return NULL;
  size_t cap = 4096, n = 0;
  char *buf = malloc(cap);
  for (size_t r; buf && (r = fread(buf + n, 1, cap - n - 1, f)) > 0;) {
    n += r;
    if (n + 1 == cap) buf = realloc(buf, cap *= 2);
  }
  fclose(f);
  if (buf) buf[n] = 0;
  return buf;
}

int main(int argc, char **argv) {
  const char *cwd = NULL, *params[2 * MAXPARAMS + 1];
  int np = 0, i = 1;
  if (i + 1 < argc && !strcmp(argv[i], "-C")) { cwd = argv[i + 1]; i += 2; }
  if (i >= argc) return fail(64, "usage: macos-engine-launcher -C WORK PROFILE.sb KEY=VALUE... -- ENGINE [ARGS...]", NULL);
  const char *profilePath = argv[i++];
  for (; i < argc && strcmp(argv[i], "--"); i++) {
    char *eq = strchr(argv[i], '=');
    if (!eq || eq == argv[i] || np == 2 * MAXPARAMS) return fail(64, "bad parameter", argv[i]);
    *eq = 0;
    params[np++] = argv[i];
    params[np++] = eq + 1;
  }
  params[np] = NULL;
  if (i + 1 >= argc) return fail(64, "missing -- ENGINE", NULL);
  char **engine = argv + i + 1;

  if (fcntl(CTL, F_GETFD) < 0) return fail(64, "no control channel on fd 3", NULL);
  char *profile = slurp(profilePath);
  if (!profile) return fail(70, "cannot read profile", strerror(errno));
  if (!cwd || chdir(cwd) < 0) return fail(70, "cannot change to WORK", cwd ? strerror(errno) : "no -C");

  char *err = NULL;
  if (sandbox_init_with_parameters(profile, 0, params, &err) != 0) {
    fail(70, "sandbox_init_with_parameters failed", err);
    if (err) sandbox_free_error(err);
    return 70;
  }
  free(profile);

  if (dprintf(CTL, "sandboxed %d\n", (int)getpid()) < 0) return fail(71, "control write failed", strerror(errno));
  // Read one line, byte by byte so nothing past it is consumed; it must be "exec".
  char ack[16];
  size_t got = 0;
  for (;;) {
    ssize_t r = read(CTL, ack + got, 1);
    if (r < 0 && errno == EINTR) continue;
    if (r <= 0) return fail(71, "no go-ahead from main", r == 0 ? "EOF" : strerror(errno));
    if (ack[got] == '\n' || ++got == sizeof ack) break;
  }
  if (got != 4 || memcmp(ack, "exec", 4)) {
    dprintf(CTL, "no-exec unexpected go-ahead bytes\n");
    return fail(71, "unexpected go-ahead bytes", NULL);
  }

  if (fcntl(CTL, F_SETFD, FD_CLOEXEC) < 0) {
    dprintf(CTL, "exec-failed fcntl %s\n", strerror(errno));
    return fail(72, "cannot set close-on-exec on fd 3", strerror(errno));
  }
  execv(engine[0], engine);
  int e = errno;
  dprintf(CTL, "exec-failed %s\n", strerror(e));
  return fail(72, "exec failed", strerror(e));
}
