// Run the HTTP client on a different event loop from the app. IPC is outside the timer.
import { time } from "./timing.mjs"

process.on("message", async ({ url, count, concurrency }) => {
  try {
    const stats = await time(async slug => {
      const response = await fetch(url + slug)
      if (!response.ok) throw new Error(await response.text())
      return response.text()
    }, "HTTP", count, concurrency)
    process.send(stats)
  } catch (error) { process.send({ error: error.stack }) }
})
