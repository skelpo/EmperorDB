# EmperorDB for C#

Run the commands from the root of an EmperorDB checkout. For native builds download the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and replace `/absolute/path/to/extracted-library` with its unpacked directory. The programs use a fresh working directory and write `settings["cover"] = "Night skies"` to a database named `data`.

## Store local .NET data with a disposable database

Add the EmperorDB C# project to a .NET 10 app. Use disposable handles, byte arrays, dictionary records and transactions from managed code.

You need .NET 10 SDK and the shared native library.

```sh
export ROOT="$PWD"
export LIB=/absolute/path/to/extracted-library
export EMPERORDB_LIB_DIR="$LIB"
case "$(uname)" in
  Darwin) export EMPERORDB="$LIB/libemperordb.dylib" ;;
  Linux)  export EMPERORDB="$LIB/libemperordb.so" ;;
esac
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
