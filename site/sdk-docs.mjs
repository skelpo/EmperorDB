// Regenerate repository guides with node site/sdk-docs.mjs.
import { readFileSync, writeFileSync } from "node:fs"
import { commands, languages, repo, install, migration } from "./languages.mjs"

const ticks = "`".repeat(3)
const site = "https://emperordb.dev/languages/"
const release = `[EmperorDB 0.3.0 native library](${repo}/releases/tag/v0.3.0)`
const source = l => readFileSync(`site/samples/cover.${l.ext}`, "utf8").trimEnd()
function background(id) {
  const name = ["go","csharp"].includes(id) ? "SaveStart" :
      ["python","cpp","blood","lua","ruby"].includes(id) ? "save_start" : "saveStart"
  const done = name.replace("Start","Done").replace("start","done")
  return "For a background save, call `"+name+"` after a transaction. If it returns false, check `"+done+"` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save."
}
const record = l => `- [${l.name}](${site}${l.id}/) · [${l.package}](${repo}/tree/main/${l.path}) · [Record example](${repo}/blob/main/${l.check})`
const start = `[SDK status and checks](https://emperordb.dev/status/) · [Native releases](${repo}/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the ${release} and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under \`out/native\`. Run \`. ./out/native/env.sh\` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.`

writeFileSync("sdk/README.md", `# EmperorDB SDKs

Choose your language to see installation, a short write and a complete record example. The embedded SDKs call the same Perry-compiled engine. The file format is shared across languages for a given engine version.

${languages.map(record).join("\n")}

## Choose a package

JavaScript and TypeScript use npm. Rust uses [crates.io](https://crates.io/crates/emperordb). C uses the release header. The remaining packages are available from this repository and have not been published to language registries. Java and Kotlin share one JAR. The new SDKs are experimental and embedded. They provide synchronous calls and can also start a background disk sync.

${start}

## Use the database

- Open one writer per folder. Serialize access to the database and all its children. Individual language guides explain thread and lifetime constraints.
- Use buckets for binary values and tables for records with named fields. The new SDKs cover inserts, partial updates, deletion, reads by id, indexed retrieval and numeric sums. Their query APIs differ. See each linked record example.
- Group related changes in a transaction, then commit to wait for durable storage. Close the writer before opening the same folder from another process or with [the standalone server](https://emperordb.dev/server/).
- Use a fresh directory for a backup. Keep the matching engine version for both the original and the copy. The format can change before 1.0.
- The [framework adapters](../integrations) have separate server clients. Installing an embedded SDK does not add a remote client.

## Verify the bindings

Run \`sdk/test.sh /path/to/library python go cpp\` for a subset or omit the names to run the full suite. Use Python 3.10+ and the listed toolchains. The Rust suite uses Cargo. The other record programs run twice, once from an empty folder and once on 1,001 existing rows without an index. Python reopens both the database and backup read-only and checks the index, binary settings and row values. When a C compiler is available an independent C program also verifies the migrated backup. Tests cover a successful update and rollback after a duplicate key. The full suite was run on macOS ARM64 with the 0.3.0 engine and a current Perry build.

Run \`node site/check-samples.mjs /path/to/library\` to test the setup instructions and reopen each resulting database. Set \`BLOOD\` to a compiler path for the SDK suite, or put \`blood\` on PATH for both checks.

## Maintain the bindings

Run \`python3 sdk/generate.py\` after changing the C interface and review the generated files. It emits only private FFI declarations. All public APIs are implemented in their own languages. Regenerate the SDK guides with \`node site/sdk-docs.mjs\`. The two independent benchmark engines live outside this directory.
`)

writeFileSync("site/samples/README.md", `# EmperorDB language samples

${start} After the program exits, run \`emperordb-server data\` from the directory in which it ran to share the result.

${languages.map(l => `## ${l.name}

[Language guide](${site}${l.id}/) · [Source](cover.${l.ext})

${ticks}sh
${commands(l)}
${ticks}`).join("\n\n")}
`)

for(const dir of new Set(languages.map(l=>l.path).filter(p=>p.startsWith("sdk/")&&p!=="sdk/rust"))){
 const all=languages.filter(l=>l.path===dir)
 writeFileSync(dir+"/README.md",`# EmperorDB for ${all.map(l=>l.name).join(" and ")}

${start}

${all.map(l=>`## ${l.headline}

${l.description}

You need ${l.needs}. ${install(l)}

This SDK is experimental and embedded. Run \`python3 sdk/install.py && . ./out/native/env.sh\` before using it. For offline installation pass \`--archive /path/to/release.tar.gz\` to the installer.

${ticks}sh
${commands(l)}
${ticks}

${ticks}${l.id}
${source(l)}
${ticks}

### ${l.topic}

${l.detail}

${l.next}

[Record and transaction example](${repo}/blob/main/${l.check}) · [${l.name} guide](${site}${l.id}/)`).join("\n\n")}

## Saving changes

${background(all[0].id)}

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run \`sdk/test.sh "$LIB" ${all.map(l=>l.id==="csharp"?"dotnet":l.id).join(" ")}\` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
`)
}
