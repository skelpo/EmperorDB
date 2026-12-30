// What the app asks of a database. Each db-*.ts answers it for one of them; everything else is the same source everywhere.

export type Status = "draft" | "review" | "published" | "archived"

/** Times are UTC, `YYYY-MM-DD HH:MM:SS`. `fields`, `seo` and `ai` are JSON. */
export interface Content {
  id: number; typeId: number; typeSlug: string; slug: string; locale: string; translationGroupId: number
  status: Status; title: string; fields: string; seo: string; ai: string; authorId: number | null
  publishedAt: string | null; scheduledAt: string | null; revision: number; schemaRevision: number
  createdAt: string; updatedAt: string
}
export type Column = keyof Content
export interface Related { field: string; content: Content }
export interface Revision { id: number; contentId: number; revision: number; snapshot: string; authorId: number; reason: string; createdAt: string }
export interface Relation { id: number; fromId: number; fromField: string; toId: number; sortOrder: number }
export interface ContentType { id: number; slug: string; isRoutable: boolean; urlPattern: string | null; fieldsSchema: string; currentRevision: number; sortOrder: number }
export interface Menu { id: number; slug: string; label: string }
export interface MenuItem { id: number; menuId: number; parentId: number | null; label: string; url: string | null; contentId: number | null; target: string; sortOrder: number }
export interface User { id: number; email: string; displayName: string; roleId: number; status: string }
export interface Role { id: number; slug: string; capabilities: string }
/** `id` is the SHA-256 of the token, in hex. */
export interface Session { id: string; userId: number; expiresAt: string }

export interface ListQuery {
  typeSlug: string; status: Status; locale: string; authorId: number | null; limit: number
  /** Only rows after this one. Without a time the id alone decides, as in the CMS. */
  after: { publishedAt: string | null; id: number } | null
}
export type Saved = "ok" | "conflict" | "slugTaken"

/** Bytes of an answer: `buffer` up to `size`. */
export interface Bytes { buffer: Buffer; size: number }
/**
 * Whole answers to reads as bytes, for a database that can write them itself: no objects and no strings on the way. They must be
 * the same bytes as those that app.ts makes. null: there is none; undefined: the app has to make this one.
 */
export interface Fast {
  setTypes(all: ContentType[]): void
  page(typeSlug: string, slug: string, locale: string, relations: boolean): Bytes | null | undefined
  list(q: ListQuery, relations: boolean): Bytes | undefined
  menu(slug: string, locale: string): Bytes | null | undefined
  /** When it is sent: the buffer is used again. */
  free(x: Bytes): void
}

export interface Data {
  readonly fast: Fast | null
  /** The database as one request uses it: `saved` then waits only for what this request wrote or saw. */
  request(): Data
  types(): Promise<ContentType[]>
  contentById(id: number): Promise<Content | null>
  contentBySlug(typeSlug: string, slug: string, locale: string): Promise<Content | null>
  /** By field, then by their order in it. */
  related(fromId: number): Promise<Related[]>
  /** The latest publication first, then the highest id; those without a time come last. */
  list(q: ListQuery): Promise<Content[]>
  menu(slug: string): Promise<Menu | null>
  /** By parent (none first), order and id. */
  menuItems(menuId: number): Promise<MenuItem[]>
  /** Only while it has not expired. */
  session(id: string, now: string): Promise<Session | null>
  user(id: number): Promise<User | null>
  role(id: number): Promise<Role | null>
  /**
   * Replaces the row if it still has revision `was`, and adds the revision `row.revision` with `snapshot`: both or none.
   * `changed` names the columns that differ.
   */
  save(row: Content, was: number, changed: Column[], snapshot: string, authorId: number, reason: string): Promise<Saved>
  /** Resolves when nothing that a request wrote or saw can be lost any more. Every answer waits for it. */
  saved(): Promise<void>
  close(): Promise<void>
}

/** Fills an empty database. Nothing has to last before `done`. */
export interface Loader {
  type(x: ContentType): void
  role(x: Role): void
  user(x: User): void
  session(x: Session): void
  content(x: Content): void
  relation(x: Relation): void
  revision(x: Revision): void
  menu(x: Menu): void
  menuItem(x: MenuItem): void
  /** Between groups of rows; a loader that sends over a network empties its buffers here. */
  pause(): Promise<void>
  done(): Promise<void>
}
