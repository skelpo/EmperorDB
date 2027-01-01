# EmperorDB SDK and installation status

[Latest checks on main](https://github.com/skelpo/EmperorDB/actions/workflows/sdk.yml?query=branch%3Amain) · [Release builds](https://github.com/skelpo/EmperorDB/actions/workflows/release.yml) · [Change history](https://github.com/skelpo/EmperorDB/commits/main/docs/status.md)

**Last full local verification · 1 January 2027 · macOS ARM64.** All 17 language setup examples and 14 native SDK test targets passed. The links above show current automation results. The full local run covers more languages than the hosted checks.

## What you can install

| Language | Distribution | Mode |
|---|---|---|
| JavaScript, TypeScript | [npm 0.3.0](https://www.npmjs.com/package/emperordb/v/0.3.0) with native binaries | Embedded and server client |
| Rust | [crates.io 0.1.0](https://crates.io/crates/emperordb/0.1.0) plus static library | Embedded |
| C | [0.3.0 header and libraries](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) | Embedded |
| Python, Go, C++, Blood, C#, Swift | [Experimental source packages](https://github.com/skelpo/EmperorDB/tree/main/sdk) | Embedded |
| Java and Kotlin | Shared JVM package built from source | Embedded |
| PHP, Dart, Ruby, Zig, LuaJIT | [Experimental source packages](https://github.com/skelpo/EmperorDB/tree/main/sdk) | Embedded |

Use the [language guides](https://emperordb.dev/languages/) for runtime requirements. Pin a repository revision when using a source package. Separate [framework adapters](https://github.com/skelpo/EmperorDB/tree/main/integrations) can have their own network clients. The native SDKs do not all implement the same query features.

Release 0.3.0 runs on macOS 15+ ARM64 and Linux x86-64 with glibc 2.34+ for the library and 2.35+ for the server. Keep one writer per folder. Before 1.0 file compatibility can change. [Rehearse a restore](https://emperordb.dev/recovery/) before upgrading.

## Changes in source

| Area | Verified result | Availability |
|---|---|---|
| Python | Out-of-range and non-integer row IDs fail before a read, update or delete. A large ID can no longer wrap onto another row. | Source SDK |
| LuaJIT and Ruby | Integer range checks for row IDs and numeric fields | Source SDKs |
| Index migrations | The experimental bindings finish pending indexes in batches. The record programs start empty and also run over 1,001 existing rows. | Source SDKs |
| Native installation | Download, checksum validation, offline install, repeat install and rejection of a bad archive | Repository installer |
| JavaScript client | Invalid bucket opens reject immediately. Optional connection and request deadlines reject pending operations on the affected connection. | Awaiting npm release |
| Package documentation | Standalone READMEs checked inside locally packed npm, library and server archives | Awaiting release |
| Recovery | Verified a 0.3.0 backup, restored it to a new folder, checked an index and binary data and read it through the released server | [Same-version procedure](https://emperordb.dev/recovery/) |

**For npm 0.3.0 users** an invalid bucket name can still fail on the first operation. The released client lacks deadline options. A lost connection can leave the outcome of a write unknown. Check the stored result before retrying.

[Released guide](https://emperordb.dev/docs/) · [Released server](https://emperordb.dev/server/) · [Development API](https://github.com/skelpo/EmperorDB/blob/main/docs/guide.md) · [Development client](https://github.com/skelpo/EmperorDB/blob/main/docs/server.md)

## Repeat the checks

From the repository root with Node.js 26, Python 3.10+, curl and the toolchains for the selected SDKs, run the following commands.

```sh
npm ci --ignore-scripts
npm test
npm run check
npm run test:tree
python3 sdk/install.py && . ./out/native/env.sh
sdk/test.sh "$LIB" python go cpp rust
node site/check-samples.mjs "$LIB" typescript javascript rust go cpp c python
node site/build.mjs out/site
python3 site/check.py out/site
```

The push and pull request workflow uses a subset on macOS and Linux. For the full run, omit the language names in both commands. The 14 native targets passed against the released library and a local Perry build. The 17 setup examples used the release. A separate C program checks migrated backups when a C compiler is available. The current server passed 160 local socket checks against the matching client.

## Remaining work

- Publish the client and package documentation with the next release. Recheck the published artifacts before changing their status.
- Extend automated coverage beyond the core subset and qualify the full matrix on Linux. Distribute more SDKs through language registries after package and platform testing.
- Record a two-host benchmark with raw rounds, p95 and durable writes. The [current comparison](https://emperordb.dev/#frameworks) uses loopback and reports p99.
- Studio and engine development are tracked separately. Cross-version migration tooling and file compatibility depend on the engine. The restore drill covered one version.

## Keeping this page current

Edit [docs/status.md](https://github.com/skelpo/EmperorDB/blob/main/docs/status.md) with each SDK or release change. Update the date, platform and verified scope after a full run. Change published versions only after checking the registry and release downloads. The website renders this file directly. The README badge follows the latest main workflow automatically.
