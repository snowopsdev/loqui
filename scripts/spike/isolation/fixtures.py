# Host-side fixtures, run unsandboxed: a TCP listener on each given address, and a
# Unix socket listener. Logs every accepted connection so a reach can't go unseen.
# A peer is logged as "self" when it is one of this host's fixture addresses and
# "other" otherwise, so no outside address ever reaches the published log.
import socket, sys, threading, os, time
addrs, upath = sys.argv[1].split(","), sys.argv[2]
def serve(s, label):
    while True:
        c, a = s.accept()
        peer = "unix" if not a else ("self" if a[0] in addrs else "other")
        print(f"ACCEPT {label} from {peer}", flush=True); c.close()
for a in addrs:
    fam = socket.AF_INET6 if ":" in a else socket.AF_INET
    s = socket.socket(fam, socket.SOCK_STREAM); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind((a, 47811)); s.listen(8); threading.Thread(target=serve, args=(s, a), daemon=True).start()
    print(f"LISTEN {a}:47811", flush=True)
if os.path.exists(upath): os.unlink(upath)
u = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM); u.bind(upath); u.listen(8)
threading.Thread(target=serve, args=(u, "unix"), daemon=True).start()
print(f"LISTEN {upath}", flush=True)
time.sleep(float(sys.argv[3]) if len(sys.argv) > 3 else 120)
