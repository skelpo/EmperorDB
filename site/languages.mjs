import { readFileSync } from "node:fs"
// Setup commands run in an empty directory with ROOT pointing at a checkout.
// The site, SDK guides and executable sample checks share this catalog.
export const repo = "https://github.com/skelpo/EmperorDB"
const jvm = `javac --release 22 -d classes "$ROOT"/sdk/jvm/src/main/java/dev/emperordb/*.java
jar cf emperordb.jar -C classes .`
export const languages = [
  {
    id: "typescript", name: "TypeScript", ext: "mts", package: "npm", path: "js",
    headline: "Keep typed application state in a local folder",
    description: "Use EmperorDB from TypeScript with typed buckets and indexed tables. Run a small Node.js example and see how to ship the engine with a Perry application.",
    needs: "Node.js 26.1 or later and npm",
    setup: `unset EMPERORDB
npm install emperordb
cp "$ROOT/site/samples/cover.mts" .
node --experimental-ffi cover.mts`,
    topic: "Type a bucket once",
    detail: "Import Bucket as a type when passing an open bucket into your handlers. The runtime keeps the database open while those handlers run. A settings lookup can return text or binary data. Put records that need sorting or selection in a table.",
    next: "Node.js loads the native binary from npm. To compile an application with Perry, use the compiled TypeScript example. The two routes share the same database files.",
    check: "examples/typescript/main.ts"
  },
  {
    id: "javascript", name: "JavaScript", ext: "mjs", package: "npm", path: "js",
    headline: "Share one database across Node.js requests",
    description: "Embed EmperorDB in Node.js, Bun or Deno. Save a setting, choose when to wait for disk and connect Express or Fastify to the standalone server.",
    needs: "Node.js 26.1 or later and npm for this example",
    setup: `unset EMPERORDB
npm install emperordb
cp "$ROOT/site/samples/cover.mjs" .
node --experimental-ffi cover.mjs`,
    topic: "Reuse the open handle",
    detail: "Open the database at application startup and pass buckets or tables into request handlers. Keep the updates for one request together in a transaction. Use commit() to wait for storage or await db.saved() to keep the event loop available.",
    next: "With multiple workers, run emperordb-server once and connect each worker. The JavaScript package includes both open and connect. The Express and Fastify plugins also accept a server connection.",
    check: "examples/javascript/main.mjs"
  },
  {
    id:"rust", name:"Rust", ext:"rs", package:"crates.io", path:"sdk/rust",
    headline:"Let Rust manage the database lifetime",
    description:"Add the emperordb Rust crate with Cargo. Use safe handles, owned rows, transactions and indexed queries backed by the native EmperorDB static library.",
    needs:"Cargo and the static native library",
    setup:`cargo new --bin cover
cd cover
cargo add emperordb
cp "$ROOT/site/samples/cover.rs" src/main.rs
cargo run --release`,
    topic:"Borrow handles and keep owned results",
    detail:"Buckets borrow their Database and a cursor borrows its table. The compiler prevents a live bucket from being used after the database closes. Row values are owned, so you can keep a result after dropping the table. A failed transaction or a panic that unwinds rolls back the group.",
    next:"The handle is Send and requires serialized access. In Axum, use a mutex and blocking workers for embedded calls. For explicit close errors, call db.close() before the owner goes out of scope.",
    check:"examples/rust/main.rs"
  },
  {
    id:"go", name:"Go", ext:"go", path:"sdk/go", package:"Go module",
    headline:"Open an embedded database from a Go service",
    description:"Use EmperorDB in Go through a cgo module. Read binary values, insert named fields, handle duplicate keys and roll back failed writes.",
    needs:"Go 1.20 or later, cgo, a C compiler and the native library",
    setup:`go mod init example.com/cover
go mod edit -replace github.com/skelpo/EmperorDB/sdk/go="$ROOT/sdk/go"
go get github.com/skelpo/EmperorDB/sdk/go@v0.0.0
cp "$ROOT/site/samples/cover.go" .
export CGO_CFLAGS="-I$LIB" CGO_LDFLAGS="-L$LIB"
go build -ldflags="-w -extldflags=-Wl,-rpath,$LIB" -o cover .
./cover`,
    topic:"Keep a transaction on one goroutine",
    detail:"Pass the open DB to a worker that owns it, or serialize access around entire transactions. The cgo calls stay inside the module. Get returns a nil slice for a missing key and a non-nil slice for an empty value. PutBytes accepts binary payloads.",
    next:"Use Fields for inserts and partial updates. Transaction rolls back if the function returns an error or panics. Use errors.Is with emperordb.Exists to handle a duplicate unique key. The separate Gin integration provides HTTP middleware.",
    check:"sdk/go/cmd/check/main.go"
  },
  {
    id:"python", name:"Python", ext:"py", path:"sdk/python", package:"pip · local",
    headline:"Persist Python dictionaries and indexed records",
    description:"Use the EmperorDB Python SDK for local storage with context managers, binary keys, typed rows and filtered queries. Install from source with pip.",
    needs:"Python 3.10 or later and the shared native library",
    shared:true,setup:`python3 -m venv .venv
.venv/bin/python -m pip install "$ROOT/sdk/python"
.venv/bin/python "$ROOT/site/samples/cover.py"`,
    topic:"Treat a bucket like a mapping",
    detail:"A missing subscript raises KeyError. Use get for optional bytes or get_text to decode a UTF-8 value. The database context manager closes the native handle. A separate transaction context rolls back when the block raises an exception.",
    next:"Store records in tables to query by an index, apply filters and return dictionaries. The find method materializes its results, so use limit and offset for large sets. Keep each connection on its opening thread.",
    check:"sdk/tests/python.py"
  },
  {
    id:"cpp",name:"C++",ext:"cpp",path:"sdk/cpp",package:"C++20 header",
    headline:"Own database resources with RAII",
    description:"Link EmperorDB into a C++20 application with a header-only wrapper. Manage native handles with RAII and read owned values with std::optional and std::variant.",
    needs:"A C++20 compiler and the native static archive",
    setup:`c++ -std=c++20 -I"$LIB" -I"$ROOT/sdk/cpp/include" \\
  "$ROOT/site/samples/cover.cpp" "$LIB/libemperordb.a" -pthread -o cover
./cover`,
    topic:"Use the wrapper from CMake",
    detail:"Add sdk/cpp with add_subdirectory and link EmperorDB::EmperorDB. Configure CMake with EMPERORDB_LIB_DIR in the environment. The header accepts string views on writes and returns owned strings on reads, including embedded zero bytes.",
    next:"Database and child objects share ownership. Call close explicitly to observe storage errors. Use a transaction lambda to roll back on exceptions and store named fields as variants with explicit integer sizes.",
    check:"sdk/tests/cpp.cpp"
  },
  {
    id:"blood",name:"Blood",ext:"blood",path:"sdk/blood",package:"Blood package",
    headline:"Give a Blood program one linear database owner",
    description:"Link the native EmperorDB library into Blood. Build the package, save binary values and use a linear database handle for table updates and indexed reads.",
    needs:"Blood 0.0.28, a C compiler, ar and the native static archive",
    setup:`"$ROOT/sdk/blood/build.sh" emperor
cp "$ROOT/site/samples/cover.blood" emperor/
cd emperor
blood build emperor.main --opt 3 -o "$PWD/cover"
./cover`,
    topic:"Build the local package",
    detail:"The build script stages both static archives inside the Blood package and declares the native service symbols. Its C adapter converts Blood slices to checked 32-bit lengths. Application code passes byte slices and handles errors through fails.",
    next:"A linear Database owns one current table, row buffer and query. Opening another table replaces that selection. Reset the row between writes. Use begin and finish for a transaction, undo on failure and commit before closing.",
    check:"sdk/tests/check.blood"
  },
  {
    id:"c",name:"C",ext:"c",path:"include",package:"C ABI",
    headline:"Control the engine through its native C interface",
    description:"Embed EmperorDB with emperordb.h and a static archive. Learn the byte-length convention, status codes, buffer sizing and handle ownership for C callers.",
    needs:"A C compiler, emperordb.h and the native static archive",
    setup:`cc -I"$LIB" "$ROOT/site/samples/cover.c" "$LIB/libemperordb.a" -pthread -o cover
./cover`,
    topic:"Pass bytes with explicit lengths",
    detail:"Names use UTF-8. Keys and values can contain zero bytes. For a variable-sized read, call emperor_get with an empty buffer to learn the required length, then supply enough space. A return value of -1 means the key is missing.",
    next:"Check emperor_status after opening, including when a handle is returned. Release queries and rows before closing the table. Check the return value of emperor_commit when the caller needs confirmation that the write reached disk.",
    check:"examples/c/main.c"
  },
  {
    id:"csharp",name:"C#",ext:"cs",path:"sdk/dotnet",package:".NET project",shared:true,
    headline:"Store local .NET data with a disposable database",
    description:"Add the EmperorDB C# project to a .NET 10 app. Use disposable handles, byte arrays, dictionary records and transactions from managed code.",
    needs:".NET 10 SDK and the shared native library",
    setup:`dotnet new console -n Cover -f net10.0
cd Cover
dotnet add reference "$ROOT/sdk/dotnet/EmperorDB/EmperorDB.csproj"
cp "$ROOT/site/samples/cover.cs" Program.cs
dotnet run`,
    topic:"Scope the database with using",
    detail:"The database implements IDisposable and closes the tables it owns. Put supports both strings and byte arrays. Get returns a nullable byte array. A table returns named values in a dictionary, with int and long preserving the native field widths.",
    next:"Keep the handle on the opening thread. Use a synchronous Action for Transaction. In an asynchronous service, a dedicated worker can own the handle and execute whole operations without crossing an await.",
    check:"sdk/dotnet/Check/Program.cs"
  },
  {
    id:"java",name:"Java",ext:"java",path:"sdk/jvm",package:"JVM JAR",shared:true,
    headline:"Call a native database from Java",
    description:"Build the EmperorDB JAR for Java 22 or later. Use the foreign function API through a Java wrapper with try-with-resources and indexed record queries.",
    needs:"JDK 22 or later and the shared native library",
    setup:jvm+`
javac --release 22 -cp emperordb.jar -d . "$ROOT/site/samples/cover.java"
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:. Cover`,
    topic:"Separate native access from application code",
    detail:"The JAR binds EmperorDB with java.lang.foreign. The launch flag permits native access for this classpath example. A Database implements AutoCloseable. It owns every table opened in its scope and checks that calls stay on the opening thread.",
    next:"Use Map.of for inserts with non-null values. Use a mutable map for a nullable field. The wrapper distinguishes Integer and Long fields. Query results contain owned Java objects.",
    check:"sdk/tests/Check.java"
  },
  {
    id:"kotlin",name:"Kotlin",ext:"kt",path:"sdk/jvm",package:"Kotlin/JVM",shared:true,
    headline:"Access embedded records from Kotlin/JVM",
    description:"Use EmperorDB from Kotlin with use blocks, maps and a shared Java JAR. Compile a working Kotlin/JVM application with the native library.",
    needs:"Kotlin/JVM, JDK 22 or later and the shared native library",
    setup:jvm+`
kotlinc -cp emperordb.jar "$ROOT/site/samples/cover.kt" -include-runtime -d cover.jar
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:cover.jar CoverKt`,
    topic:"Keep database work on the owning thread",
    detail:"Kotlin uses the same JAR as Java. The use block closes the handle when the block exits. Keep coroutines on the thread that opened the database and avoid suspension inside transaction callbacks.",
    next:"Use mapOf to insert named fields. A Kotlin Int maps to i32 and a Long maps to i64. Query by index with find, then consume the returned maps outside the native call.",
    check:"sdk/tests/Check.kt"
  },
  {
    id:"swift",name:"Swift",ext:"swift",path:"sdk/swift",package:"SwiftPM",
    headline:"Persist Swift values in a native macOS app",
    description:"Use the EmperorDB Swift package on Apple silicon. Store Foundation Data, map typed rows to Swift values and handle failed writes with throws.",
    needs:"Swift 5.9 or later and a matching native static archive",
    setup:`cp -R "$ROOT/sdk/swift/Sources" .
cp "$ROOT/sdk/swift/Package.swift" .
cp "$ROOT/site/samples/cover.swift" Sources/Check/main.swift
swift run -Xcc "-I$LIB" -Xlinker "$LIB/libemperordb.a" Check`,
    topic:"Pass Data without converting to text",
    detail:"The bucket overloads accept String or Foundation Data. A get operation returns optional Data, which distinguishes an absent key from an empty value. Fields use an enum for booleans, integers, text, bytes and null.",
    next:"Add sdk/swift as a local SwiftPM dependency and select the EmperorDB product for your target. Use the header directory and archive shown above when linking. These instructions target a desktop application. The release does not include iOS binaries.",
    check:"sdk/swift/Sources/Check/main.swift"
  },
  {
    id:"php",name:"PHP",ext:"php",path:"sdk/php",package:"Composer · path",shared:true,
    headline:"Read native tables in a PHP worker",
    description:"Use EmperorDB from PHP 8.2 with FFI. Save binary strings, query associative records and choose between a single embedded worker and a database server.",
    needs:"PHP 8.2 or later with FFI enabled and the shared library",
    setup:`php -d ffi.enable=1 "$ROOT/site/samples/cover.php"`,
    topic:"Choose the lifetime of the writer",
    detail:"The SDK suits a CLI command or a long-running worker that owns its database folder. Multiple PHP-FPM workers cannot all open the same folder for writing. For shared access use a server integration such as the Statamic adapter.",
    next:"The example loads the local PHP source. Composer users can add sdk/php as a path repository and require skelpo/emperordb. Table reads return associative arrays. Throwing inside a transaction rolls back its changes.",
    check:"sdk/tests/php.php"
  },
  {
    id:"dart",name:"Dart",ext:"dart",path:"sdk/dart",package:"Dart package",shared:true,
    headline:"Use a native store in a Dart desktop application",
    description:"Connect Dart to the native EmperorDB library through dart:ffi. Read Uint8List payloads, update typed map fields and use synchronous transactions.",
    needs:"Dart 3.3 or later and the shared library",
    setup:`mkdir -p example
cp -R "$ROOT/sdk/dart/lib" .
cp "$ROOT/sdk/dart/pubspec.yaml" .
cp "$ROOT/site/samples/cover.dart" example/cover.dart
dart pub get --offline
dart run example/cover.dart`,
    topic:"Keep the database on one isolate",
    detail:"Use sdk/dart as a local path dependency. Open the database inside its owning isolate. Send copied byte arrays or maps to other isolates. This avoids sharing a native pointer between independent workers.",
    next:"Use Uint8List for binary values. Keep transaction callbacks synchronous and place close in finally. The current native releases cover desktop macOS on Apple silicon and Linux x86-64. Mobile Flutter builds need a matching native library.",
    check:"sdk/dart/example/check.dart"
  },
  {
    id:"ruby",name:"Ruby",ext:"rb",path:"sdk/ruby",package:"Local gem",shared:true,
    headline:"Give a Ruby script a persistent key/value store",
    description:"Use the EmperorDB Ruby gem from source with Fiddle. Work with binary strings, symbol-keyed row hashes and transaction blocks.",
    needs:"Ruby 2.6 or later with Fiddle and the shared library",
    setup:`ruby -I"$ROOT/sdk/ruby/lib" "$ROOT/site/samples/cover.rb"`,
    topic:"Use blocks for cleanup",
    detail:"EmperorDB.open closes the handle at block exit. A separate transaction block groups changes. If a duplicate index value raises EmperorDB::Error, inspect its code and let the block unwind to roll back.",
    next:"Bucket reads return binary strings or nil. Table snapshots use symbol keys and decode text fields as UTF-8. Use the local gem path in Bundler for a project. Keep operations on the thread that opened the database.",
    check:"sdk/tests/ruby.rb"
  },
  {
    id:"zig",name:"Zig",ext:"zig",path:"sdk/zig",package:"Zig module",
    headline:"Control allocation for embedded data in Zig",
    description:"Compile EmperorDB with Zig and a native archive. Choose the allocator for reads, use error unions and defer cleanup of queries and rows.",
    needs:"Zig 0.15.2 and the native static archive",
    setup:`cp "$ROOT/sdk/zig/emperordb.zig" "$ROOT/site/samples/cover.zig" .
if [ "$(uname)" = Darwin ]; then
  zig build-exe cover.zig -target aarch64-macos.15.0 -lc -I"$LIB" "$LIB/libemperordb.a"
else
  zig build-exe cover.zig -lc -I"$LIB" "$LIB/libemperordb.a"
fi
./cover`,
    topic:"Make buffer ownership explicit",
    detail:"Supply an allocator to bucket.get or row.bytes and free returned slices with that allocator. A missing key yields null. The SDK maps native failures to Zig error values so callers can distinguish duplicate keys and read-only writes.",
    next:"Pass an anonymous struct to insert or update. Use defer as you acquire resources so rows and queries close before the table and database. Keep owners in place and avoid copying them. Defer transaction cleanup so an unfinished group rolls back.",
    check:"sdk/zig/check.zig"
  },
  {
    id:"lua",name:"LuaJIT",ext:"lua",path:"sdk/lua",package:"Lua module",shared:true,
    headline:"Persist binary Lua strings with LuaJIT",
    description:"Load the EmperorDB LuaJIT module and native library. Use binary strings, table records, indexed reads and protected transaction calls.",
    needs:"LuaJIT with its FFI module and the shared library",
    setup:`LUA_PATH="$ROOT/sdk/lua/?.lua;;" luajit "$ROOT/site/samples/cover.lua"`,
    topic:"Use the LuaJIT FFI module",
    detail:"The package loads C declarations internally and passes Lua strings with explicit lengths. Binary data can contain zero bytes. Standard PUC Lua does not provide the LuaJIT FFI interface required by this module.",
    next:"Use colon syntax for database methods. Table reads keep 64-bit values as cdata to avoid losing precision. Use the module’s null sentinel to distinguish a null field from an omitted key. Close the database explicitly.",
    check:"sdk/tests/lua.lua"
  }
]

