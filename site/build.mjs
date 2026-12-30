// node site/build.mjs <folder>: makes emperordb.dev from docs/guide.md, examples/ and BENCHMARKS.md. Plain files, no scripts of others.
// Every page is there twice: as HTML, and as Markdown under the same address with index.md. llms.txt lists them for language models.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"

const out = process.argv[2] ?? "out/site", root = join(import.meta.dirname, ".."), read = f => readFileSync(join(root, f), "utf8")
const SITE = "https://emperordb.dev", REPO = "https://github.com/skelpo/EmperorDB", VERSION = "0.1.0"
const INSTALL = `npm install ${REPO}/releases/download/v${VERSION}/emperordb-${VERSION}.tgz`
const WHAT = "EmperorDB is a database that runs inside your program. There is no server. Your data is a folder on your disk."

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const slug = s => s.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const file = (path, text) => { const f = join(out, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }

// ---- Markdown, as much of it as our files use ----
function inline(s) {
  const kept = [], keep = h => `\u0000${kept.push(h) - 1}\u0000`
  return esc(s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`)).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, u) => keep(`<a href="${esc(u)}">`) + t + keep("</a>")))
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i])
}
const code = s => `<div class=code><button type=button>Copy</button><pre tabindex=0><code>${esc(s)}</code></pre></div>`
function html(md) {
  const lines = md.trimEnd().split("\n"), h = []
  const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()))
  for (let i = 0; i < lines.length;) {
    const l = lines[i], head = /^(#+) (.*)/.exec(l)
    if (l.trim() === "") i++
    else if (l.startsWith("```")) { const b = []; while (!lines[++i].startsWith("```")) b.push(lines[i]); i++; h.push(code(b.join("\n"))) }
    else if (l.startsWith("    ")) { const b = []; while (i < lines.length && (lines[i].startsWith("    ") || (lines[i] === "" && lines[i + 1]?.startsWith("    ")))) b.push(lines[i++].slice(4)); h.push(code(b.join("\n"))) }
    else if (head) { const n = head[1].length; h.push(`<h${n} id="${slug(head[2])}">${inline(head[2])}</h${n}>`); i++ }
    else if (l.startsWith("|")) {
      const rows = []; while (lines[i]?.startsWith("|")) rows.push(cells(lines[i++]))
      const names = rows[0], body = rows.slice(2), titled = names.some(n => n !== "")
      h.push(`<div class=scroll><table>${titled ? `<thead><tr>${names.map(c => `<th scope=col>${c}</th>`).join("")}</tr></thead>` : ""}<tbody>${body.map(r => `<tr>${r.map((c, k) => k === 0 ? `<th scope=row>${c}</th>` : `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`)
    } else if (l.startsWith("- ")) { const b = []; while (lines[i]?.startsWith("- ")) b.push(`<li>${inline(lines[i++].slice(2))}</li>`); h.push(`<ul>${b.join("")}</ul>`) }
    else { const b = []; while (i < lines.length && lines[i].trim() !== "" && !/^(#|\||- |```)/.test(lines[i])) b.push(lines[i++]); h.push(`<p>${inline(b.join(" "))}</p>`) }
  }
  return h.join("\n")
}
const contents = md => { let fenced = false; return md.split("\n").filter(l => { if (l.startsWith("```")) fenced = !fenced; return !fenced && l.startsWith("## ") }).map(l => l.slice(3)) }
// Links in the files of the repository, as they are on the site.
const links = md => md.replace(/\]\((?:\.\.\/)?(examples|BENCHMARKS\.md|docs\/guide\.md)\)/g, (_, f) => `](${{ examples: "/examples/", "BENCHMARKS.md": "/benchmarks/", "docs/guide.md": "/docs/" }[f]})`)

