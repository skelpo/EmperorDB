# server/plants.py <server sources> <perry> <empty folder>: mistakes in the server that server/test.mjs must find.
import concurrent.futures as cf, os, shutil, subprocess, sys
here, perry, work = [os.path.abspath(x) for x in sys.argv[1:4]]
P = [("server/loop.ts", "  c.at = PROOF\n", "  c.at = 0\n"), ("server/loop.ts", "s.now + LOGIN", "s.now + 1000n * LOGIN"), ("server/loop.ts", "  c.deadline = s.now + SECOND\n", "  c.deadline = s.now\n"),
 ("server/loop.ts", "    if (s.held > 0 && e.seq === e.durable) release(s, true)", "    if (s.held > 5000) release(s, true)"), ("server/loop.ts", "size + 4 > c.b!.length) {", "size > c.b!.length) {"),
 ("server/loop.ts", "    c.safe -= c.from\n", ""), ("server/loop.ts", "  if (status === OK && s.backing) status = IN_USE\n", ""), ("server/loop.ts", "b[from] === 46 ? BAD", "b[from] === 0 ? BAD"), ("server/loop.ts", "  if (bad) {", "  if (false) {"),
 ("server/loop.ts", "  c.backing = false\n  emptyOut", "  emptyOut"), ("server/login.ts", "return timingSafeEqual(createHash(\"sha256\").update(client).digest(), l.stored) ?", "return said.length > 0 ?"), ("server/login.ts", '"wx", 0o600', '"wx", 0o644'),
 ("server/loop.ts", "        if (c.phase === PROVING) return i >>> 0\n      }\n      rest(s, 0n)\n", "        if (c.phase === PROVING) return i >>> 0\n      }\n"),
 ("server/loop.ts", "else if (c.covered > c.safe) c.safe = c.covered", "else if (false) c.safe = c.covered")]
def one(i):
    f, a, b = P[i]; d = f"{work}/{i}"; shutil.copytree(here, d, symlinks=True, ignore=shutil.ignore_patterns("out", ".git", "node_modules")); os.symlink(here + "/node_modules", d + "/node_modules")
    s = open(f"{d}/{f}").read()
    if s.count(a) != 1: return f"{i}: {s.count(a)} times: {a!r}"
    open(f"{d}/{f}", "w").write(s.replace(a, b))
    c = subprocess.run([perry, "compile", "server/main.ts", "-o", "server.out"], cwd=d, capture_output=True, text=True)
    if c.returncode: return f"{i}: not compiled: {[x for x in c.stdout.splitlines() + c.stderr.splitlines() if 'rror' in x][:2]}"
    r = subprocess.run(["node", "server/test.mjs", d + "/server.out", d + "/data"], cwd=d, capture_output=True, text=True, env={**os.environ, "QUICK": "1"}); shutil.rmtree(d)
    return None if r.returncode else f"{i} MISSED {a!r}"
with cf.ThreadPoolExecutor(6) as x: bad = [r for r in x.map(one, range(len(P))) if r]
print(f"{len(P)} mistakes, {len(bad)} not found", *bad, sep="\n"); sys.exit(bool(bad))