export function commands(lang) {
  const temp = 'cd "$(mktemp -d)"\n'
  if (lang.path === "js" || lang.id === "rust") {
    const file = "cover." + lang.ext
    const source = readFileSync(new URL("./samples/"+file, import.meta.url), "utf8").trimEnd()
    const rust = lang.id === "rust"
    const env = rust ? "export EMPERORDB_LIB_DIR=/absolute/path/to/extracted-library\n" : ""
    return env + temp + lang.setup.replace(/^cp .+$/m, () =>
      "cat > "+(rust ? "src/main.rs" : file)+" <<'SOURCE'\n"+source+"\nSOURCE")
  }
  return 'export ROOT="$PWD"\npython3 sdk/install.py && . ./out/native/env.sh\n' + temp + lang.setup
}

export function install(lang) {
  const instructions = {
    javascript: "Run `npm install emperordb` in your app. Use `emperordb/client` for the standalone server.",
    typescript: "Run `npm install emperordb` in your app. Type declarations are bundled. Use `emperordb/client` for server access.",
    rust: "Run `cargo add emperordb` and set `EMPERORDB_LIB_DIR` to the directory containing libemperordb.a before building.",
    c: "Add the released header directory to your include path and link libemperordb.a with pthread.",
    python: "In your virtual environment, run `python3 -m pip install ./sdk/python` from the checkout.",
    go: "Use `go mod edit -replace github.com/skelpo/EmperorDB/sdk/go=/path/to/EmperorDB/sdk/go` in your app and add the module as shown below. Keep the cgo flags for your build.",
    cpp: "Add sdk/cpp with add_subdirectory in CMake and link EmperorDB::EmperorDB.",
    blood: "Run `sdk/blood/build.sh /path/to/package` to stage the bindings and libraries, then put your main function in the package.",
    csharp: "Run `dotnet add reference /path/to/EmperorDB/sdk/dotnet/EmperorDB/EmperorDB.csproj` in your project.",
    java: "Build the JAR below, add it to the application classpath and enable native access at launch.",
    kotlin: "Build the Java JAR below and add it to the Kotlin compile and runtime classpaths.",
    swift: "Add sdk/swift as a local SwiftPM package and use the EmperorDB product with the include and linker flags shown below.",
    php: "Use sdk/php as a Composer path repository for skelpo/emperordb. Enable the FFI extension in the worker.",
    dart: "Add sdk/dart as a local path dependency in pubspec.yaml.",
    ruby: "Add sdk/ruby as a path dependency in your Gemfile or include sdk/ruby/lib on the Ruby load path.",
    zig: "Copy sdk/zig/emperordb.zig alongside your Zig source. Pass the library and header paths to the compiler.",
    lua: "Add sdk/lua/?.lua to LUA_PATH. Use LuaJIT to load the FFI module."
  }
  if (!instructions[lang.id]) throw Error("Missing installation instructions for "+lang.id)
  return instructions[lang.id]
}

export function migration({id}) {
  if (id === "rust") return "To finish an index added to existing rows, repeat `while !table.tidy(1000)? {}` until complete."
  if (id === "c") return "Repeat `emperor_table_tidy(table, 1000)` while it returns EMPEROR_MORE. Check the final status."
  if (["typescript","javascript"].includes(id)) return "For embedded tables, `while (table.tidy(1000)) {}` builds pending indexes. True means more work remains."
  const method = ["go","csharp"].includes(id) ? "BuildIndexes" :
    ["python","cpp","blood","lua","ruby"].includes(id) ? "build_indexes" : "buildIndexes"
  const target = id === "blood" ? "the database with the new table active" : "the table"
  return "After adding an index to existing rows, call `"+method+"()` on "+target+" before indexed reads. This synchronous call processes batches of 1,000 until complete. Handle errors such as duplicate keys, then commit a successful migration."
}
