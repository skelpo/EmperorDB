# WordPress on EmperorDB

This experimental [database drop-in](db.php) runs a fresh WordPress site without a MySQL or MariaDB server. WordPress calls its usual `$wpdb` API. [SQLite Database Integration](https://wordpress.org/plugins/sqlite-database-integration/) translates MySQL syntax. SQLite executes the SQL, and the [EmperorDB VFS](../sqlite-vfs) stores the main database pages in an EmperorDB 0.3.0 server.

This is primary storage. WordPress users, options, posts, metadata, comments, taxonomies and plugin tables share one SQL database. The rows are inside SQLite pages in a bucket. They cannot be queried as native EmperorDB tables.

**Start with a disposable new site.** There is no automatic MySQL import. Switching an existing site's configuration would select an independent database and could make the site look empty. Keep your original data and backups. Test plugin compatibility before planning a migration.

## Requirements

- A server you control running macOS or Linux. The PHP workers and EmperorDB server must run under the same OS user on the same host. Use a dedicated private directory outside the web root.
- A C compiler and SQLite extension headers. On macOS use Homebrew SQLite. On Linux install the SQLite development headers.
- 64-bit PHP 8.2 or newer with SQLite3 and PDO SQLite sharing the same loadable SQLite library. PHP must allow setting `sqlite3.extension_dir`. The plugin does not use PHP FFI.
- A fresh WordPress tree and [SQLite Database Integration 3.2.1](https://downloads.wordpress.org/plugin/sqlite-database-integration.3.2.1.zip). Extract its folder into `wp-content/plugins/sqlite-database-integration`. Leave the plugin inactive. Our drop-in loads its driver directly. Do not copy its `db.copy` file.
- The [EmperorDB server 0.3.0 release](https://github.com/skelpo/EmperorDB/releases/tag/v0.3.0). Use the standalone server binary, not the Node.js benchmark server.

## Install on a new site

The following example uses `/srv/example` as a private parent directory and `/srv/example/public` as the web root. Adjust paths to match your host.

1. From this directory, compile the extension into a dedicated directory outside the web root. In a release archive this directory is named `wordpress`.

       ../sqlite-vfs/build.sh /srv/example/sqlite-extensions

   Make the extension and its directory read-only to PHP workers. Keep only trusted native extensions there. Set the following in the PHP configuration used by your web server and CLI, using the canonical absolute path. Restart PHP workers.

       sqlite3.extension_dir = /srv/example/sqlite-extensions

2. Start the server as the same user as the PHP workers. Give that user write access to the private data directory. Keep the server running for the life of the site.

       umask 077
       mkdir -m 700 /srv/example/data
       /path/to/emperordb-server /srv/example/data

3. In a fresh `wp-config.php`, set these values **before** WordPress loads `wp-settings.php`. Replace corresponding sample definitions and set unique WordPress salts as usual. The translator uses DB_NAME for schema emulation. The MySQL connection settings are deliberately unusable.

   ```php
   define('DB_PATH', '/srv/example/data/main.emperor');
   define('DB_NAME', 'wordpress');
   define('DB_HOST', '127.0.0.1:1');
   define('DB_USER', '');
   define('DB_PASSWORD', '');
   ```

4. Install the drop-in at `wp-content/db.php`. Check first that the site does not already have a database drop-in. This is a startup file, so there is no activation button.

       cp -n db.php /srv/example/public/wp-content/db.php

5. Run the normal WordPress installer. The drop-in checks `PRAGMA emperor_storage` through PDO before loading WordPress's database driver. If the server, extension or translator is missing, it stops and logs the error. A working installation has a 16-byte `main.emperor` marker beside the server's socket.

## Limits and recovery

- Treat this as a prototype. MySQL-specific plugins, direct mysqli calls, multisite, upgrades, high traffic and power failures are unverified. Only the SQL supported by the translator can run.
- The main database is limited to just under 1 GiB. One writer at a time. Each 4 KiB block write waits for a durable server acknowledgement, so no speed improvement is claimed.
- SQLite still manages locking and a local rollback journal. Use DELETE journaling. Never remove the journal after interruption. Never copy or replace the marker as a database backup.
- To get a consistent ordinary SQLite snapshot, run the [export tool](../sqlite-vfs/export.py) while EmperorDB is running. Use an unused private destination outside the web root. Back up WordPress uploads, plugins and configuration separately.

      python3 ../sqlite-vfs/export.py /srv/example/sqlite-extensions/emperor.so /srv/example/data/main.emperor /private/backup/wp.sqlite

## Repeat the test

Give the test a clean unconfigured WordPress download, the extracted SQLite integration directory and the server executable. It builds the extension and uses a temporary copy of WordPress. Test dependencies include Python 3 and a PHP CLI with SQLite3 and PDO SQLite.

    ./test.sh /path/to/wordpress /path/to/sqlite-database-integration /path/to/emperordb-server

Verified on macOS arm64 with WordPress 7.2, PHP 8.2.29, SQLite Database Integration 3.2.1, SQLite 3.54.1 and EmperorDB 0.3.0. The test installs a site, creates and publishes a post, writes a large metadata value, tags and comments, checks that the site fails closed without the server, restarts the server and reads the data in a new PHP process. It also checks rollback, database integrity and repeated REST API requests.

## Benchmark

From the repository root, use the same three inputs as the installation test, plus a new output file. Also install mysqli, PHP OPcache and MySQL with both `mysqld` and `mysql` in its bin directory. Run as a regular user with `mysqld` on PATH. The temporary MySQL instance uses a private Unix socket.

    python3 integrations/wordpress/bench.py /path/to/wordpress /path/to/sqlite-database-integration /path/to/emperordb-server wp-results.json

The benchmark copies a clean site and installs a database for each mode. It checks post IDs, titles and body content on the REST API, checks saved metadata and revisions from fresh PHP processes, and runs an integrity check on both SQLite databases. Pass `--posts 20 --samples 3 --rounds 1` for a smoke test.

The JSON groups samples by backend, round and operation. REST rows contain elapsed milliseconds. PHP API rows also contain WordPress query count, EmperorDB requests and block writes. The last two counters apply only to EmperorDB and come from a benchmark build of the VFS. See [measurements and limitations](../RESULTS.md#wordpress-and-django).

## Embedded storage

For one process, set `EMPEROR_LIB_DIR` to the absolute directory containing the 0.3.0 C header and static library before building the VFS. Keep it set when running the benchmark to include both modes.

    export EMPEROR_LIB_DIR=/path/to/extracted-library
    integrations/sqlite-vfs/build.sh out/sqlite-vfs

Create a private empty directory. Set `DB_PATH` to the absolute path of `main.embedded.emperor` inside it. Keep `main.emperor` for the standalone server. Never mix these filenames in the same directory. The embedded VFS shares a locked engine between connections in one process. Do not fork with open connections or share the directory with another process. Use the server for multi-worker sites. Both modes use SQLite for SQL, locking and journaling. Each block change and its length commit together. The 1 GiB limit and prototype restrictions apply to both.
