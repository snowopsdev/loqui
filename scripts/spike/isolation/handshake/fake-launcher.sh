#!/bin/bash
# Test only. Speaks the launcher's protocol but never applies a sandbox, so its
# "sandboxed PID" line is a lie. Main must refuse it from its own sandbox_check.
while [ $# -gt 0 ] && [ "$1" != -- ]; do shift; done; shift
echo "sandboxed $$" >&3
IFS= read -r -u 3 go && [ "$go" = exec ] && exec "$@" 3>&-
exit 71
