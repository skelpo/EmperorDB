// Perry injects this constant when compiling src/disk.ts. Mirror it for Node tests.
const platforms = { darwin: 0, win32: 3, linux: 4 }
if (!Object.hasOwn(platforms, process.platform)) throw Error("Unsupported platform " + process.platform)
globalThis.__platform__ = platforms[process.platform]
