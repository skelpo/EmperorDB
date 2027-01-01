// node site/build.mjs <folder>: makes emperordb.dev from docs/guide.md, examples/ and BENCHMARKS.md. Plain files, no scripts of others.
// Every page is there twice: as HTML, and as Markdown under the same address with index.md. llms.txt lists them for language models.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { createHash } from "node:crypto"

const out = process.argv[2] ?? "out/site", root = join(import.meta.dirname, ".."), read = f => readFileSync(join(root, f), "utf8")
const SITE = "https://emperordb.dev", REPO = "https://github.com/skelpo/EmperorDB", VERSION = "0.3.0"
const INSTALL = "npm install emperordb"
const WHAT = "Embed EmperorDB in your app or share one database through a standalone server. Compare both modes in nine frameworks."

const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const slug = s => s.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")
const file = (path, text) => { const f = join(out, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text) }

// ---- Markdown, as much of it as our files use ----
function inline(s) {
  const kept = [], keep = h => `\u0000${kept.push(h) - 1}\u0000`
  return esc(s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`)).replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, u) => keep(`<a href="${esc(u)}">`) + t + keep("</a>")))
    .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i])
}
// ---- Colours for code: comments, text, numbers, keywords and calls. Made here, so the pages need no script for it. ----
const NAMES = { javascript: "js", mjs: "js", typescript: "ts", py: "python", h: "c", rs: "rust", kt: "kotlin", cs: "csharp", rb: "ruby" }
const WORDS = {
  js: "as async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof let new null of return static switch this throw true try typeof undefined var void while yield",
  python: "and as assert break class continue def del elif else except False finally for from if import in is lambda None not or pass raise return True try while with yield",
  c: "bool break case char const continue default do double else enum extern false float for goto if int long return short signed sizeof static struct switch true typedef union unsigned void while NULL",
  rust: "as break const continue crate else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct trait true type unsafe use where while",
  go: "break case chan const continue default defer else fallthrough for func go goto if import interface map nil package range return select struct switch true false type var",
  java: "abstract boolean break byte case catch char class continue default do double else enum extends false final finally float for if implements import instanceof int interface long new null package private protected public return short static super switch this throw throws true try var void while",
  kotlin: "as break class continue do else false for fun if import in interface is null object package private return super this throw true try val var when while",
  csharp: "as bool break byte case catch class const continue default do double else enum false finally fixed for foreach if in int interface internal is long namespace new null out private protected public readonly ref return static string struct switch this throw true try unsafe using var void while",
  swift: "as break case catch class continue default defer do else enum extension false for func guard if import in init let nil private public return self static struct switch throw throws true try var while",
  ruby: "and begin break case class def do else elsif end ensure false for if in module next nil not or require require_relative rescue return self then true unless until when while yield",
  php: "as break case catch class const continue default do echo else elseif false finally for foreach function if new null private public require return static switch throw true try use while",
  zig: "break catch comptime const continue defer else enum error export extern false fn for if null orelse pub return struct switch true try undefined unreachable var while",
  dart: "as async await break case catch class const continue default do else enum extends false final finally for if import in is late new null return static super switch this throw true try var void while",
  lua: "and break do else elseif end false for function if in local nil not or repeat return then true until while",
}
WORDS.ts = WORDS.js + " declare enum implements interface readonly type"
WORDS.cpp = WORDS.c + " auto catch class constexpr delete namespace new nullptr private public template this throw try using"
const GRAMMARS = {}
function grammar(lang) {
  const is = list => list.split(" ").includes(lang), comments = [], texts = []
  if (lang === "sh") return GRAMMARS.sh ??= { find: /(?<c>(?<=^|[ \t])#[^\n]*)/gm, words: new Set() }
  if (!WORDS[lang]) return null
  if (GRAMMARS[lang]) return GRAMMARS[lang]
  if (is("python ruby php")) comments.push("(?<=^|[ \\t])#[^\\n]*")
  if (lang === "lua") comments.push("--[^\\n]*")
  if (!is("python ruby lua")) comments.push("\\/\\/[^\\n]*", "\\/\\*[\\s\\S]*?\\*\\/")
  if (lang === "python") texts.push('"""[\\s\\S]*?"""')
  texts.push('"(?:[^"\\\\\\n]|\\\\.)*"')
  // In the other languages '…' is one character, and in Rust ' also starts a lifetime.
  texts.push(is("js ts python ruby php lua dart") ? "'(?:[^'\\\\\\n]|\\\\.)*'" : "'(?:\\\\[^'\\n]{1,9}|[^'\\\\\\n])'")
  if (is("js ts go")) texts.push("`(?:[^`\\\\]|\\\\[\\s\\S])*`")
  const find = new RegExp(`(?<c>${comments.join("|")})|(?<s>${texts.join("|")})${is("c cpp") ? "|(?<k>^[ \\t]*#[ \\t]*[a-z]+)" : ""}|(?<n>\\b(?:0[xXbo][\\da-fA-F_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)\\w*)|(?<w>[A-Za-z_$][\\w$]*)`, "gm")
  return GRAMMARS[lang] = { find, words: new Set(WORDS[lang].split(" ")) }
}
// A block without a language: JavaScript when it looks like it, else only the # comments of a command line.
const guess = s => /^(import |const |let |for \(|\/\/ )/m.test(s) ? "js" : /^# /m.test(s) ? "sh" : ""
function colour(s, lang) {
  const g = grammar(NAMES[lang] ?? lang)
  if (!g) return esc(s)
  // One span for each line of a token, so that a line can still be marked as a whole.
  const span = (kind, text) => text.split("\n").map(l => l && `<span class=${kind}>${esc(l)}</span>`).join("\n")
  let h = "", at = 0
  for (const m of s.matchAll(g.find)) {
    const { c, s: text, k, n, w } = m.groups
    const kind = c != null ? "c" : text != null ? "s" : k != null ? "k" : n != null ? "n" : g.words.has(w) ? "k" : s[m.index + w.length] === "(" ? "f" : ""
    h += esc(s.slice(at, m.index)) + (kind ? span(kind, m[0]) : esc(m[0])); at = m.index + m[0].length
  }
  return h + esc(s.slice(at))
}
const pre = (s, lang = guess(s), highlight) => {
  const raw = s.split("\n"), lines = colour(s, lang).split("\n").map((line, i) => highlight?.test(raw[i]) ? `<mark>${line}</mark>` : line)
  return `<pre tabindex=0><code>${lines.join("\n")}</code></pre>`
}
const code = (s, lang, highlight) => `<div class=code><button type=button>Copy</button>${pre(s, lang, highlight)}</div>`
function html(md) {
  const lines = md.trimEnd().split("\n"), h = []
  const cells = l => l.trim().replace(/^\||\|$/g, "").split("|").map(c => inline(c.trim()))
  for (let i = 0; i < lines.length;) {
    const l = lines[i], head = /^(#+) (.*)/.exec(l)
    if (l.trim() === "") i++
    else if (l.startsWith("```")) { const b = [], lang = l.slice(3).trim(); while (!lines[++i].startsWith("```")) b.push(lines[i]); i++; h.push(code(b.join("\n"), lang || undefined)) }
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
const links = md => md.replace(/\]\((?:\.\.\/)?(examples|BENCHMARKS\.md|(?:docs\/)?guide\.md|https:\/\/github\.com\/skelpo\/EmperorDB\/blob\/main\/docs\/server\.md)\)/g, (_, f) => `](${{ examples: "/examples/", "BENCHMARKS.md": "/benchmarks/", "docs/guide.md": "/docs/", "guide.md": "/docs/" }[f] ?? "/server/"})`)

// ---- The pages ----
const ICON = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#ffb81c"/><path d="M32 8c13 0 20 9 20 22 0 16-7 28-20 28S12 46 12 30C12 17 19 8 32 8Z" fill="#14120f"/><path d="M32 34c9 0 13 6 13 13 0 6-5 11-13 11s-13-5-13-11c0-7 4-13 13-13Z" fill="#fff"/><path d="M26 25h12l-6 9Z" fill="#ff7a4d"/></svg>`
// The header and the top of the start page are dark in both modes: color-scheme makes light-dark() choose there.
const CSS = `:root{color-scheme:light dark;--bg:light-dark(#fff,#12110e);--ink:light-dark(#17150f,#f3f0e9);--soft:light-dark(#5f5a50,#aea798);--line:light-dark(#e6e1d6,#2e2a23);--code:light-dark(#f7f5f0,#1b1915);--gold:#ffb81c;--tint:light-dark(#fff0c7,#40300c);--bar:light-dark(#cfc9bc,#575144);--link:light-dark(#8a4b00,#ffc64a);--c1:light-dark(#6b665c,#9a9385);--c2:light-dark(#166534,#8fd6a0);--c3:light-dark(#a2400b,#ffb86b);--c4:light-dark(#6d28d9,#c4a7ff);--c5:light-dark(#1d4ed8,#8cb8ff)}
*{box-sizing:border-box;min-width:0}html{scroll-padding-top:84px;-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16.5px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;overflow-x:clip;-webkit-font-smoothing:antialiased}
header,.band,footer{padding-inline:max(5vw,20px)}.in{max-width:1120px;margin-inline:auto}
header,.hero{color-scheme:dark;color:var(--ink)}
header{position:sticky;top:0;z-index:5;background:#12110ef2;backdrop-filter:blur(10px);border-bottom:1px solid var(--line)}
header .in{display:flex;flex-wrap:wrap;gap:0 28px;align-items:center;min-height:60px}
header a{color:var(--soft);text-decoration:none;font-size:15px;font-weight:500;padding:8px 0;white-space:nowrap}
header a:hover{color:#fff}header a[aria-current]{color:#fff;box-shadow:inset 0 -2px var(--gold)}
header .name{display:flex;align-items:center;gap:10px;margin-right:auto;color:#fff;font-weight:700;font-size:18px;letter-spacing:-.01em}header .name svg{width:28px;height:28px}
.band{padding-block:clamp(48px,7vw,84px)}.band+.band{border-top:1px solid var(--line)}
.hero{padding-block:0;background:radial-gradient(60% 90% at 88% 0%,#ffb81c24,transparent 70%),var(--bg)}
.hero .in{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:56px;align-items:center;padding-block:clamp(48px,8vw,104px)}
.hero h1{font-size:clamp(38px,5.2vw,62px);line-height:1.05;letter-spacing:-.035em;font-weight:750;margin:0 0 22px}.hero h1 span{display:block;color:var(--gold)}
.hero p{font-size:clamp(18px,1.8vw,20px);line-height:1.55;color:#c9c2b3;margin:0 0 30px;max-width:30em}.hero .meta{font-size:14px;color:var(--soft);margin:26px 0 0}
.go{display:flex;flex-wrap:wrap;gap:12px}.go a{display:inline-flex;align-items:center;min-height:46px;padding:0 20px;border-radius:10px;font-weight:650;font-size:16px;text-decoration:none;background:var(--gold);color:#17150f}.go a:hover{background:#ffc94d}
.go a+a{background:none;color:var(--ink);box-shadow:inset 0 0 0 1px #57503f}.go a+a:hover{background:#ffffff14}
.window{border:1px solid var(--line);border-radius:14px;background:var(--code);box-shadow:0 30px 60px -20px #000c;overflow:hidden}
.window b{display:block;padding:11px 18px;border-bottom:1px solid var(--line);font:500 13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--soft)}
.window pre{border:0;border-radius:0;background:none;padding:18px;white-space:pre-wrap;overflow-wrap:anywhere}
h1,h2,h3{line-height:1.2;letter-spacing:-.02em;text-wrap:balance}h2{font-size:clamp(26px,3vw,34px);font-weight:700;margin:0 0 14px}h3{font-size:19px;letter-spacing:-.01em;margin:32px 0 8px}
p,ul{max-width:44em}ul{padding-left:22px}li{margin-block:5px}a{color:var(--link);text-underline-offset:3px;text-decoration-thickness:1px}.lead{font-size:18px;color:var(--soft)}
.small{color:var(--soft);font-size:15px}
.two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:24px 40px}.two h3{margin-top:0}
.page{padding-block:clamp(32px,5vw,56px) 80px}.cols{display:grid;grid-template-columns:210px minmax(0,1fr);gap:64px;align-items:start}article{max-width:780px}
.page h1{font-size:clamp(32px,4.4vw,44px);letter-spacing:-.03em;margin:0 0 18px}.page h2{font-size:clamp(23px,2.6vw,28px);margin-top:56px;padding-top:28px;border-top:1px solid var(--line)}.page h3{margin-top:36px}
.side{position:sticky;top:92px;max-height:calc(100vh - 110px);overflow-y:auto;font-size:14.5px}.side b{display:block;font-size:12.5px;font-weight:600;letter-spacing:.06em;text-transform:uppercase;color:var(--soft);margin-bottom:10px}
.side ul{list-style:none;margin:0;padding:0;border-left:1px solid var(--line)}.side li{margin:0}
.side a{display:block;padding:5px 0 5px 14px;margin-left:-1px;border-left:1px solid transparent;color:var(--soft);text-decoration:none;line-height:1.4}.side a:hover{color:var(--ink)}.side a[aria-current]{color:var(--ink);font-weight:600;border-left-color:var(--gold)}
code,pre{font:14px/1.65 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}:not(pre)>code{font-size:.87em;background:var(--code);border:1px solid var(--line);padding:1px 5px;border-radius:6px;overflow-wrap:anywhere}
.code{position:relative;margin-block:16px}pre{margin:0;background:var(--code);border:1px solid var(--line);border-radius:12px;padding:16px 18px;overflow-x:auto;tab-size:2}
.code button{position:absolute;top:9px;right:9px;min-height:32px;padding:0 11px;font:600 12.5px system-ui,sans-serif;border:1px solid var(--line);border-radius:8px;background:var(--bg);color:var(--soft);cursor:pointer}.code button:hover{color:var(--ink)}
@media(hover:hover){.code button{opacity:0;transition:opacity .12s}.code:hover button,.code button:focus-visible{opacity:1}}
pre .c{color:var(--c1);font-style:italic}pre .s{color:var(--c2)}pre .n{color:var(--c3)}pre .k{color:var(--c4)}pre .f{color:var(--c5)}
:focus-visible{outline:3px solid light-dark(#8a4b00,#ffc64a);outline-offset:2px}
.scroll{overflow-x:auto;margin-block:18px;width:fit-content;max-width:100%;border:1px solid var(--line);border-radius:12px}table{border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:15px}
th,td{text-align:left;vertical-align:top;padding:10px 16px;border-bottom:1px solid var(--line)}tbody tr:last-child>*{border-bottom:0}tbody th{font-weight:500}thead th{color:var(--soft);font-weight:600;font-size:13.5px;background:var(--code);white-space:nowrap}
.cards{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px;margin-block:28px 24px}.card{border:1px solid var(--line);border-radius:14px;padding:22px 24px}.card h3{margin:0 0 18px;font-size:17px}
.bars{display:grid;gap:16px}.bars div{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px 12px;align-items:baseline;font-size:15px}.bars i{grid-column:1/-1;grid-row:2;display:block;height:10px;min-width:3px;border-radius:5px;background:var(--bar)}
.bars .us i{background:var(--gold)}.bars .us span{font-weight:650}.bars span:last-child{font-variant-numeric:tabular-nums}
.clients .card p{margin:18px 0 0}.clients{padding:0;margin:20px 0 0;border:none}.clients legend{font-weight:600;margin-bottom:8px}
.clients input{accent-color:var(--link)}.clients label{padding:8px 14px 8px 5px;cursor:pointer}
#one:checked~.many,#ten:checked~.single,#reads:checked~.writes,#writes:checked~.reads{display:none}
.results table,.results .scroll{width:100%}.results tr>:nth-child(n+2){text-align:right}
.results th small{display:block;color:var(--soft);font-size:14px;font-weight:400}.results th a{font-weight:650}
.results td{vertical-align:middle}.results td:last-child{font-weight:650}.results .scroll{margin-bottom:20px}
@media(max-width:600px){
.results th,.results td{font-size:13px;padding:10px 4px}.results th small{font-size:12px}
.results thead th{white-space:normal}.results tr>:first-child{padding-left:8px}.results tr>:last-child{padding-right:8px}
}
.no{list-style:none;padding:0;max-width:none;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:16px;margin-block:20px 0}.no li{margin:0;border:1px solid var(--line);border-radius:14px;padding:18px 20px;color:var(--soft)}.no b{display:block;color:var(--ink);margin-bottom:4px}
.stats{list-style:none;padding:0;max-width:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:20px;margin-block:32px 0}.stats li{margin:0;border-left:2px solid var(--gold);padding-left:16px;color:var(--soft);font-size:15px;line-height:1.45}
.stats b{display:block;color:var(--ink);font-size:clamp(28px,3.4vw,40px);line-height:1.1;letter-spacing:-.03em;font-variant-numeric:tabular-nums;margin-bottom:6px}
.steps{list-style:none;padding:0;margin:32px 0 0;max-width:800px;counter-reset:s}.steps li{counter-increment:s;position:relative;margin:0;padding:0 0 26px 52px}
.steps li::before{content:counter(s);position:absolute;left:0;top:0;width:32px;height:32px;border-radius:50%;display:grid;place-items:center;background:var(--gold);color:#17150f;font-weight:700;font-size:15px}
.steps li:not(:last-child)::after{content:"";position:absolute;left:15.5px;top:40px;bottom:8px;width:1px;background:var(--line)}.steps b{display:block;font-size:19px;line-height:32px;margin-bottom:2px}
.list{display:flex;flex-wrap:wrap;gap:8px;padding:0;list-style:none;max-width:none}.list li{margin:0}.list a{display:block;padding:7px 14px;border:1px solid var(--line);border-radius:9px;color:var(--ink);text-decoration:none;font-weight:500;font-size:15px}.list a:hover,.list a[aria-current]{background:var(--gold);color:#17150f;border-color:var(--gold)}
footer{border-top:1px solid var(--line);color:var(--soft);font-size:14.5px;padding-block:32px}footer .in{display:flex;flex-wrap:wrap;gap:8px 28px}footer span{margin-right:auto}footer a{color:inherit}
.paths{margin:0}.lanes{display:grid;gap:22px}
.lane{display:grid;grid-template-columns:1.15fr repeat(4,1fr .4fr) 1fr;align-items:center;text-align:center;font-size:15.5px;line-height:1.3}
.lane h2{margin:0;font-size:19px;text-align:left}
.lane>span,.lane mark{display:grid;align-content:center;border:1px solid var(--line);border-radius:10px;padding:8px;min-height:68px;font-weight:600;background:var(--code)}
.lane small{color:var(--soft);font-size:13.5px;font-weight:400}
.lane mark,.compare mark{background:var(--tint);color:var(--ink);border-color:var(--gold)}
.lane i{display:block;position:relative;background:var(--soft);height:2px;margin:0 10px}
.lane i:after{content:"";position:absolute;right:0;top:50%;width:7px;height:7px;border:solid var(--soft);border-width:2px 2px 0 0;transform:translateY(-50%) rotate(45deg)}
.lane .direct{grid-column:3/-2;display:grid;place-content:center}
.direct span{background:var(--bg);padding:6px 16px;font-style:normal;font-weight:600}
.paths figcaption{color:var(--soft);font-size:15px;margin-top:24px;max-width:52em}
.compare{margin-top:24px}.compare mark{box-shadow:-3px 0 var(--gold);padding-block:2px}.compare pre,#start pre{white-space:pre-wrap;overflow-wrap:anywhere}
@media(max-width:900px){
.hero .in{grid-template-columns:minmax(0,1fr);gap:36px}
.cols{grid-template-columns:minmax(0,1fr);gap:8px}.side{position:static;max-height:none}.side ul{display:flex;flex-wrap:wrap;gap:8px;border:0}
.side a,.side a[aria-current]{border:1px solid var(--line);border-radius:9px;padding:6px 12px;margin:0;color:var(--ink)}.side a[aria-current]{background:var(--gold);color:#17150f;border-color:var(--gold)}
.lane{grid-template-columns:repeat(4,1fr .32fr) 1fr}.lane h2{grid-column:1/-1;margin-bottom:10px}.lane .direct{grid-column:2/-2}
.lane i{margin:0 6px}.two.compare{gap:20px}
}
@media(max-width:700px){
header .in{padding-block:6px;column-gap:clamp(5px,calc(20vw - 60px),22px)}header .name{width:100%}header a{font-size:14.5px;padding-block:6px}html{scroll-padding-top:104px}
.two,.cards,.no,.stats{grid-template-columns:minmax(0,1fr)}table{font-size:14px}th,td{padding:9px 12px}
.lanes{grid-template-columns:1fr 1fr;grid-template-rows:auto repeat(4,auto 34px) auto;gap:0 16px}
.lane{grid-column:auto;grid-row:1/-1;grid-template-columns:1fr;grid-template-rows:subgrid}
.lane h2{text-align:center}.lane>span,.lane mark{height:100%;min-height:60px}.lane i{height:auto;align-self:stretch;width:2px;justify-self:center;margin:6px 0}
.lane i:after{top:auto;bottom:0;right:50%;transform:translateX(50%) rotate(135deg)}
.lane .direct{grid-column:1;grid-row:3/-2}.direct span{width:7em;padding:12px 0;text-wrap:balance}
}
`
const COPY = `for(const b of document.querySelectorAll('.code button'))b.onclick=async()=>{try{await navigator.clipboard.writeText(b.nextSibling.textContent);b.textContent='Copied'}catch{b.textContent='Select it'}setTimeout(()=>b.textContent='Copy',1500)}`
// The address of the style sheet changes with its content, so no browser shows a new page with an old style.
const stamp = s => createHash("sha256").update(s).digest("hex").slice(0, 8), STYLE = `/style.css?${stamp(CSS)}`
const MARK = ICON.replace("<svg ", "<svg aria-hidden=true ")
const NAV = [["/docs/", "Docs"], ["/server/", "Server"], ["/examples/", "Examples"], ["/benchmarks/", "Benchmarks"], [REPO, "GitHub"]], pages = []

function page(path, title, about, body, md) {
  pages.push({ path, title, about, md })
  file(`${path.slice(1)}index.md`, md)
  file(`${path.slice(1)}index.html`, `<!doctype html>
<html lang=en><head><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>${esc(title)}</title><meta name=description content="${esc(about)}">
<link rel=canonical href="${SITE}${path}"><link rel=alternate type="text/markdown" href="${path}index.md"><link rel=icon href="/icon.svg" type="image/svg+xml"><meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(about)}"><meta property="og:url" content="${SITE}${path}"><meta property="og:type" content=website><link rel=stylesheet href="${STYLE}"></head>
<body><header><div class=in><a class=name href="/">${MARK}EmperorDB</a>${NAV.map(([u, n]) => `<a href="${u}"${path.startsWith(u) ? " aria-current=page" : ""}>${n}</a>`).join("")}</div></header>
<main>${body}</main>
<footer><div class=in><span>EmperorDB ${VERSION}, MIT licence, by <a href="https://skelpo.com">Skelpo GmbH</a></span><a href="${path}index.md">This page as text</a><a href="/llms.txt">For language models</a>@@LEGAL@@</div></footer>
<script src="/copy.js?${stamp(COPY)}"></script></body></html>
`.replace("@@LEGAL@@", process.env.LEGAL ? `<a href="${process.env.LEGAL}">Imprint</a>` : ""))
}
// A page of text. With a list of links, the list stands at the side on a wide screen and above the text on a narrow one.
const doc = (body, side) => `<div class="band page"><div class="in${side ? " cols" : ""}">${side ? `<nav class=side aria-label="${side[0]}"><b>${side[0]}</b>${side[1]}</nav>` : ""}<article>${body}</article></div></div>`
const sections = md => `<ul>${contents(md).map(c => `<li><a href="#${slug(c)}">${inline(c)}</a></li>`).join("")}</ul>`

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
const FENCE = { mjs: "js", py: "python", rs: "rust", kt: "kotlin", cs: "csharp", rb: "ruby" }, fence = f => { const e = f.split(".").pop(); return FENCE[e] ?? (WORDS[e] ? e : "") }
const others = (now, list = " class=list") => `<ul${list}>${EXAMPLES.map(([d, n]) => `<li><a href="/examples/${d}/"${d === now ? " aria-current=page" : ""}>${n}</a></li>`).join("")}</ul>`
for (const [d, name, files, [needs, run]] of EXAMPLES) {
  const about = `A complete ${name} program that uses EmperorDB: save settings, make a table, add rows, find them, change them, delete one.`
  const md = `# EmperorDB in ${name}\n\n${about}\n\nThe files are also [on GitHub](${REPO}/tree/main/examples/${d}).\n\n## You need\n\n${needs[0].toUpperCase() + needs.slice(1)}.\n\n## Run it\n\n\`\`\`\n${run}\n\`\`\`\n\n${files.map((f, i) => `## ${f}\n\n${i === 1 && f !== "main.csproj" ? "Copy this file next to your program. It connects " + name + " to the C library.\n\n" : ""}\`\`\`${fence(f)}\n${program(d, f)}\n\`\`\``).join("\n\n")}\n\n## It prints\n\n\`\`\`\n${printed}\n\`\`\`\n`
  page(`/examples/${d}/`, `EmperorDB in ${name}`, about, doc(html(md) + `<h2>Other languages</h2>${others(d)}`, ["Languages", others(d, "")]), md)
}
{
  const about = "The same complete program in every language: save settings, make a table, add rows, find them, change them, delete one."
  const md = `# Examples\n\n${about} Each one is tested: all of them print exactly the same.\n\n${EXAMPLES.map(([d, n]) => `- [${n}](/examples/${d}/)`).join("\n")}\n\n## What they print\n\n\`\`\`\n${printed}\n\`\`\`\n`
  page("/examples/", "EmperorDB examples", about, doc(`<h1>Examples</h1><p>${about} Each one is tested: all of them print exactly the same.</p>${others("")}<h2>What they print</h2>${code(printed)}`), md)
}
{
  const guide = links(read("docs/guide.md")), header = read("include/emperordb.h").trimEnd()
  const md = `${guide.trimEnd()}\n\n## The C interface\n\nThis is the whole header, with a comment for each part. All languages except JavaScript use these functions.\n\n\`\`\`c\n${header}\n\`\`\`\n`
  page("/docs/", "EmperorDB docs", "How to use EmperorDB, step by step: install, open, save, tables, queries, transactions, backup, errors, limits.",
    doc(html(md), ["On this page", sections(md)]), md)
}
{
  const md = links(read("docs/server.md"))
  page("/server/", "The EmperorDB server", "How to run EmperorDB as a server for several programs: start it, give each app a key, use it from JavaScript, transactions, errors, backups, speed, limits.",
    doc(html(md), ["On this page", sections(md)]), md)
}
const frameworks = read("integrations/RESULTS.md").replace(/\]\((?!https?:|#)([^)]+)\)/g,
  (_, file) => `](${REPO}/${file.endsWith(".md") ? "blob" : "tree"}/main/integrations/${file})`)
page("/benchmarks/frameworks/", "EmperorDB framework benchmarks", "Compare the embedded library and the standalone server in nine frameworks. Read and write timings, SQL controls and how to repeat each test.",
  doc(html(frameworks), ["On this page", sections(frameworks)]), frameworks)
const bench = links(read("BENCHMARKS.md")).replaceAll(`${REPO}/blob/main/integrations/RESULTS.md`, "/benchmarks/frameworks/")
page("/benchmarks/", "EmperorDB benchmarks", "How fast EmperorDB is: a whole app, against SQLite, LMDB, MySQL and Postgres, in 18 language variants, on macOS and Linux, with everything needed to repeat it.",
  doc(html(bench), ["On this page", sections(bench)]), bench)

// Home. Keep the C microbenchmarks and HTTP workloads in separate charts.
const library = bench.split("\n## ").find(s => s.startsWith("The library against SQLite and LMDB"))
const table = library?.split("\n\n").find(s => s.startsWith("| | EmperorDB | SQLite |"))
if (!table) throw new Error("Missing in-process C comparison in BENCHMARKS.md")
const rows = table.replaceAll("**", "").split("\n").slice(2).map(l => l.split("|").slice(1, -1).map(s => s.trim()))
const measurements = [
  ["Insert, 1,000 for a commit", "Insert, 1,000 rows per commit"],
  ["Read by id", "Read by id"]
].map(([key, label]) => {
  const values = rows.find(row => row[0] === key)?.slice(1)
  if (values?.length !== 2 || !values.every(v => Number.isFinite(Number(v)) && Number(v) > 0)) throw new Error(`Missing C benchmark: ${label}`)
  return { label, values }
})
function bars({ label, values, names = ["EmperorDB", "SQLite"], unit = "µs", max = Math.max(...values), note = "" }) {
  return `<div class=card><h3>${label}</h3><div class=bars>${values.map((v, i) =>
    `<div${i === 0 ? " class=us" : ""}><span>${names[i]}</span><i style="width:${100 * v / max}%"></i><span>${v} ${unit}</span></div>`
  ).join("")}</div>${note ? `<p class=small>${note}</p>` : ""}</div>`
}

// Build the two views from the same HTTP table as the benchmark page.
const http = bench.split("\n\n").find(t => t.startsWith("| Workload | Clients | Standalone TLS | Embedded | MySQL | PostgreSQL |"))
if (!http) throw new Error("Missing HTTP comparison in BENCHMARKS.md")
const httpRows = http.split("\n").slice(2).map(row => row.split("|").slice(1, -1).map(c => c.trim()))
const httpMax = Math.max(...httpRows.flatMap(row => row.slice(2, 6)))
const charts = clients => ["Express / TypeORM", "Fastify / Sequelize"].map(label => {
  const row = httpRows.find(r => r[0] === label && r[1] === clients)
  if (!row || row.length !== 7 || !row.slice(2, 6).every(v => Number.isFinite(+v) && +v > 0)) throw new Error(`Missing HTTP times for ${label}, ${clients} clients`)
  const [, , server, embedded, mysql, postgres, saved] = row
  if (!/^[+-]\d+\.\d%$/.test(saved) || Math.abs(parseFloat(saved) - 100 * (1 - embedded / server)) > 0.1) throw new Error(`Check the savings for ${label}, ${clients} clients`)
  const note = `Embedding took <b>${saved.slice(1)} ${saved.startsWith("-") ? "more" : "less"} time</b> than the EmperorDB server.`
  return bars({ label, values: [embedded, server, mysql, postgres], names: ["EmperorDB embedded", "EmperorDB server", "MySQL", "PostgreSQL"], unit: "ms", max: httpMax, note })
}).join("")
const APPS = "Express and Fastify under load"
const REQUESTS = "With EmperorDB 0.3.0 we timed 1,000 HTTP reads after warm-up. Express used a TypeORM model and Fastify used a Sequelize model. Each request looked up one post by slug in a table of 10,000 rows. SQL used the ORM query API. Both EmperorDB paths used native tables."
const SETUP = "Median milliseconds over four rounds on one busy Apple M1 Max, 31 December 2026. Lower is faster. The EmperorDB server used TLS and the SQL servers used plain TCP on loopback."
const SQL_RESULTS = "With ten clients, the EmperorDB server took 13.7% less time than PostgreSQL in Express and 34.6% less in Fastify. With one client, PostgreSQL finished slightly ahead of the server in Fastify. Prepared SQL beat the server in Express at both client counts."
const DETAILS = `[Try the Node.js plugins](${REPO}/tree/main/integrations) · [See the prepared queries and p99 latency](${REPO}/blob/main/integrations/servers/results.md) · [Run the tests](/benchmarks/#app-server-and-database-server) · [Earlier SQLite and query cache results](/benchmarks/#node-js-plugins)`

// Select one read and one write per app from the full median / p95 tables.
const tests = [
  ["Payload", "payload", ["list", "List 10 articles"], ["edit", "Edit article"]],
  ["Statamic", "statamic", ["list", "List 10 articles"], ["edit", "Edit article"]],
  ["Axum", "axum", ["GET", "GET 1 KiB"], ["PUT", "PUT 1 KiB"]],
  ["Gin", "gin", ["GET", "GET 1 KiB"], ["PUT", "PUT 1 KiB"]],
  ["Blood", "blood-http", ["GET", "GET 1 KiB"], ["PUT", "PUT 1 KiB"]],
  ["Django", "django", ["list", "List 20 rows"], ["increment", "Add to counter"]],
  ["WordPress", "wordpress", ["REST post", "REST post"], ["wp_update_post", "Update post in PHP"]]
]
function results(write) {
  return tests.map(([app, dir, read, change]) => {
    const [key, task] = write ? change : read
    const row = frameworks.split("\n").find(line => line.startsWith(`| ${app} ${key} |`))
    if (!row) throw new Error(`Missing framework measurement: ${app} ${key}`)
    const [, server, embedded, , , , saved] = row.split("|").slice(1, -1).map(c => c.trim().split(" / ")[0])
    if (!(+server > 0 && +embedded > 0) || !/^[+-]\d+\.\d%$/.test(saved)) throw new Error(`Invalid framework measurement: ${row}`)
    return { app, url: `${REPO}/tree/main/integrations/${dir}`, task, server, embedded, saved }
  })
}
const resultTable = rows => `<div class=scroll><table><thead><tr><th scope=col>Framework</th><th scope=col>Server</th><th scope=col>Embedded</th><th scope=col>Time saved</th></tr></thead>
<tbody>${rows.map(r => `<tr><th scope=row><a href="${r.url}">${r.app}</a><small>${r.task}</small></th><td>${r.server}</td><td>${r.embedded}</td><td>${r.saved}</td></tr>`).join("")}</tbody></table></div>`
const resultText = rows => `| Framework | Operation | Server | Embedded | Time saved |
|---|---|---|---|---|
${rows.map(r => `| [${r.app}](${r.url}) | ${r.task} | ${r.server} | ${r.embedded} | ${r.saved} |`).join("\n")}`
const reads = results(false), writes = results(true)
const COMPARE = "When does embedding help?"
const MODES = "All nine experimental integrations embed the Perry build. Express, Fastify, Payload and Statamic use the shared library for native tables. The Rust, Go and Blood demos link the static library to serve binary values. Django and WordPress use SQLite for SQL and the static library for storage."
const TIMING = "Median milliseconds per operation on one busy M1 Max. The server used a Unix socket. Savings are relative to the server. Negative values mean embedding took longer."
const READS = "Payload read ten articles in 0.130 ms embedded, 0.312 ms through the server and 1.070 ms on PostgreSQL. WordPress opened the database on each REST request. The persistent EmperorDB server was faster, and MySQL was fastest at 13.454 ms. With WordPress already loaded, the embedded `get_post` call saved 28.9%."
const WRITES = "Both modes wait for disk. A durable 1 KiB PUT took about 5 ms either way. Django incremented a counter in about 20 ms with EmperorDB storage, compared with 5.089 ms on PostgreSQL."
const FULL = "[All nine frameworks, SQL comparisons and p95 latency](/benchmarks/frameworks/)"
const HEADLINE = "One engine.", PROMISE = "Embedded or shared."
const SUBHEAD = "Store objects in indexed tables or key/value buckets. Perry compiles EmperorDB from TypeScript into a native library for your app and a standalone server for multiple workers."
const PATHS = "With SQLite, you translate the operation into SQL. You bind the values separately and can reuse the statement. On a read, you get a row. EmperorDB gives you the object back."
const ENCODE = "Encode the row in one step"
const OBJECT = "<span>Your object<small>binary</small></span>", DISK = "<span>Disk<small>binary</small></span>"
const arrow = "<i aria-hidden=true></i>"
const diagram = `<figure class=paths>
<div class=lanes>
<div class=lane><h2>SQLite</h2>${OBJECT}${arrow}<mark>SQL text</mark>${arrow}<mark>Parse and plan</mark>${arrow}<mark>Encode row</mark>${arrow}${DISK}</div>
<div class=lane><h2>EmperorDB</h2>${OBJECT}<i class=direct><span>${ENCODE}</span></i>${DISK}</div>
</div>
<figcaption>${PATHS}</figcaption></figure>`

const TASK = "Add a post and read it by id. Both examples start with the posts table open in JavaScript."
const TRANSLATION = "The SQL translation is marked in gold."
const INPUT = 'const input = { title: "Hello" }'
const SQL = `${INPUT}
const add = db.prepare(
  "INSERT INTO posts (title) VALUES (?)"
)
const read = db.prepare(
  "SELECT id, title, views FROM posts WHERE id = ?"
)

const id = add.run(input.title).lastInsertRowid
const row = read.get(id)
const post = { ...row, id: BigInt(row.id) }
console.log(post)`
const ADD = `${INPUT}

const id = posts.insert(input)
const post = posts.get(id)
console.log(post)`
const OPEN = 'const db = open("data")'
const SAMPLE = `import { open } from "emperordb"

// Your database is the folder "data"
${OPEN}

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

// The top of the start page shows a short program: every line of it is from the one in "Start in three steps".
const TOP = `import { open } from "emperordb"

${OPEN}
const posts = db.table("posts",
  "id i64, title text, views i32 = 0; index views desc")

const id = posts.insert({ title: "Hello" })
console.log(posts.get(id))

db.commit()`
for (const line of TOP.split("\n")) if (!SAMPLE.split("\n").includes(line)) throw new Error(`The program at the top has a line that the one below has not: ${line}`)

const FAIR = "Both databases run inside the same C program, one at a time. Same 500,000 rows. Same two indexes. Same Apple M1. SQLite prepares its statements before timing starts."
const UNITS = "Microseconds per row. Less is faster."
const MORE = "[All measurements](/benchmarks/), including the ones where others are faster."
const GROW = "Which mode fits your app?"
const LOCAL = "One long-running process"
const SERVER = "Several processes or machines"
const LOCAL_NOTE = "Open a folder once and reuse the handle. Reads run inside your process. Call `commit()` to wait for disk or `await db.saved()` to let other work continue while the database saves."
const SERVER_NOTE = "Run `emperordb-server data` once. The server keeps the folder open across requests and acknowledges writes after saving. Use a Unix socket locally or authenticated TLS over the network."
const OPEN_LOCAL = `import { open } from "emperordb"\n${OPEN}`
const OPEN_SERVER = 'import { connect } from "emperordb/client"\nconst db = await connect("data")'
const LIMIT = "[Embedded guide](/docs/) · [Standalone server and downloads](/server/) · [Framework setup and limits](/benchmarks/frameworks/#how-the-apps-use-emperordb)"
const NO = [
  "You need native SQL. EmperorDB queries use objects. The experimental Django and WordPress adapters rely on SQLite for SQL.",
  "You need automatic failover. The [server](/server/) shares a database between processes. It has no replica on another machine.",
  "You need a ready-made version for Windows. It comes with the next release, without the server.",
  `You cannot accept a young project. This is version ${VERSION.replace(/\.\d+$/, "")}, and the format of the files can still change.`
]
const SAFE = "After `commit()` your changes are on the disk. We test that by killing the program while it writes, 30,000 times on macOS and 30,000 times on Linux. No confirmed change was lost. We also test power failures, full disks and damaged files, with simulated disks."
const KILLS = /([\d,]+) times on macOS and ([\d,]+) times on Linux/.exec(SAFE)
if (!KILLS) throw new Error("No numbers of kill tests for the start page")
const PROOF = [[KILLS[1], "kills while writing, on macOS"], [KILLS[2], "kills while writing, on Linux"], ["0", "confirmed changes lost"]]
const FACTS = `Version ${VERSION} · MIT licence · macOS and Linux`
const RUNTIME = "For Node.js 26.1 or later, Bun, or Deno."
const RUN = "node --experimental-ffi main.mjs"
const OTHER = `Download the C library from the [release page](${REPO}/releases), unpack it into the folder of your program, and copy the example of your language.`
const YOU = `Skelpo builds EmperorDB with [Perry](https://github.com/PerryTS/perry). The [source](${REPO}) is available under the MIT licence. The [Rust and Blood engine comparisons](/benchmarks/#the-engine-against-itself-in-rust-and-blood) are separate from the framework tests, which all use the TypeScript engine.`
const js = s => `\`\`\`js\n${s}\n\`\`\``
const home = `# EmperorDB

${HEADLINE} ${PROMISE}

${SUBHEAD}

[Start in three steps](#start-in-three-steps) · [Compare nine frameworks](/benchmarks/frameworks/)

## ${GROW}

### ${LOCAL}

${LOCAL_NOTE}

${js(OPEN_LOCAL)}

### ${SERVER}

${SERVER_NOTE}

${js(OPEN_SERVER)}

${LIMIT}

- SQLite: Your object (binary) → SQL text → Parse and plan → Encode row → Disk (binary)
- EmperorDB: Your object (binary) → ${ENCODE} → Disk (binary)

${PATHS}

## Same task, two ways

${TASK}

### SQLite

${js(SQL)}

The SQL translation here includes the two statements and the code that maps the row to an object.

### EmperorDB

${js(ADD)}

## How fast is it?

${FAIR}

${UNITS}

| | EmperorDB | SQLite |
|---|---|---|
${measurements.map(({ label, values }) => `| ${label} | ${values.join(" | ")} |`).join("\n")}

${MORE}

## ${APPS}

${REQUESTS}

${http}

${SETUP}

${SQL_RESULTS}

${DETAILS}

## ${COMPARE}

${MODES}

${TIMING}

### Reads

${resultText(reads)}

${READS}

### Durable writes

${resultText(writes)}

${WRITES}

${FULL}

## What you give up

### Do not use it when

${NO.map(x => `- ${x}`).join("\n")}

## Is it safe?

${SAFE}

## Start in three steps

1. Install it. ${RUNTIME} \`${INSTALL}\`
2. Save this as \`main.mjs\`.

${js(SAMPLE)}

3. Run it with Node.js. \`${RUN}\`

### Another language?

${OTHER}

${EXAMPLES.map(([d, n]) => `- [${n}](/examples/${d}/)`).join("\n")}

## Who makes it?

${YOU}
`

const band = (body, id = "") => `<div class=band${id ? ` id="${id}"` : ""}><div class=in>${body}</div></div>`
const lead = s => `<p class=lead>${s}</p>`
page("/", "EmperorDB · Embedded database and standalone server", WHAT, `<div class="band hero"><div class=in><div class=text><h1>${HEADLINE} <span>${PROMISE}</span></h1><p>${SUBHEAD}</p><div class=go><a href="#start">Start in three steps</a><a href="#frameworks">Compare nine frameworks</a></div><p class=meta>${FACTS}</p></div><div class=window><b>main.mjs</b>${pre(TOP, "js")}</div></div></div>
${band(`<h2>${GROW}</h2><div class="two compare"><div><h3>${LOCAL}</h3><p>${inline(LOCAL_NOTE)}</p>${code(OPEN_LOCAL, "js")}</div>
<div><h3>${SERVER}</h3><p>${inline(SERVER_NOTE)}</p>${code(OPEN_SERVER, "js")}</div></div><p>${inline(LIMIT)}</p>`, "deployment")}
${band(diagram)}
${band(`<h2>Same task, two ways</h2>${lead(`${TASK} ${TRANSLATION}`)}
<div class="two compare"><div><h3>SQLite</h3>${code(SQL, "js", /^(  "|const post =)/)}</div>
<div><h3>EmperorDB</h3>${code(ADD, "js")}</div></div>`)}
${band(`<h2>How fast is it?</h2>${lead(FAIR)}
<div class=cards>${measurements.map(bars).join("")}</div>
<p class=small>${UNITS}</p><p>${inline(MORE)}</p>`)}
${band(`<h2>${APPS}</h2>${lead(REQUESTS)}
<fieldset class=clients><legend>Concurrent clients</legend>
<input type=radio name=clients id=one><label for=one>1 client</label>
<input type=radio name=clients id=ten checked><label for=ten>10 clients</label>
<div class="cards single">${charts("1")}</div><div class="cards many">${charts("10")}</div></fieldset>
<p class=small>${SETUP}</p><p>${SQL_RESULTS}</p><p>${inline(DETAILS)}</p>`, "frameworks")}
${band(`<h2>${COMPARE}</h2>${lead(MODES)}
<fieldset class="clients results"><legend>Compare operations</legend>
<input type=radio name=operation id=reads checked><label for=reads>Reads</label>
<input type=radio name=operation id=writes><label for=writes>Durable writes</label>
<p class=small>${TIMING}</p>
<div class=reads>${resultTable(reads)}<p>${inline(READS)}</p></div>
<div class=writes>${resultTable(writes)}<p>${inline(WRITES)}</p></div></fieldset>
<p>${inline(FULL)}</p>`, "operations")}
${band(`<h2>What you give up</h2>${lead("Do not use it when")}<ul class=no>${NO.map(x => { const end = x.indexOf(". ") + 1; return `<li><b>${inline(x.slice(0, end))}</b>${inline(x.slice(end + 1))}</li>` }).join("")}</ul>`)}
${band(`<h2>Is it safe?</h2>${lead(inline(SAFE))}<ul class=stats>${PROOF.map(([n, what]) => `<li><b>${n}</b>${what}</li>`).join("")}</ul>`)}
${band(`<h2>Start in three steps</h2><ol class=steps><li><b>Install it</b>${RUNTIME}${code(INSTALL, "")}</li><li><b>Save this as main.mjs</b>${code(SAMPLE, "js")}</li><li><b>Run it with Node.js</b>${code(RUN, "")}</li></ol><h3>Another language?</h3><p>${inline(OTHER)}</p>${others("")}`, "start")}
${band(`<h2>Who makes it?</h2>${lead(inline(YOU))}`)}`, home)

file("style.css", CSS); file("copy.js", COPY); file("icon.svg", ICON)
const order = ["/", "/docs/", "/server/", "/benchmarks/", "/benchmarks/frameworks/", "/examples/", ...EXAMPLES.map(([d]) => `/examples/${d}/`)].map(p => pages.find(x => x.path === p))
file("llms.txt", `# EmperorDB\n\n> ${WHAT} For JavaScript, Python, C, Rust, Go, Java and more, on macOS and Linux. Version ${VERSION}, MIT licence.\n\nEverything on one page: ${SITE}/llms-full.txt\n\n## Pages\n\n${order.map(p => `- [${p.title}](${SITE}${p.path}index.md): ${p.about}`).join("\n")}\n\n## Source\n\n- [Repository](${REPO})\n`)
file("llms-full.txt", order.map(p => `<!-- ${SITE}${p.path} -->\n\n${p.md.trimEnd()}\n`).join("\n\n"))
file("robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE}/sitemap.xml\n`)
file("sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${order.map(p => `<url><loc>${SITE}${p.path}</loc></url>`).join("")}</urlset>\n`)
file("404.html", `<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content="width=device-width"><title>Not found</title><link rel=stylesheet href="${STYLE}"><div class="band page"><div class=in><h1>This page does not exist</h1><p><a href="/">Go to the start page</a></p></div></div></html>\n`)
// Every link inside the site must lead somewhere.
const rendered = new Map(order.map(({ path }) => [path, readFileSync(join(out, path, "index.html"), "utf8")]))
const anchors = new Map([...rendered].map(([path, body]) => [path, new Set([...body.matchAll(/ id="?([^">\s]+)/g)].map(m => m[1]))]))
let bad = 0
for (const [path, body] of rendered) {
  for (const [, url] of body.matchAll(/href="([^"]+)"/g)) {
    if (/^https?:/.test(url) || /^\/(style\.css\?\w+|icon\.svg|llms\.txt)$/.test(url) || url.endsWith("index.md")) continue
    const [page, hash] = url.split("#"), ids = anchors.get(page || path)
    if (!ids || (hash && !ids.has(hash))) { console.log(`${path}: ${url} leads nowhere`); bad = 1 }
  }
}
console.log(`${order.length} pages in ${out}`); process.exit(bad)
