// Fixed texts as bytes, for the native files: all in one array, and where each starts.
/** What http-parse.ts looks for, in lower case. The numbers there are the places here. */
export const WORDS = ["http/", "host", "connection", "close", "keep-alive", "content-length", "transfer-encoding", "chunked", "expect", "100-continue", "http://"]

export function toWords(words: string[]): { bytes: Uint8Array; starts: Uint32Array } {
  const starts = new Uint32Array(words.length + 1)
  words.forEach((w, i) => { starts[i + 1] = starts[i] + w.length })
  return { bytes: new TextEncoder().encode(words.join("")), starts }
}
/** What http.ts writes. */
export const ANSWERS = ["HTTP/1.1 ", "\r\ncontent-type: application/json; charset=utf-8\r\ncontent-length: ", "\r\ndate: ", "\r\nconnection: close", "\r\n\r\n", "HTTP/1.1 100 Continue\r\n\r\n",
  "SunMonTueWedThuFriSat", "JanFebMarAprMayJunJulAugSepOctNovDec", " GMT", "\r\nconnection: keep-alive",
  "200 OK", "400 Bad Request", "401 Unauthorized", "403 Forbidden", "404 Not Found", "408 Request Timeout", "409 Conflict", "413 Payload Too Large", "417 Expectation Failed", "422 Unprocessable Entity",
  "431 Request Header Fields Too Large", "500 Internal Server Error", "501 Not Implemented", "503 Service Unavailable", "505 HTTP Version Not Supported"]
/** What loop.ts compares and writes. */
export const PARTS = ["/api/v1/content/by-slug/", "/api/v1/content", "/api/v1/menus/", "locale", "include", "type", "sort", "status", "limit", "authorId", "cursor", "relations", "published", "-publishedAt", "en", "GET",
  ',"pagination":{"nextCursor":', "null", ',"hasMore":false}}', ',"hasMore":true}}', '{"publishedAt":', ',"id":', "cookie"]
/** For each status of an answer its place in `ANSWERS`. */
export const wordOf = (status: number): number => { const i = ANSWERS.findIndex((w, k) => k >= 10 && w.startsWith(String(status))); return i < 0 ? 21 : i }
