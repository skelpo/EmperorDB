# Backup, restore and upgrade

Use a separate folder for every restore. Keep the original data, a verified backup and the matching library and server binaries until the new deployment passes its checks. One process owns the writable folder. Before 1.0, releases can change the file format.

## Get the verification tool

The 0.3.0 downloads do not include the `emperor` utility. Build it from the matching source tag with Node.js, npm and the [Perry compiler](https://github.com/PerryTS/perry) on your build machine. Keep the compiler runtime available as required by your installation. Run these commands in a new working directory.

```sh
git clone --branch v0.3.0 --depth 1 https://github.com/skelpo/EmperorDB.git release
cd release
npm ci --ignore-scripts
perry compile tools/emperor.ts -o ../emperor
cd ..
```

## Rehearse a restore

For this example the stopped database is `data`. Confirm that directory and its contents first. Run each step only if the previous one succeeded. Stop the application and server, then preserve any `data.access` file separately with restricted permissions. The database backup does not include that sibling file.

```sh
./emperor check data
mkdir safe
./emperor backup data safe
mkdir restore
./emperor backup safe restore
./emperor check restore
```

The backup command verifies its copy. A successful check prints page and transaction counts and exits with zero. Exit 1 means integrity checks failed. Exit 2 means the check could not run. On either failure, preserve the original files and diagnostics and try an earlier verified backup in another directory.

You can also take a live snapshot using [server backups](https://emperordb.dev/server/#backups). Record the snapshot time and any writes since then. An older snapshot loses later writes unless you replay them separately. Keep an independent copy off the database host.

## Check the contents

Open the restored copy read-only. Compare record counts, indexed lookups, totals and representative binary values with values recorded at backup time. This example uses the [Python record demo](https://github.com/skelpo/EmperorDB/blob/main/sdk/tests/python.py) run once in an empty directory, with the Python SDK installed and its environment active.

```python
from emperordb import Database

with Database("restore", read_only=True) as db:
    posts = db.table("posts", "id i64, slug text, views i32 = 0; unique slug")
    assert len(posts) == 1
    assert posts.find("slug", "night") == [dict(id=1, slug="night", views=9)]
    assert posts.sum("views") == 9
    assert db.bucket("settings")["blob"] == b"\0\xff"
```

## Switch and roll back

- Start `emperordb-server restore` in isolation. Wait for readiness and connect to `restore` from the same host. Run `await db.ping()` and read a known value through the client. A successful ping alone cannot verify the dataset.
- For network access, restore the matching access file alongside the new folder as `restore.access` with the original restricted permissions. Reapply the original listener, backup and service settings. Keep the old service stopped.
- Switch application configuration to the verified folder or server. Keep writes paused through the smoke test. If it fails, stop the new process and restart the original binary on the untouched original folder. After writes resume, reconcile changes before any rollback.
- Monitor disk space, growth, last successful backup and restore, failed requests, and p95 and p99 request times. Alert when free space falls below what a checkpoint and backup require, or backup age exceeds your acceptable data loss.

## Upgrade across versions

First run the same-version rehearsal. Test the target version on another disposable copy with its matching client and verification utility. Check release notes for migration requirements. Upgrade the server before clients that need new operations.

If the target cannot read the copy, stay on the old version. There is no general cross-version import tool. Use a documented version-specific migration when available, or export through the old application and import through the new one. Preserve IDs, binary data and relationships, rebuild indexes and compare counts and totals before switching. Never test conversion on your only backup.
