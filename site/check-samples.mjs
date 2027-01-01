// Run the same setup commands the language pages display, then verify the files.
import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { join, resolve } from "node:path"
import { tmpdir } from "node:os"
import { languages, commands } from "./languages.mjs"

const [folder,...only] = process.argv.slice(2)
if (!folder) throw Error("Run node site/check-samples.mjs LIB_DIR [language ...] at the root")
for (const name of only) if(!languages.some(l => l.id === name)) throw Error("Unknown language "+name)
let failed = false
for(const lang of languages) {
  if(only.length && !only.includes(lang.id)) continue
  const work = mkdtempSync(join(tmpdir(),"emperor-cover-"))
  try {
    const script = commands(lang)
      .replace("python3 sdk/install.py && . ./out/native/env.sh", 'export LIB="$EMPERORDB_LIB_DIR" EMPERORDB="$EMPERORDB_LIB_DIR/libemperordb.'+(process.platform==="darwin"?"dylib":"so")+'"')
      .replace("=/absolute/path/to/extracted-library",'="$EMPERORDB_LIB_DIR"')
      .replace('cd "$(mktemp -d)"','cd "$SAMPLE_DIR"')
    const result = spawnSync("bash",["-ec",script+`
cd "$SAMPLE_DIR"
if [[ -d cover/data ]]; then cd cover
elif [[ -d Cover/data ]]; then cd Cover
elif [[ -d emperor/data ]]; then cd emperor
fi
EMPERORDB="$CHECK_LIBRARY" PYTHONPATH="$ROOT/sdk/python" python3 - <<'PY'
from emperordb import Database
with Database("data",read_only=True) as db:
    assert db.bucket("settings").get_text("cover")=="Night skies"
PY`],{
      env:{...process.env,ROOT:process.cwd(),EMPERORDB_LIB_DIR:resolve(folder),SAMPLE_DIR:work,
        CHECK_LIBRARY:resolve(folder,"libemperordb."+(process.platform==="darwin"?"dylib":"so")),
        PYTHONDONTWRITEBYTECODE:"1"},
      encoding:"utf8"
    })
    if(result.error) throw result.error
    if(result.status !== 0){
      failed=true
      console.error("FAIL",lang.id,result.stdout.slice(-600),result.stderr.slice(-1100))
    }else console.log("PASS",lang.id)
  } finally { rmSync(work,{recursive:true,force:true}) }
}
if(failed) process.exitCode=1
