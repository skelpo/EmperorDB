import { languages, commands, repo, install, migration } from "./languages.mjs"

export const url = id => `/languages/${id}/`
export const chips = () => `<ul class=list>${languages.map(l=>`<li><a href="${url(l.id)}">${l.name}</a></li>`).join("")}</ul>`

export const styles = `
.guides{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:16px;margin-block:36px 20px;list-style:none;padding:0;max-width:none}
.guides li{margin:0}.guides a{display:block;height:100%;text-decoration:none;padding:22px;border-radius:14px;border:1px solid var(--line);color:var(--ink)}
.guides a:hover{border-color:var(--link);background:var(--code)}
.guides b{font-size:23px;display:block;letter-spacing:-.03em}.guides b:after{content:"→";color:var(--link);float:inline-end}
.guides small,.sdk .crumb{color:var(--link);font-size:14px;font-weight:600}.guides span{display:block;line-height:1.45;margin-top:12px;color:var(--soft)}
.sdk .crumb{display:inline-block;margin-bottom:24px;text-decoration:none}
.sdk .crumb:hover{text-decoration:underline}
.sdk .window b{padding-inline-end:86px}.sdk .window pre{font-size:13px;tab-size:2}
.sdk .in{padding-block:clamp(40px,6vw,80px)}
.sdk h1{overflow-wrap:anywhere}
.setup{display:grid;grid-template-columns: minmax(0, .8fr) minmax(0,1.3fr);gap:clamp(24px,5vw,68px)}
.setup .code{margin:0}.setup pre{padding-top:48px;white-space:pre-wrap;overflow-wrap:anywhere}
.setup p:last-child{margin-bottom:0}
@media(max-width:850px){.setup{grid-template-columns:1fr}}
@media(max-width:480px){header .in{column-gap:12px}header a{font-size:13px}header .name{width:100%}}
@media(max-width:385px){header .in{column-gap:10px}header a:last-child{display:none}}
`

const fence = "`".repeat(3)
const json = data => `<script type="application/ld+json">${JSON.stringify({"@context":"https://schema.org",...data}).replaceAll("<","\\u003c")}</script>`

export function buildGuides({page,code,read,esc,inline,band,site,version}) {
  const title = "EmperorDB language guides and native SDKs"
  const intro = "Choose a language to run an embedded write, learn how to close the database and see a complete record example. Every guide uses the same EmperorDB file format for this release."
  const list = languages.map(l=>`- [${l.name}](${url(l.id)}) · ${l.headline}`).join("\n")
  const schema = json({"@type":"ItemList",name:title,itemListElement:languages.map((l,i)=>({
    "@type":"ListItem",position:i+1,name:"EmperorDB for "+l.name,url:site+url(l.id)
  }))})
  const cards = languages.map(l=>`<li><a href="${url(l.id)}"><b>${l.name}</b><small>${l.package}</small><span>${l.headline}</span></a></li>`).join("")
  const dist = "[Current SDK status and checks](/status/) · JavaScript and TypeScript use npm. Rust uses crates.io. The C interface ships in the native archive. The other guides use experimental SDKs from the [source repository]("+repo+"/tree/main/sdk)."
  page("/languages/",title,intro,schema+band(`<h1>${title}</h1><p class=lead>${intro}</p><p>${inline(dist)}</p><ul class=guides>${cards}</ul>`),
    `# ${title}\n\n${intro}\n\n${dist}\n\n${list}\n`)

  for(const l of languages){
    const path = url(l.id), name = l.name
    const heading = "EmperorDB for "+name
    const title = heading+" · Embedded database "+(l.id==="c"?"API":"SDK")
    const source = read("site/samples/cover."+l.ext).trimEnd()
    const setup = commands(l)
    const file = "cover."+l.ext
    const native = l.path!=="js"
    const download = l.id === "rust" ? ` Download the [native library for ${version}](${repo}/releases/tag/v${version}) and set EMPERORDB_LIB_DIR below to the extracted folder.` : ""
    const needs = `You need ${l.needs}.${download}`
    const outcome = "The program creates a data folder, writes Night skies under the key cover in the settings bucket and waits for the write to reach disk."
    const run = native && l.id !== "rust"
      ? `Run from the root of [the repository](${repo}) with Python 3 and curl. The installer verifies the native archive for ${version}. Source \`out/native/env.sh\` in each new shell.`
      : "This demo runs in a temporary directory without cloning the repository."
    const app = install(l), indexes = migration(l)

    const deeper = `[Record and transaction example](${repo}/blob/main/${l.check}) · [Browse the package](${repo}/tree/main/${l.path})` +
      (l.id==="blood" ? "" : ` · [${native && l.id !== "rust" ? "C interface example" : "Complete "+name+" program"}](/examples/${l.id}/)`)
    const link = l.id==="rust" ? "https://crates.io/crates/emperordb" : native ? repo+"/tree/main/"+l.path : "https://www.npmjs.com/package/emperordb"
    const note = l.id==="rust" ? "Cargo installs the published crate. The build also needs libemperordb.a." :
      l.path.startsWith("sdk/") ? "This experimental embedded package is installed from source." :
      native ? "The release contains the C header and both static and shared libraries." : "The npm package includes the native library on supported systems."
    const sharing = "Keep one writer per folder. To share the data between processes, close the embedded database and start the [standalone server](/server/) on that folder. Each application then needs a server client."
    const info = json({"@type":"TechArticle",headline:heading,description:l.description,url:site+path,
      author:{"@type":"Organization",name:"Skelpo GmbH",url:"https://skelpo.com"},
      about:{"@type":"SoftwareSourceCode",name:heading,programmingLanguage:name,codeRepository:repo,url:link}})
    const crumbs = json({"@type":"BreadcrumbList",itemListElement:[["EmperorDB","/"],["Languages","/languages/"],[name,path]].map(([label,where],i)=>({
      "@type":"ListItem",name:label,position:i+1,item:site+where
    }))})
    const hero = `<div class="band hero sdk"><div class=in><div><a class=crumb href="/languages/">← All language guides</a><h1>EmperorDB for <span>${name}</span></h1>
<p>${esc(l.description)}</p><div class=go><a href="#setup">Run the example</a><a href="${link}">${l.package} ↗</a></div>
<p class=meta>${note} <a href="/status/">SDK status</a></p></div><div class=window><b>${file}</b>${code(source,l.id)}</div></div></div>`
    const how = band(`<div class=setup><div><h2>${l.headline}</h2><p>${inline(needs)}</p><p>${inline(app)}</p><p>${inline(run)}</p><p class=small>${outcome}</p></div>${code(setup,"sh")}</div>`,"setup")
    const detail = band(`<div class=two><div><h2>${l.topic}</h2><p>${esc(l.detail)}</p><p>${esc(l.next)}</p><p>${inline(indexes)}</p></div>
<div><h2>Explore the ${name} API</h2><p>${inline(deeper)}</p><p>${inline(sharing)}</p><p><a href="/docs/">Database guide</a> · <a href="/benchmarks/">Performance measurements</a></p></div></div>`)
    const md = [`# ${heading}`,l.description,note,"[SDK status](/status/)",`${fence}${l.id}\n${source}\n${fence}`,`## ${l.headline}`,needs,app,run,`${fence}sh\n${setup}\n${fence}`,outcome,`## ${l.topic}`,l.detail,l.next,indexes,deeper,sharing,"[Other language guides](/languages/)"].join("\n\n")
    page(path,title,l.description,info+crumbs+hero+how+detail,md+"\n")
  }
}
