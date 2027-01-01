# EmperorDB for Java and Kotlin

[SDK status and checks](https://emperordb.dev/status/) · [Native releases](https://github.com/skelpo/EmperorDB/releases)

The npm and Cargo demos work outside a checkout. For Rust, extract the [EmperorDB 0.3.0 native library](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0) and substitute its absolute path. For the other native demos, run from the root of a pinned EmperorDB checkout with Python 3 and curl. The installer verifies the release SHA-256 before extraction and sets up a local environment under `out/native`. Run `. ./out/native/env.sh` in each new shell before building or running your app. Keep the extracted library available at runtime for dynamic bindings.

## Call a native database from Java

Build the EmperorDB JAR for Java 22 or later. Use the foreign function API through a Java wrapper with try-with-resources and indexed record queries.

You need JDK 22 or later and the shared native library. Build the JAR below, add it to the application classpath and enable native access at launch.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
javac --release 22 -d classes "$ROOT"/sdk/jvm/src/main/java/dev/emperordb/*.java
jar cf emperordb.jar -C classes .
javac --release 22 -cp emperordb.jar -d . "$ROOT/site/samples/cover.java"
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:. Cover
```

```java
import dev.emperordb.Database;

class Cover {
    public static void main(String[] args) {
        try (var db = new Database("data")) {
            var settings = db.bucket("settings");
            settings.put("cover", "Night skies");
            db.commit();
        }
    }
}
```

### Separate native access from application code

The JAR binds EmperorDB with java.lang.foreign. The launch flag permits native access for this classpath example. A Database implements AutoCloseable. It owns every table opened in its scope and checks that calls stay on the opening thread.

Use Map.of for inserts with non-null values. Use a mutable map for a nullable field. The wrapper distinguishes Integer and Long fields. Query results contain owned Java objects.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/Check.java) · [Java guide](https://emperordb.dev/languages/java/)

## Access embedded records from Kotlin/JVM

Use EmperorDB from Kotlin with use blocks, maps and a shared Java JAR. Compile a working Kotlin/JVM application with the native library.

You need Kotlin/JVM, JDK 22 or later and the shared native library. Build the Java JAR below and add it to the Kotlin compile and runtime classpaths.

This SDK is experimental and embedded. Run `python3 sdk/install.py && . ./out/native/env.sh` before using it. For offline installation pass `--archive /path/to/release.tar.gz` to the installer.

```sh
export ROOT="$PWD"
python3 sdk/install.py && . ./out/native/env.sh
cd "$(mktemp -d)"
javac --release 22 -d classes "$ROOT"/sdk/jvm/src/main/java/dev/emperordb/*.java
jar cf emperordb.jar -C classes .
kotlinc -cp emperordb.jar "$ROOT/site/samples/cover.kt" -include-runtime -d cover.jar
java --enable-native-access=ALL-UNNAMED -cp emperordb.jar:cover.jar CoverKt
```

```kotlin
import dev.emperordb.Database

fun main() {
    Database("data").use { db ->
        val settings = db.bucket("settings")
        settings.put("cover", "Night skies")
        db.commit()
    }
}
```

### Keep database work on the owning thread

Kotlin uses the same JAR as Java. The use block closes the handle when the block exits. Keep coroutines on the thread that opened the database and avoid suspension inside transaction callbacks.

Use mapOf to insert named fields. A Kotlin Int maps to i32 and a Long maps to i64. Query by index with find, then consume the returned maps outside the native call.

[Record and transaction example](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/Check.kt) · [Kotlin guide](https://emperordb.dev/languages/kotlin/)

## Saving changes

For a background save, call `saveStart` after a transaction. If it returns false, check `saveDone` periodically. True means the current save is complete. Handle errors from both calls. Writes made during a save require another save.

## Operating limits

Use one writer per folder. Serialize operations on the handle and its children. These calls run synchronously. Finish a transaction before calling commit to wait for durable storage. To share the data between processes, close the embedded handle and open the same folder with [the standalone server](https://emperordb.dev/server/).

Run `sdk/test.sh "$LIB" java kotlin` from the repository root with Python 3.10+ to verify a write, rollback, indexed read, sum and backup. See [SDK compatibility and tests](../README.md).
