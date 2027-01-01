# server/plants.py <server sources> <perry> <empty folder>: mistakes in the server that server/test.mjs must find.
import concurrent.futures as cf, os, shutil, subprocess, sys
here, perry, work = [os.path.abspath(x) for x in sys.argv[1:4]]
P = [("server/loop.ts", "  c.right = service.right\n", ""), ("server/loop.ts", "BACKUP && allowed(service.right, BACKUP)", "BACKUP"), ("src/net.ts", "chmod(name, 0x180) === 0 && ", ""),
 ("server/loop.ts", "    if (s.held > 0 && e.seq === e.durable) release(s, true)", "    if (s.held > 5000) release(s, true)"), ("server/loop.ts", "size + 4 > c.b!.length) {", "size > c.b!.length) {"),
 ("server/loop.ts", "    c.safe -= c.from\n", ""), ("server/loop.ts", "  if (status === OK && s.backing) status = IN_USE\n", ""), ("server/loop.ts", "b[from] === 46 ? BAD", "b[from] === 0 ? BAD"), ("server/loop.ts", "  if (bad) {", "  if (false) {"),
 ("server/loop.ts", "  c.backing = false\n  emptyOut", "  emptyOut"), ("server/loop.ts", "        turn(s, i)\n      }\n      rest(s, 0n)\n", "        turn(s, i)\n      }\n"), ("server/loop.ts", "else if (c.covered > c.safe) c.safe = c.covered", "else if (false) c.safe = c.covered"),
 ("server/loop.ts", "  if (parent && !interest(s.poll!, 0, 0, READ, END)) return null\n", ""),
 ("server/loop.ts", "const left = s.patient && s.held < s.expected ? patience(s) : 0n", "const left = s.patient && s.queueAt === s.queueEnd && s.held < s.expected ? patience(s) : 0n"),
 ("server/loop.ts", "s.patient = s.back >= 0n && Number(s.back)", "s.patient = s.back < 0n && Number(s.back)"),
 # long queries
 ("server/loop.ts", "const WORK: u32 = 2000, WORK_ALONE: u32 = 20000", "const WORK: u32 = 0, WORK_ALONE: u32 = 0"), ("server/loop.ts", "if (!receive(s, i) || c.last) {", "if (!receive(s, i)) {"), ("server/loop.ts", "  if (c.long !== null) dropLong(s.service!, c.long!)\n", ""),
 ("server/loop.ts", "    if (s.service!.longs !== null) continue\n", ""), ("server/loop.ts", "  addAnswers(s, i)\n  if (!send(s, i)) drop(s, i)\n  else enqueue(s, i)\n", "  addAnswers(s, i)\n  if (!send(s, i)) drop(s, i)\n"),
 # the gate
 ("server/main.ts", "  process.on(\"SIGINT\", () => {})\n  process.on(\"SIGTERM\", () => {})\n", ""),
 ("server/main.ts", "    if (gates === 1) { then(); return }\n    const probe", "    if (gates > 0) { then(); return }\n    const probe"),
 ("server/main.ts", "    g.on(\"exit\", () => fail(\"a gate has stopped\"))\n", ""),
 ("server/main.ts", "  process.stdin.on(\"end\", () => process.exit(0))\n", ""),
 ("server/gate.ts", "if (app === undefined || inside", "if (inside"), ("server/gate.ts", "a => a.key === key)", "a => true)"), ("server/gate.ts", 'minVersion: "TLSv1.3"', 'minVersion: "TLSv1.2"'),
 ("server/gate.ts", "17, app.right", "17, 3"), ("server/gate.ts", "a.key === app.key && a.right === app.right)) c.destroy()", "a.key === app.key || a.key !== \"\")) c.destroy()"), ("server/gate.ts", "  setInterval(again, 1000)\n", ""), ("server/gate.ts", "handshakeTimeout: 10_000", "handshakeTimeout: 100_000"),
 ("server/gate.ts", 'access = { secret: "", apps: [] }; console', "console"), ("server/access.ts", "right < 1 || ", ""), ("server/access.ts", '"wx", 0o600', '"wx", 0o644'),
 ("server/answer.ts", "less, down === 1) !== OK", "less, false) !== OK"), ("server/answer.ts", "what, less, op, v) !== OK", "what, -1, op, v) !== OK"), ("js/client.mjs", "value(total).u8(op)", "value(total).u8(1)"),
 ("js/client.mjs", "if (!known) c.end(", "if (false) c.end("), ("server/main.ts", 'process.exit(code || (c ?? 1))', 'void c')]
# Several gates are only there on Linux.
if sys.platform != "linux": P = [p for p in P if p[0] != "server/main.ts" or "code ||" in p[1]]
def one(i):
    f, a, b = P[i]; d = f"{work}/{i}"; shutil.copytree(here, d, symlinks=True, ignore=shutil.ignore_patterns("out", ".git", "node_modules")); os.symlink(here + "/node_modules", d + "/node_modules")
    s = open(f"{d}/{f}").read()
    if s.count(a) != 1: return f"{i}: {s.count(a)} times: {a!r}"
    open(f"{d}/{f}", "w").write(s.replace(a, b))
    c = subprocess.run([perry, "compile", "server/main.ts", "-o", "server.out"], cwd=d, capture_output=True, text=True)
    if c.returncode: return f"{i}: not compiled: {[x for x in c.stdout.splitlines() + c.stderr.splitlines() if 'rror' in x][:2]}"
    # A mistake in the gate can only show over the network.
    ways = ["network"] if f != "server/loop.ts" and f != "src/net.ts" else ["local", "network"]; r = [subprocess.run(["node", "server/test.mjs", d + "/server.out", d + "/" + w, w], cwd=d, capture_output=True, text=True).returncode for w in ways]; shutil.rmtree(d)
    return None if any(r) else f"{i} MISSED {a!r}"
with cf.ThreadPoolExecutor(6) as x: bad = [r for r in x.map(one, range(len(P))) if r]
print(f"{len(P)} mistakes, {len(bad)} not found", *bad, sep="\n"); sys.exit(bool(bad))
