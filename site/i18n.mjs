// The site in other languages. English is the source: every sentence of the built pages is looked up in
// site/i18n/<id>.json, { "English": "translation" }. A sentence without a translation stays English and is counted.
//
//   node site/build.mjs out/site             builds all languages and reports what is missing
//   node site/i18n.mjs todo de               prints the sentences that de lacks, one numbered line each
//   node site/i18n.mjs add de <file>         checks lines of "number<TAB>translation" and adds them to de.json
//   node site/i18n.mjs prune                 drops translations whose English sentence is gone
//
// In the catalogues a link is [text](1), [text](2)... without its address, **bold** and `code` are as in Markdown,
// {lang} is the name of a programming language, and {1}, {2}... are numbers.
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { languages as guides } from "./languages.mjs"

// The same languages, folders and order as chesslings.app. English is at the root.
export const LANGS = [
  ["en", "", "en", "English"], ["de", "/de", "de", "Deutsch"], ["nl", "/nl", "nl", "Nederlands"], ["da", "/da", "da", "Dansk"],
  ["sv", "/sv", "sv", "Svenska"], ["nb", "/no", "no", "Norsk"], ["fi", "/fi", "fi", "Suomi"], ["es", "/es", "es", "Español"],
  ["fr", "/fr", "fr", "Français"], ["it", "/it", "it", "Italiano"], ["pt", "/pt", "pt", "Português"], ["ro", "/ro", "ro", "Română"],
  ["pl", "/pl", "pl", "Polski"], ["cs", "/cs", "cs", "Čeština"], ["hu", "/hu", "hu", "Magyar"], ["tr", "/tr", "tr", "Türkçe"],
  ["id", "/id", "id", "Bahasa Indonesia"], ["vi", "/vi", "vi", "Tiếng Việt"], ["el", "/el", "el", "Ελληνικά"], ["ru", "/ru", "ru", "Русский"],
  ["uk", "/uk", "uk", "Українська"], ["he", "/he", "he", "עברית"], ["ar", "/ar", "ar", "العربية"], ["hi", "/hi", "hi", "हिन्दी"],
  ["th", "/th", "th", "ไทย"], ["ja", "/ja", "ja", "日本語"], ["ko", "/ko", "ko", "한국어"], ["zh-Hans", "/zh", "zh-Hans", "简体中文"],
  ["zh-Hant", "/zh-hant", "zh-Hant", "繁體中文"],
].map(([id, base, hreflang, name]) => ({ id, base, hreflang, name, rtl: id === "he" || id === "ar" }))

const COMMA = new Set("de nl da sv nb fi fr it pt ro pl cs hu tr id vi el ru uk".split(" "))
const folder = join(import.meta.dirname, "i18n"), catalogue = id => join(folder, `${id}.json`)
const load = id => existsSync(catalogue(id)) ? JSON.parse(readFileSync(catalogue(id), "utf8")) : {}
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
const plain = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")

// ---- One sentence or paragraph, in the catalogue's notation ----
// Names and numbers are the same in every language.
const NAMES = new Set(`EmperorDB SDK SDKs API ORM SQL TLS TCP HTTP REST GET PUT KiB KB MB GB MiB ms ns s µs p50 p95 p99 MySQL PostgreSQL Postgres SQLite LMDB RocksDB Redis macOS Linux
  GitHub npm Cargo Express Fastify Payload Statamic Django WordPress Axum Gin TypeORM Sequelize Prisma Drizzle Node.js Bun Deno Perry Skelpo GmbH MIT M1 Max Apple Intel AMD
  x86-64 arm64 ARM64 x64 CPU RAM SSD Laravel Rails WAL C++20 ABI crates.io Lua LuaJIT Zig`.split(/\s+/).concat(guides.flatMap(l => l.name.split(" "))))
