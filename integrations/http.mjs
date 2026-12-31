import plugin from "fastify-plugin"

// A single set of handles for the lifetime of the app. A caller-supplied
// database always remains the caller's responsibility.
function connect(open, { db, folder, memory, tables }) {
  if ((db == null) === (folder == null)) throw new TypeError("EmperorDB: give either db or folder")
  if (!db && !open) throw new TypeError("EmperorDB: pass a connected client as db")
  const database = db ?? open(folder, { memory })
  const close = () => { if (!db) database.close() }
  try {
    const handles = tables?.(database) ?? {}
    if (typeof handles.then === "function") {
      Promise.resolve(handles).catch(() => {})
      throw new TypeError("EmperorDB: tables must be synchronous")
    }
    const context = Object.freeze({ db: database, tables: Object.freeze({ ...handles }) })
    return { context, close }
  } catch (error) {
    close()
    throw error
  }
}

export function plugins(open) {
  function expressEmperor(options) {
    const { context, close } = connect(open, options)
    function middleware(req, res, next) {
      if ("emperor" in req) return next(new Error("EmperorDB: request.emperor already exists"))
      req.emperor = context
      next()
    }
    middleware.close = close
    return middleware
  }

  const fastifyEmperor = plugin(async function emperor(app, options) {
    if (app.hasRequestDecorator("emperor")) throw new Error("EmperorDB: request.emperor already exists")
    const { context, close } = connect(open, options)
    app.addHook("onClose", async () => close())
    app.decorateRequest("emperor", { getter: () => context })
  }, { name: "emperordb", fastify: "5.x" })
  return { expressEmperor, fastifyEmperor }
}
