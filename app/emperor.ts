// The app on EmperorDB; see server.ts.
import { loadEmperor, openEmperor } from "./db-emperor.ts"
import { run } from "./server.ts"

await run(openEmperor, loadEmperor)