// ---- The pages ----
const PENGUIN = `<svg viewBox="0 0 320 420" role=img aria-label="An emperor penguin"><defs><clipPath id=b><path d="M160 70c74 0 112 84 112 184 0 92-44 140-112 140S48 346 48 254C48 154 86 70 160 70Z"/></clipPath></defs>
<ellipse cx=160 cy=404 rx=120 ry=12 fill="#e09a00"/><path d="M118 388c-22 0-44 8-44 18h72c2-10-8-18-28-18ZM202 388c22 0 44 8 44 18h-72c-2-10 8-18 28-18Z" fill="#26221c"/>
<path d="M58 176C26 214 14 262 22 312c2 10 12 10 18 2 18-26 32-66 36-108ZM262 176c32 38 44 86 36 136-2 10-12 10-18 2-18-26-32-66-36-108Z" fill="#26221c"/>
<path d="M160 70c74 0 112 84 112 184 0 92-44 140-112 140S48 346 48 254C48 154 86 70 160 70Z" fill="#14120f"/><g clip-path="url(#b)"><path d="M160 134c58 0 86 56 86 128 0 78-34 126-86 126s-86-48-86-126c0-72 28-128 86-128Z" fill="#fff"/><path d="M160 134c58 0 86 56 86 128 0 78-34 126-86 126 40-30 58-74 58-126 0-60-20-108-58-128Z" fill="#e9e6df"/><path d="M96 152c20-16 42-22 64-22s44 6 64 22c-14 26-36 40-64 40s-50-14-64-40Z" fill="#ffd257"/></g>
<path d="M160 16c42 0 68 30 68 70 0 38-26 62-68 62S92 124 92 86c0-40 26-70 68-70Z" fill="#14120f"/><path d="M98 82c14 4 22 18 20 36-1 12-8 20-14 22-10-14-14-38-6-58ZM222 82c-14 4-22 18-20 36 1 12 8 20 14 22 10-14 14-38 6-58Z" fill="#ff9d1f"/>
<path d="M146 88c4-8 24-8 28 0l-14 34Z" fill="#26221c"/><path d="M152 100l8 22 8-22Z" fill="#ff7a4d"/><circle cx=134 cy=72 r=6 fill="#fff"/><circle cx=186 cy=72 r=6 fill="#fff"/><circle cx=135 cy=73 r=3 fill="#14120f"/><circle cx=185 cy=73 r=3 fill="#14120f"/></svg>`
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#ffb81c"/><path d="M32 8c13 0 20 9 20 22 0 16-7 28-20 28S12 46 12 30C12 17 19 8 32 8Z" fill="#14120f"/><path d="M32 34c9 0 13 6 13 13 0 6-5 11-13 11s-13-5-13-11c0-7 4-13 13-13Z" fill="#fff"/><path d="M26 25h12l-6 9Z" fill="#ff7a4d"/></svg>`
const CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#14120f);--ink:light-dark(#14120f,#f4f1ea);--soft:light-dark(#5b554b,#b9b2a4);--line:light-dark(#e2ddd2,#38332b);--code:light-dark(#f5f2ea,#211e19);--gold:#ffb81c;--bar:light-dark(#b9b2a4,#6b6457);--link:light-dark(#8a4b00,#ffc64a)}
*{box-sizing:border-box;min-width:0}html{scroll-padding-top:24px}body{margin:0;background:var(--bg);color:var(--ink);font:17px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-x:clip}
header,.band{padding-inline:max(5vw,16px)}.in{max-width:1080px;margin-inline:auto}header{background:var(--gold);color:#14120f}header .in{display:flex;flex-wrap:wrap;gap:4px 24px;align-items:center;padding-block:14px}header a{color:inherit;text-decoration:none;padding:8px 0;font-weight:500}header a:hover,header a[aria-current]{text-decoration:underline;text-underline-offset:5px;text-decoration-thickness:2px}header .name{font-weight:800;font-size:20px;margin-right:auto}
.hero{background:var(--gold);color:#14120f}.hero .in{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(0,1fr);gap:40px;align-items:end;padding-top:40px}.hero h1{font-size:clamp(38px,6vw,60px);line-height:1.04;letter-spacing:-.025em;margin:0 0 20px;font-weight:800;text-wrap:balance}.hero p{font-size:clamp(19px,2.2vw,23px);line-height:1.45;margin:0 0 26px;max-width:34em}.hero .text{padding-bottom:56px}.hero svg{display:block;width:100%;max-height:420px;margin-bottom:0}
.go{display:flex;flex-wrap:wrap;gap:12px}.go a{display:inline-flex;align-items:center;min-height:48px;padding:0 22px;border-radius:10px;font-weight:650;text-decoration:none;background:#14120f;color:#fff}.go a+a{background:none;color:#14120f;box-shadow:inset 0 0 0 2px #14120f}
.band{padding-block:clamp(32px,5vw,60px)}.band+.band{border-top:1px solid var(--line)}h1,h2,h3{line-height:1.2;letter-spacing:-.015em}.page h1{font-size:clamp(32px,5vw,46px);margin:0 0 16px}h2{font-size:clamp(25px,3.2vw,32px);margin:0 0 14px}.page h2{margin-top:52px}h3{font-size:20px;margin:32px 0 8px}p,ul{max-width:44em}ul{padding-left:22px}li{margin-block:5px}a{color:var(--link)}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px 48px}.two h3{margin-top:0}.steps{list-style:none;padding:0;max-width:none;counter-reset:s}.steps li{counter-increment:s;margin-bottom:28px}.steps b{display:block;font-size:20px;margin-bottom:6px}.steps b::before{content:counter(s) ". "}
code,pre{font:14.5px/1.6 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}:not(pre)>code{background:var(--code);padding:2px 5px;border-radius:5px;overflow-wrap:anywhere}.code{position:relative;margin-block:14px}pre{margin:0;background:var(--code);border-radius:12px;padding:18px;overflow-x:auto}.code button{position:absolute;top:8px;right:8px;min-height:32px;padding:0 12px;font:600 13px system-ui,sans-serif;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--ink);cursor:pointer}.code pre{padding-top:48px}
:focus-visible{outline:3px solid light-dark(#8a4b00,#ffc64a);outline-offset:2px}.scroll{overflow-x:auto;margin-block:16px}table{border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:15.5px}th,td{text-align:left;vertical-align:top;padding:9px 20px 9px 0;border-bottom:1px solid var(--line)}tbody th{font-weight:500}thead th{color:var(--soft);font-weight:600}
.bars{display:grid;gap:12px;max-width:760px;margin-block:20px}.bars div{display:grid;grid-template-columns:6em minmax(0,1fr) 4.5em;gap:14px;align-items:center}.bars i{display:block;height:22px;min-width:3px;border-radius:0 4px 4px 0;background:var(--bar)}.bars .us i{background:var(--gold)}.bars .us span:first-child{font-weight:700}.bars span:last-child{text-align:right;font-variant-numeric:tabular-nums}
.list{display:flex;flex-wrap:wrap;gap:10px;padding:0;list-style:none;max-width:none}.list li{margin:0}.list a{display:block;padding:9px 16px;border:1px solid var(--line);border-radius:10px;color:var(--ink);text-decoration:none;font-weight:550}.list a:hover,.list a[aria-current]{background:var(--gold);color:#14120f;border-color:var(--gold)}.small{color:var(--soft);font-size:15px}footer{padding:28px max(5vw,16px);border-top:1px solid var(--line);color:var(--soft);font-size:15px}footer .in{display:flex;flex-wrap:wrap;gap:8px 24px}
@media(max-width:700px){.hero .in{grid-template-columns:minmax(0,1fr);gap:0}.hero .text{padding-bottom:24px}.hero svg{max-height:260px}.two{grid-template-columns:minmax(0,1fr)}.bars div{grid-template-columns:minmax(0,1fr) auto;gap:2px 12px}.bars i{grid-column:1/-1;grid-row:2}header .name{width:100%}table{font-size:14px}th,td{padding-right:12px}}`
const COPY = `for(const b of document.querySelectorAll('.code button'))b.onclick=async()=>{try{await navigator.clipboard.writeText(b.nextSibling.textContent);b.textContent='Copied'}catch{b.textContent='Select it'}setTimeout(()=>b.textContent='Copy',1500)}`
const NAV = [["/docs/", "Docs"], ["/examples/", "Examples"], ["/benchmarks/", "Benchmarks"], [REPO, "GitHub"]], pages = []

function page(path, title, about, body, md) {
  pages.push({ path, title, about, md })
  file(`${path.slice(1)}index.md`, md)
  file(`${path.slice(1)}index.html`, `<!doctype html>
<html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name=description content="${esc(about)}">
<link rel=canonical href="${SITE}${path}"><link rel=alternate type="text/markdown" href="${path}index.md"><link rel=icon href="/icon.svg" type="image/svg+xml"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(about)}"><meta property="og:url" content="${SITE}${path}"><meta property="og:type" content=website><link rel=stylesheet href="/style.css"></head>
<body><header><div class=in><a class=name href="/">EmperorDB</a>${NAV.map(([u, n]) => `<a href="${u}"${path.startsWith(u) ? " aria-current=page" : ""}>${n}</a>`).join("")}</div></header>
<main>${body}</main>
<footer><div class=in><span>EmperorDB ${VERSION}, MIT licence, by <a href="https://skelpo.com">Skelpo GmbH</a></span><a href="${path}index.md">This page as text</a><a href="/llms.txt">For language models</a>@@LEGAL@@</div></footer>
<script src="/copy.js"></script></body></html>
`.replace("@@LEGAL@@", process.env.LEGAL ? `<a href="${process.env.LEGAL}">Imprint</a>` : ""))
}
const doc = body => `<div class="band page"><div class=in>${body}</div></div>`

// The examples: what one needs, how to run it, the program, and what it prints.
const LIB = `the C library from the [release page](${REPO}/releases), unpacked into the folder of your program`
const env = (cmd, more = "") => [`${LIB}${more}`, `# on macOS the file is libemperordb.dylib\nEMPERORDB=$PWD/libemperordb.so ${cmd} data`]
const link = (cmd, more = "") => [`${LIB}${more}`, cmd]
const EXAMPLES = [
  ["javascript", "JavaScript", ["main.mjs"], ["Node.js 26.1 or later, Bun, or Deno", `${INSTALL}\n\nnode --experimental-ffi main.mjs data\nbun main.mjs data\ndeno run --allow-ffi --allow-env main.mjs data`]],
  ["typescript", "TypeScript with Perry", ["main.ts"], ["[Perry](https://github.com/PerryTS/perry/releases), a nightly build of 29 December 2026 or later. The database becomes part of your program", `git clone ${REPO} && cd EmperorDB\n(cd vendor/perry-native && npm install && npm run build) && npm install\nperry compile examples/typescript/main.ts -o main\n./main data`]],
  ["python", "Python", ["main.py", "emperordb.py"], env("python3 main.py")],
  ["c", "C", ["main.c"], link("cc main.c -I. -L. -lemperordb -Wl,-rpath,. -o main\n./main data")],
  ["cpp", "C++", ["main.cpp"], link("c++ -std=c++20 main.cpp -I. -L. -lemperordb -Wl,-rpath,. -o main\n./main data")],
  ["rust", "Rust", ["main.rs", "emperordb.rs"], link("rustc -O --edition 2021 main.rs -L . -l emperordb -C link-arg=-Wl,-rpath,.\n./main data")],
  ["go", "Go", ["main.go"], link('CGO_CFLAGS="-I$PWD" CGO_LDFLAGS="-L$PWD -Wl,-rpath,$PWD" go build -ldflags=-w -o main main.go\n./main data')],
  ["java", "Java", ["Main.java", "Emperor.java"], env("java --enable-native-access=ALL-UNNAMED Main.java", ", and Java 22 or later")],
  ["kotlin", "Kotlin", ["main.kt", "emperor.kt"], [`${LIB}, and Java 22 or later`, "kotlinc main.kt emperor.kt -include-runtime -jvm-target 22 -d main.jar\nEMPERORDB=$PWD/libemperordb.so java --enable-native-access=ALL-UNNAMED -cp main.jar MainKt data"]],
  ["csharp", "C#", ["Program.cs", "Emperor.cs", "main.csproj"], [`${LIB}, and .NET 10`, "dotnet build -o out main.csproj\nEMPERORDB=$PWD/libemperordb.so dotnet out/main.dll data"]],
  ["swift", "Swift", ["main.swift", "module.modulemap"], link("mkdir CEmperorDB && mv module.modulemap CEmperorDB/\nswiftc main.swift -I CEmperorDB -L . -Xlinker -rpath -Xlinker . -o main\n./main data")],
  ["ruby", "Ruby", ["main.rb", "emperordb.rb"], env("ruby main.rb")],
  ["php", "PHP", ["main.php", "emperordb.php"], env("php -d ffi.enable=1 main.php", ", with `emperordb.h` from it next to your program, and PHP 8 with FFI")],
  ["zig", "Zig", ["main.zig"], link("# on macOS add: -target aarch64-macos.15.0\nzig build-exe main.zig -lc -I. -L. -lemperordb -rpath .\n./main data", ", and Zig 0.15")],
  ["dart", "Dart", ["main.dart", "emperordb.dart"], env("dart main.dart")],
  ["lua", "Lua", ["main.lua", "emperordb.lua"], env("luajit main.lua", ", and LuaJIT")],
]
const names = new Set(readdirSync(join(root, "examples"), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name))
for (const [d] of EXAMPLES) if (!names.delete(d)) throw new Error(`no example ${d}`)
if (names.size) throw new Error(`examples that are not on the site: ${[...names]}`)
const program = (d, f) => f === "module.modulemap" ? 'module CEmperorDB {\n  header "../emperordb.h"\n  link "emperordb"\n}' : read(`examples/${d}/${f}`).trimEnd().replace(/"(\.\.\/)+js\/emperordb\.mjs"/, '"emperordb"')
const printed = read("examples/expected.txt").trimEnd()
const others = now => `<ul class=list>${EXAMPLES.map(([d, n]) => `<li><a href="/examples/${d}/"${d === now ? " aria-current=page" : ""}>${n}</a></li>`).join("")}</ul>`
for (const [d, name, files, [needs, run]] of EXAMPLES) {
  const about = `A complete ${name} program that uses EmperorDB: save settings, make a table, add rows, find them, change them, delete one.`
  const md = `# EmperorDB in ${name}\n\n${about}\n\nThe files are also [on GitHub](${REPO}/tree/main/examples/${d}).\n\n## You need\n\n${needs[0].toUpperCase() + needs.slice(1)}.\n\n## Run it\n\n\`\`\`\n${run}\n\`\`\`\n\n${files.map((f, i) => `## ${f}\n\n${i === 1 && f !== "main.csproj" ? "Copy this file next to your program. It connects " + name + " to the C library.\n\n" : ""}\`\`\`\n${program(d, f)}\n\`\`\``).join("\n\n")}\n\n## It prints\n\n\`\`\`\n${printed}\n\`\`\`\n`
  page(`/examples/${d}/`, `EmperorDB in ${name}`, about, doc(html(md) + `<h2>Other languages</h2>${others(d)}`), md)
}
{
  const about = "The same complete program in every language: save settings, make a table, add rows, find them, change them, delete one."
  const md = `# Examples\n\n${about} Each one is tested: all of them print exactly the same.\n\n${EXAMPLES.map(([d, n]) => `- [${n}](/examples/${d}/)`).join("\n")}\n\n## What they print\n\n\`\`\`\n${printed}\n\`\`\`\n`
  page("/examples/", "EmperorDB examples", about, doc(`<h1>Examples</h1><p>${about} Each one is tested: all of them print exactly the same.</p>${others("")}<h2>What they print</h2>${code(printed)}`), md)
}
{
  const guide = links(read("docs/guide.md")), header = read("include/emperordb.h").trimEnd()
  const md = `${guide.trimEnd()}\n\n## The C interface\n\nThis is the whole header, with a comment for each part. All languages except JavaScript use these functions.\n\n\`\`\`c\n${header}\n\`\`\`\n`
  const [first, ...rest] = md.split("\n")
  page("/docs/", "EmperorDB docs", "How to use EmperorDB, step by step: install, open, save, tables, queries, transactions, backup, errors, limits.",
    doc(html(first) + `<ul class=list>${contents(md).map(c => `<li><a href="#${slug(c)}">${inline(c)}</a></li>`).join("")}</ul>` + html(rest.join("\n"))), md)
}
const bench = links(read("BENCHMARKS.md"))
page("/benchmarks/", "EmperorDB benchmarks", "How fast EmperorDB is: a whole app, against SQLite, LMDB, MySQL and Postgres, in 18 language variants, on macOS and Linux, with everything needed to repeat it.",
  doc(html("# Benchmarks") + `<ul class=list>${contents(bench).map(c => `<li><a href="#${slug(c)}">${inline(c)}</a></li>`).join("")}</ul>` + html(bench.split("\n").slice(1).join("\n"))), bench)

// The start page. Its numbers come from the first table of BENCHMARKS.md.
const speed = bench.split("\n## ").find(p => p.startsWith("A whole app")).split("\n").filter(l => /^\| .*·/.test(l)).map(l => l.split("|").slice(1, -1).map(c => c.trim())).map(c => [c[0].replace(/\*\*/g, ""), Number(c[1].split("·")[0].replace(/\D/g, "")), Number(c[2].split("·")[0].replace(/\D/g, ""))])
const wanted = [["EmperorDB, TypeScript, `node:http`", "EmperorDB"], ["MySQL", "MySQL"], ["SQLite", "SQLite"], ["Postgres", "Postgres"]].map(([k, n]) => { const r = speed.find(s => s[0] === k); if (!r || !(r[1] > 0 && r[2] > 0)) throw new Error(`no numbers for ${k}`); return [n, r[1], r[2]] })
const bars = k => { const most = Math.max(...wanted.map(w => w[k])); return `<div class=bars>${[...wanted].sort((a, b) => b[k] - a[k]).map(w => `<div${w[0] === "EmperorDB" ? " class=us" : ""} title="${w[0]}: ${w[k].toLocaleString("en")} requests per second"><span>${w[0]}</span><i style="width:${(100 * w[k] / most).toFixed(1)}%"></i><span>${w[k].toLocaleString("en")}</span></div>`).join("")}</div>` }
const SAMPLE = `import { open } from "emperordb"

// Your database is the folder "data"
const db = open("data")

// A table with an id, a title and views, sorted by views
const posts = db.table("posts",
  "id i64, title text, views i32 = 0; index views desc")

// Add a row, change it, read it
const id = posts.insert({ title: "Hello" })
posts.update(id, { views: 10 })
console.log(posts.get(id))

// All rows, most views first
for (const post of posts.where("views desc")) {
  console.log(post.title, post.views)
}

// Now it is safe, even if the power fails
db.commit()
db.close()`
const YES = ["You want to save data without running a database server.", "One program works with the data: a web app, a command line tool, a desktop app, a device.", "You want it fast, and safe when the power fails."]
const NO = ["You need SQL or joins. Use SQLite or Postgres.", "Several programs or servers must change the data at the same time. Use Postgres or MySQL.", "You need Windows. It is not there yet.", "You cannot accept a young project. This is version 0.1, and the format of the files can still change."]
const FAIR = "Requests per second of the same small web app, measured on an Apple M1. EmperorDB runs inside the app, and there the app is compiled; the others are used from Node.js. That is part of the difference."
const SAFE = "After `commit()` your changes are on the disk. We test that by killing the program while it writes, 30,000 times on macOS and 30,000 times on Linux. No confirmed change was lost. We also test power failures, full disks and damaged files, with simulated disks."
const YOU = `EmperorDB is written in TypeScript and compiled to a small native library with [Perry](https://github.com/PerryTS/perry). It is as fast as the same engine written in Rust. It is open source under the MIT licence.`
const home = `# EmperorDB

${WHAT}

It works with JavaScript, Python, C, Rust, Go, Java and many other languages, on macOS and Linux.

## What it looks like

\`\`\`js
${SAMPLE}
\`\`\`

## Start in three steps

1. Install it (Node.js 26.1 or later, Bun, or Deno): \`${INSTALL}\`
2. Save the code above as \`main.mjs\`.
3. Run it: \`node --experimental-ffi main.mjs\`

For other languages, download the C library from ${REPO}/releases, unpack it into the folder of your program, and copy the example of your language: ${SITE}/examples/

## Use it when

${YES.map(x => `- ${x}`).join("\n")}

## Do not use it when

${NO.map(x => `- ${x}`).join("\n")}

## Is it fast?

${FAIR}

| | Only reading | 5 % of the requests save |
|---|---|---|
${wanted.map(w => `| ${w[0]} | ${w[1].toLocaleString("en")} | ${w[2].toLocaleString("en")} |`).join("\n")}

All measurements, also those where others are faster: ${SITE}/benchmarks/

## Is it safe?

${SAFE}

## Who makes it?

${YOU}
`
page("/", "EmperorDB: a database inside your program", WHAT + " For JavaScript, Python, C, Rust, Go, Java and more.", `<div class="band hero" style="padding-block:0"><div class=in><div class=text><h1>A database that lives inside your program</h1><p>No server. Your data is a folder on your disk. Works with JavaScript, Python, C, Rust, Go, Java and many more.</p><div class=go><a href="#start">Start in three steps</a><a href="/docs/">Read the docs</a></div></div>${PENGUIN}</div></div>
<div class=band><div class=in><h2>What it looks like</h2>${code(SAMPLE)}</div></div>
<div class=band id=start><div class=in><h2>Start in three steps</h2><ol class=steps><li><b>Install it</b>For Node.js 26.1 or later, Bun, or Deno.${code(INSTALL)}</li><li><b>Save the code above as main.mjs</b></li><li><b>Run it</b>${code("node --experimental-ffi main.mjs")}</li></ol><h3>Another language?</h3><p>Download the C library from the <a href="${REPO}/releases">release page</a>, unpack it into the folder of your program, and copy the example of your language.</p>${others("")}</div></div>
<div class=band><div class="in two"><div><h2>Use it when</h2><ul>${YES.map(x => `<li>${inline(x)}</li>`).join("")}</ul></div><div><h2>Do not use it when</h2><ul>${NO.map(x => `<li>${inline(x)}</li>`).join("")}</ul></div></div></div>
<div class=band><div class=in><h2>Is it fast?</h2><p>${FAIR}</p><div class=two><div><h3>Only reading</h3>${bars(1)}</div><div><h3>5 % of the requests save</h3>${bars(2)}</div></div><p><a href="/benchmarks/">All measurements</a>, also those where others are faster.</p></div></div>
<div class=band><div class="in two"><div><h2>Is it safe?</h2><p>${inline(SAFE)}</p></div><div><h2>Who makes it?</h2><p>${inline(YOU)}</p></div></div></div>`, home)

file("style.css", CSS); file("copy.js", COPY); file("icon.svg", ICON)
const order = ["/", "/docs/", "/benchmarks/", "/examples/", ...EXAMPLES.map(([d]) => `/examples/${d}/`)].map(p => pages.find(x => x.path === p))
file("llms.txt", `# EmperorDB\n\n> ${WHAT} For JavaScript, Python, C, Rust, Go, Java and more, on macOS and Linux. Version ${VERSION}, MIT licence.\n\nEverything on one page: ${SITE}/llms-full.txt\n\n## Pages\n\n${order.map(p => `- [${p.title}](${SITE}${p.path}index.md): ${p.about}`).join("\n")}\n\n## Source\n\n- [Repository](${REPO})\n`)
file("llms-full.txt", order.map(p => `<!-- ${SITE}${p.path} -->\n\n${p.md.trimEnd()}\n`).join("\n\n"))
file("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`)
file("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${order.map(p => `<url><loc>${SITE}${p.path}</loc></url>`).join("")}</urlset>\n`)
file("404.html", `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Not found</title><link rel=stylesheet href="/style.css"><div class="band page"><div class=in><h1>This page does not exist</h1><p><a href="/">Go to the start page</a></p></div></div></html>\n`)
// Every link inside the site must lead somewhere.
const there = new Set(order.map(p => p.path)); let bad = 0
for (const p of order) { const h = readFileSync(join(out, p.path, "index.html"), "utf8"), ids = new Set([...h.matchAll(/ id="?([^">\s]+)/g)].map(m => m[1])); for (const [, u] of h.matchAll(/href="([^"]+)"/g)) if (u.startsWith("#") ? !ids.has(u.slice(1)) : !/^https?:/.test(u) && !there.has(u) && !/^\/(style\.css|icon\.svg|llms\.txt)$/.test(u) && !u.endsWith("index.md")) { console.log(`${p.path}: ${u} leads nowhere`); bad = 1 } }
console.log(`${order.length} pages in ${out}`); process.exit(bad)
