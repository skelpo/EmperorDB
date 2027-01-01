# EmperorDB for C#

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Store local .NET data with a disposable database

Add the EmperorDB C# project to a .NET 10 app. Use disposable handles, byte arrays, dictionary records and transactions from managed code.

You need .NET 10 SDK and the shared native library. Run `dotnet add reference /path/to/EmperorDB/sdk/dotnet/EmperorDB/EmperorDB.csproj` in your project.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
dotnet new console -n Cover -f net10.0
cd Cover
dotnet add reference "$ROOT/sdk/dotnet/EmperorDB/EmperorDB.csproj"
cp "$ROOT/site/samples/cover.cs" Program.cs
dotnet run
```

```csharp
using EmperorDB;

using var db = Database.Open("data");
var settings = db.Bucket("settings");
settings.Put("cover", "Night skies");
db.Commit();
```

### Scope the database with using

The database implements IDisposable and closes the tables it owns. Put supports both strings and byte arrays. Get returns a nullable byte array. A table returns named values in a dictionary, with int and long preserving the native field widths.

Keep the handle on the opening thread. Use a synchronous Action for Transaction. In an asynchronous service, a dedicated worker can own the handle and execute whole operations without crossing an await.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/dotnet/Check/Program.cs) · [C# guide](https://emperordb.dev/languages/csharp/)

## Saving changes

For a background save, call `SaveStart` after a transaction. If it returns false, check `SaveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" dotnet` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
