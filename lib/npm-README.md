# EmperorDB for JavaScript and TypeScript

Install with `npm install emperordb`. The package includes the native library on supported platforms. If you previously used a different native SDK, run `unset EMPERORDB` to avoid loading an incompatible library. Use Node.js 26.1 or later with `node --experimental-ffi main.mjs`, Bun with `bun main.mjs` or Deno with `deno run --allow-ffi --allow-env main.mjs`.

```js
import { open } from "emperordb"

const db = open("data")
try {
  const settings = db.bucket("settings")
  settings.put("cover", "Night skies")
  db.commit()
  console.log(settings.getText("cover"))
} finally {
  db.close()
}
```

Keep one writer per folder. For several application processes, close the embedded database and run the [matching server](https://github.com/skelpo/EmperorDB/releases/tag/v@VERSION@) on the folder. The client in `emperordb/client` uses asynchronous calls. A lost connection can leave the outcome of a write unknown. Check the stored value before retrying.

[Embedded API](https://github.com/skelpo/EmperorDB/blob/v@VERSION@/docs/guide.md) · [Server and client](https://github.com/skelpo/EmperorDB/blob/v@VERSION@/docs/server.md) · [Other SDKs](https://emperordb.dev/languages/)

Before 1.0 file compatibility can change. [Rehearse a restore](https://emperordb.dev/recovery/) before upgrading.