const needless = key => {
  const words = key.replace(/`[^`]*`/g, " ").replace(/\]\(\d+\)/g, " ").match(/[^\s/,;:()|[\]*·+–=→←↗]+/g) ?? []
  return /^[\w./-]+\.[a-z]{1,9}$/.test(key) || words.every(w => !/[a-z]/i.test(w) || NAMES.has(w) || NAMES.has(w.replace(/\.$/, "")) || /^v?[\d.,%]+[a-zµ%]*$/i.test(w))
}
const langNames = guides.map(l => l.name).sort((a, b) => b.length - a.length).map(n => n.replace(/[+]/g, "\\$&"))
const LANG = new RegExp(`(?<![\\w\`./-])(?:${langNames.join("|")})(?![\\w+#\`./-](?!$|\\s))`, "g")
const NUMBER = /(?<![\w.`])[+-]?\d[\d,.]*(?<![,.])/g
// "EmperorDB for Go" -> "EmperorDB for {lang}" with the way back.
const forms = key => {
  const code = [], open = key.replace(/`[^`]*`|\]\(\d+\)/g, c => `\u0001${String.fromCharCode(0xe000 + code.push(c) - 1)}`)
  const back = s => s.replace(/\u0001(.)/g, (_, c) => code[c.charCodeAt(0) - 0xe000])
  const list = [[key, s => s]], found = new Set(open.match(LANG))
  for (const name of found) list.push([back(open.replace(LANG, n => n === name ? "{lang}" : n)), s => s.replaceAll("{lang}", name)])
  const numbers = []
  const counted = open.replace(NUMBER, n => `{${numbers.push(n)}}`)
  if (numbers.length) list.push([back(counted), s => s.replace(/\{(\d+)\}/g, (_, i) => numbers[i - 1])])
  return list
}

// ---- A translator walks over a page and replaces what its catalogue has ----
export function translator(lang, seen) {
  const words = load(lang.id), missing = new Set()
  // Parts joined by " · ", arrows and a link around everything are not part of a sentence.
  function look(key) {
    if (key.includes(" · ")) return key.split(" · ").map(look).join(" · ")
    const arrow = /^(← )(.+)$|^(.+)( ↗)$/.exec(key)
    if (arrow) return arrow[1] ? (lang.rtl ? "→ " : arrow[1]) + look(arrow[2]) : look(arrow[3]) + arrow[4]
    const whole = /^\[([^[\]]*)\](\(\d+\))$/.exec(key)
    if (whole) return `[${look(whole[1])}]${whole[2]}`
    const order = []
    key = key.replace(/\]\((\d+)\)/g, (_, i) => `](${order.push(i)})`)
    return find(key).replace(/\]\((\d+)\)/g, (_, i) => `](${order[i - 1]})`)
  }
  function find(key) {
    if (needless(key)) return key
    seen?.(key)
    for (const [form, fill] of forms(key)) if (words[form] !== undefined) return fill(words[form])
    missing.add(key)
    return key
  }
  // Where the comma is the decimal sign, 1,000 would read as one: 1 000 with a thin space. Code stays as it is.
  const grouped = s => COMMA.has(lang.id) ? s.replace(/`[^`]*`|(?<![\w.,])\d{1,3}(?:,\d{3})+(?![\d,]*\w)/g, n => n[0] === "`" ? n : n.replaceAll(",", "\u202f")) : s
  // Between right-to-left words the signs of C++ and C# would move to the other side: a left-to-right mark holds them.
  const held = s => lang.rtl ? s.replace(/`[^`]*`|\bC(?:\+\+|#)(?!\d)/g, n => n[0] === "`" ? n : n + "\u200e") : s
  // Keep the spaces at both ends out of the catalogue.
  const text = s => { const [, a, b, c] = /^(\s*)([\s\S]*?)(\s*)$/.exec(s); return b ? a + held(grouped(look(b.replace(/\s+/g, " ")))) + c : s }
  const here = url => url.startsWith("/") && !/^\/(style\.css|copy\.js|tabs\.js|icon\.svg|llms(-full)?\.txt)/.test(url) ? lang.base + url : url

  // Markdown links become [text](1); `urls` takes them back.
  function marked(s, url = here) {
    const urls = [], kept = [], hide = s.replace(/`[^`]+`/g, c => `\u0002${kept.push(c) - 1}\u0002`)
    const key = hide.replace(/\]\(([^)]+)\)/g, (_, u) => `](${urls.push(u)})`).replace(/\u0002(\d+)\u0002/g, (_, i) => kept[i])
    return text(key).replace(/`[^`]+`|\]\((\d+)\)/g, (all, i) => i ? `](${url(urls[i - 1])})` : all)
  }
  function markdown(md) {
    const out = [], lines = md.split("\n")
    for (let i = 0; i < lines.length;) {
      const l = lines[i], start = /^(#+ |- |\d+\. )(.*)/.exec(l), image = /^!\[(.*)\]\((.*)\)$/.exec(l)
      if (l.startsWith("```")) { do out.push(lines[i++]); while (!lines[i].startsWith("```")); out.push(lines[i++]) }
      else if (l.trim() === "" || l.startsWith("    ") || l.startsWith("<!--")) { out.push(l); i++ }
      else if (image) { out.push(`![${text(image[1])}](${here(image[2])})`); i++ }
      else if (start) { out.push(start[1] + marked(start[2])); i++ }
      else if (/^\|[-| :]+\|$/.test(l)) { out.push(l); i++ }
      else if (l.startsWith("|")) { out.push("|" + l.trim().slice(1, -1).split("|").map(c => marked(c)).join("|") + "|"); i++ }
      else { const b = []; while (i < lines.length && lines[i].trim() !== "" && !/^(#|\||- |```)/.test(lines[i])) b.push(lines[i++]); out.push(marked(b.join(" "))) }
    }
    return out.join("\n")
  }

  // HTML: text with the inline tags a, b and code is one sentence; every other tag ends it.
  const attribute = tag => tag
    .replace(/ (aria-label|alt|data-copied|data-failed)="([^"]*)"/g, (_, n, v) => ` ${n}="${esc(text(plain(v)))}"`)
    .replace(/ (href|src|srcset)="([^"]*)"/g, (_, n, v) => ` ${n}="${here(v)}"`)
  function sentence(parts) {
    const first = parts.findIndex(p => p.trim())
    if (first < 0) return parts.map(p => /^<a /.test(p) ? attribute(p) : p).join("")
    // A tag without its partner here (a link around a picture) and links side by side (a menu) split the sentence.
    const open = [], alone = new Set()
    parts.forEach((p, i) => {
      const tag = /^<(\/?)(a|b)[ >]/.exec(p)
      if (!tag) return
      if (!tag[1]) open.push([tag[2], i]); else if (open.at(-1)?.[0] === tag[2]) open.pop(); else alone.add(i)
    })
    for (const [, i] of open) alone.add(i)
    const cut = parts.findIndex((p, i) => alone.has(i) || (p === "</a>" && /^<a /.test(parts[i + 1] ?? "")))
    if (cut >= 0) return alone.has(cut) ? sentence(parts.slice(0, cut)) + attribute(parts[cut]) + sentence(parts.slice(cut + 1)) : sentence(parts.slice(0, cut + 1)) + sentence(parts.slice(cut + 1))
    // <b>Title</b>Text, or a whole sentence in <b>: the tag is layout.
    if (/^<b[ >]/.test(parts[first])) {
      const end = parts.indexOf("</b>", first), next = parts[end + 1]
      if (next === undefined || !/^[\s.,;:)]/.test(next)) return parts.slice(0, first).join("") + parts[first] + sentence(parts.slice(first + 1, end)) + "</b>" + sentence(parts.slice(end + 1))
    }
    const tags = [], inCode = { on: false }
    let key = ""
    for (const p of parts) {
      if (/^<a[ >]/.test(p)) { tags.push(attribute(p)); key += "[" }
      else if (p === "</a>") key += `](${tags.length})`
      else if (/^<\/?b[ >]/.test(p)) key += "**"
      else if (/^<\/?code[ >]/.test(p)) { key += "`"; inCode.on = !inCode.on }
      else key += plain(p)
    }
    // A link around the whole sentence is layout too.
    const whole = /^(\s*)\[([^[\]]*)\]\(1\)(\s*)$/.exec(key)
    if (whole) return whole[1] + tags[0] + toHtml(text(whole[2]), []) + "</a>" + whole[3]
    return toHtml(text(key), tags)
  }
  function toHtml(s, tags) {
    const kept = [], keep = h => `\u0000${kept.push(h) - 1}\u0000`
    return esc(s.replace(/`([^`]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`)).replace(/\[([^\]]*)\]\((\d+)\)/g, (_, t, i) => keep(tags[i - 1]) + t + keep("</a>")))
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i])
  }
  function data(value, name) {
    if (Array.isArray(value)) return value.map(v => data(v))
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, data(v, k)]))
    if (["name", "headline", "description"].includes(name)) return text(value)
    return ["url", "item"].includes(name) && value.startsWith("https://emperordb.dev/") ? "https://emperordb.dev" + here(value.slice(21)) : value
  }
  function html(page) {
    let out = "", parts = []
    // "EmperorDB for <span>Go</span>": other languages may put the name elsewhere.
    let heading
    page = page.replace(/<h1>([^<]+ )<span>([^<]+)<\/span><\/h1>/, (all, a, name) => {
      if (!guides.some(l => l.name === name)) return all
      heading = `<h1>${esc(look(a + name)).replace(name, () => `<span>${held(name)}</span>`)}</h1>`
      return "<x-heading>"
    })
    const flush = () => { out += sentence(parts); parts = [] }
    for (const [token] of page.matchAll(/<script type="application\/ld\+json">[\s\S]*?<\/script>|<(pre|script|style|select|nav class=tongues)[ >][\s\S]*?<\/(?:pre|script|style|select|nav)>|<[^>]+>|[^<]+/g)) {
      if (/^(?:<\/?(?:a|b|code)[ >]|[^<])/.test(token)) { parts.push(token); continue }
      flush()
      const json = /^(<script type="application\/ld\+json">)([\s\S]*)(<\/script>)$/.exec(token)
      if (json) out += json[1] + JSON.stringify(data(JSON.parse(json[2]))).replaceAll("<", "\\u003c") + json[3]
      else if (/^<(pre|style)[ >]/.test(token)) out += token
      else if (/^<(script|select)[ >]/.test(token)) out += token.replace(/^<[^>]+>/, attribute)
      else if (/^<nav class=tongues/.test(token)) out += token
      else if (/^<meta (name=description|property="og:(title|description)") /.test(token)) out += token.replace(/content="([^"]*)"/, (_, v) => `content="${esc(text(plain(v)))}"`)
      else if (/^<(link|meta)[ >]/.test(token)) out += token
      else out += attribute(token)
    }
    flush()
    if (heading) out = out.replace("<x-heading>", () => heading)
    return out
  }
  // The pictures: a label that became longer gets smaller letters, so that it stays in its box.
  const wide = s => [...s].reduce((n, c) => n + (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(c) ? 1.75 : /[\u0300-\u036f\u0e31\u0e34-\u0e3a\u0e47-\u0e4e\u093c\u0941-\u094d\u0900-\u0902]/.test(c) ? 0 : /[A-ZА-ЯΑ-Ω]/.test(c) ? 1.15 : 1), 0)
  const svg = s => s.replace(/(<text [^>]*?font-size=")([\d.]+)("[^>]*>)([^<]+)(?=<\/text>)/g, (_, a, size, b, t) => {
    const now = text(plain(t)), grown = wide(now) / wide(plain(t))
    return a + (grown > 1.08 ? Math.max(8.5, size * 1.08 / grown).toFixed(1) : size) + b + esc(now)
  }).replace(/(<(title|desc)[^>]*>)([^<]+)/g, (_, a, _n, t) => a + esc(text(plain(t))))
  return { html, markdown, svg, text, here, missing }
}

// ---- The tool for translators ----
// Sentences that differ only in a name or in their numbers are one line.
function condense(keys) {
  const count = new Map()
  for (const k of keys) for (const [form] of forms(k).slice(1)) count.set(form, (count.get(form) ?? 0) + 1)
  return [...new Set(keys.map(k => forms(k).slice(1).map(f => f[0]).find(f => count.get(f) > 1) ?? k))]
}
const parts = s => ({
  code: (s.match(/`[^`]+`/g) ?? []).sort().join(" "), links: (s.replace(/`[^`]+`/g, "").match(/\]\(\d+\)/g) ?? []).sort().join(" "),
  holes: (s.match(/\{\w+\}/g) ?? []).sort().join(" "), bold: (s.replace(/`[^`]+`/g, "").match(/\*\*/g) ?? []).length,
  numbers: (s.replace(/`[^`]+`|\]\(\d+\)|\{\w+\}/g, "").match(/\d+/g) ?? []).sort().join(" "),
})
export function faults(en, other) {
  const a = parts(en), b = parts(other)
  // "31 December" may become "12月31日".
  if (/January|February|March|April|May|June|July|August|September|October|November|December/.test(en)) a.numbers = b.numbers = ""
  const list = Object.keys(a).filter(k => a[k] !== b[k]).map(k => `${k}: "${a[k]}" became "${b[k]}"`)
  if (!other.trim()) list.push("empty")
  if (/[\n\r\t]/.test(other)) list.push("line break or tab")
  return list
}
if (process.argv[1] === import.meta.filename) {
  const [, , command, id, from] = process.argv, source = join(import.meta.dirname, "..", "out", "sentences.json")
  if (!existsSync(source)) throw new Error("Run node site/build.mjs first")
  const all = condense(JSON.parse(readFileSync(source, "utf8")))
  const save = (lang, words) => writeFileSync(catalogue(lang), JSON.stringify(Object.fromEntries(all.filter(k => words[k] !== undefined).map(k => [k, words[k]])), null, 1) + "\n")
  if (command === "prune") for (const l of LANGS.slice(1)) { if (existsSync(catalogue(l.id))) save(l.id, load(l.id)) }
  else if (command === "todo" || command === "add") {
    if (!LANGS.some(l => l.id === id && l.base)) throw new Error(`no language ${id}`)
    const words = load(id)
    if (command === "todo") all.forEach((k, i) => { if (words[k] === undefined) console.log(`${i + 1}\t${k}`) })
    else {
      let added = 0, wrong = 0
      for (const line of readFileSync(from, "utf8").split("\n").filter(l => l.trim())) {
        const [, n, t] = /^(\d+)\t(.*)$/.exec(line) ?? [], en = all[n - 1]
        const bad = en === undefined ? ["not a known number and a tab"] : faults(en, t)
        if (bad.length) { wrong++; console.log(`${line.slice(0, 60)}\n   ${bad.join("; ")}`) } else { words[en] = t.trim(); added++ }
      }
      save(id, words)
      console.log(`${id}: ${added} added, ${wrong} refused, ${all.filter(k => words[k] === undefined).length} missing`)
      process.exit(wrong ? 1 : 0)
    }
  } else throw new Error("todo <id>, add <id> <file> or prune")
}
