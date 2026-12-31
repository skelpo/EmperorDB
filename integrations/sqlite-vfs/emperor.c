// SQLite VFS for the local EmperorDB 0.3 server or embedded library. Only a designated main.emperor
// file is virtual. SQLite's unix VFS owns locks, rollback journals and temp files.
// V1 methods deliberately disable WAL and mmap. See server/PROTOCOL.md.
#include <sqlite3ext.h>
SQLITE_EXTENSION_INIT1
#ifdef EMPEROR_EMBEDDED
#include "emperordb.h"
#endif
#include <errno.h>
#include <stdint.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/time.h>
#include <sys/un.h>
#include <unistd.h>

#define BLOCK 4096
#define MAX_SIZE (1024u * 1024u * 1024u - BLOCK)
#define MARKER "EmperorDB VFS 1\n"
#define MAIN "/main.emperor"
#define LOCAL "/main.embedded.emperor"

typedef unsigned char Byte;
#ifdef EMPEROR_EMBEDDED
// WordPress opens a second connection during installation. Share one engine
// per directory in this process. SQLite's own locks still govern transactions.
#include <pthread.h>
#include <sys/stat.h>
typedef struct Owner {
    dev_t device;
    ino_t inode;
    emperor_db *db;
    uint32_t bucket, refs;
    struct Owner *next;
} Owner;
static Owner *owners;
static pthread_mutex_t engine_lock = PTHREAD_MUTEX_INITIALIZER;

static Owner *acquire(const char *path) {
    size_t n = strlen(path) - strlen(LOCAL);
    char *dir = sqlite3_mprintf("%.*s", (int)n, path);
    if (!dir) return NULL;
    struct stat st;
    int bad = stat(dir, &st);
    sqlite3_free(dir);
    if (bad) return NULL;
    pthread_mutex_lock(&engine_lock);
    Owner *o = owners;
    while (o && (o->device != st.st_dev || o->inode != st.st_ino)) o = o->next;
    if (o) {
        ++o->refs;
    } else if ((o = sqlite3_malloc(sizeof(*o)))) {
        static const Byte bucket[] = "sqlite_main_v1";
        *o = (Owner){.device = st.st_dev, .inode = st.st_ino, .refs = 1};
        o->db = emperor_open((const Byte *)path, n, 64, 1);
        if (emperor_status(o->db) ||
            !(o->bucket = emperor_bucket(o->db, bucket, sizeof(bucket)-1)) ||
            emperor_commit(o->db)) {
            emperor_close(o->db);
            sqlite3_free(o);
            o = NULL;
        } else {
            o->next = owners;
            owners = o;
        }
    }
    pthread_mutex_unlock(&engine_lock);
    return o;
}

static int release_owner(Owner *o) {
    pthread_mutex_lock(&engine_lock);
    int status = 0;
    if (!--o->refs) {
        Owner **link = &owners;
        while (*link != o) link = &(*link)->next;
        *link = o->next;
        status = emperor_close(o->db);
        sqlite3_free(o);
    }
    pthread_mutex_unlock(&engine_lock);
    return status;
}
#endif

typedef struct {
    sqlite3_file file;
    sqlite3_file *locks;
    int fd;
#ifdef EMPEROR_EMBEDDED
    Owner *owner;
#endif
    uint32_t seq, bucket;
#ifdef EMPEROR_BENCH
    uint32_t block_writes;
#endif
    int readonly;
} File;

static void put32(Byte *p, uint32_t x) {
    for (int i = 0; i < 4; i++) p[i] = (Byte)(x >> (8*i));
}
static uint32_t get32(const Byte *p) {
    return p[0] | p[1]<<8 | p[2]<<16 | (uint32_t)p[3]<<24;
}

// Do not retry a write on a new connection. Its outcome could be unknown.
static int transfer(File *f, Byte *p, int n, int sending) {
    while (n > 0) {
        ssize_t k = sending ? send(f->fd, p, n, MSG_NOSIGNAL) : recv(f->fd, p, n, 0);
        if (k < 0 && errno == EINTR) continue;
        if (k <= 0) return 0;
        p += k;
        n -= (int)k;
    }
    return 1;
}

// Request buffer has 9 bytes reserved for the header. Returns status or -1.
static int ask(File *f, Byte *req, int len, Byte op, Byte *out, int expected) {
    Byte h[9];
    if (f->fd < 0) return -1;
    put32(req, len - 4);
    put32(req + 4, ++f->seq);
    req[8] = op;
    if (transfer(f, req, len, 1) && transfer(f, h, 9, 0) && get32(h + 4) == f->seq) {
        if (h[8] == 1 && get32(h) == 5) return 1;
        if (h[8] == 0 && get32(h) == (uint32_t)expected + 5 && transfer(f, out, expected, 0)) return 0;
    }
    close(f->fd);
    f->fd = -1;
    return -1;
}

static int connect_db(File *f, const char *path) {
    struct sockaddr_un a = { .sun_family = AF_UNIX };
    size_t dir = strlen(path) - strlen(MAIN);
    if (dir + sizeof("/socket") > sizeof(a.sun_path)) return 0;
    memcpy(a.sun_path, path, dir);
    memcpy(a.sun_path + dir, "/socket", sizeof("/socket"));
    f->fd = socket(AF_UNIX, SOCK_STREAM, 0);
    if (f->fd < 0) return 0;
    struct timeval timeout = { .tv_sec = 10 };
    if (setsockopt(f->fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, sizeof(timeout)) ||
        setsockopt(f->fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, sizeof(timeout)) ||
        connect(f->fd, (struct sockaddr *)&a, sizeof(a))) return 0;
    Byte reply[8], req[32];
    if (!transfer(f, reply, 8, 0) || memcmp(reply, "EMPEROR\1", 8)) return 0;
    const char name[] = "sqlite_main_v1";
    req[9] = sizeof(name)-1;
    req[10] = 0;
    memcpy(req + 11, name, sizeof(name)-1);
    if (ask(f, req, 11 + sizeof(name)-1, 9, reply, 4)) return 0;
    f->bucket = get32(reply);
    return 1;
}

// Key 0 is the logical byte length. Blocks start at key 1.
static void key(File *f, Byte *p, uint32_t number) {
    put32(p, f->bucket);
    p[4] = 4;
    p[5] = 0;
    put32(p + 6, number);
}
#ifdef EMPEROR_EMBEDDED
// Keep the same key encoding, atomic block/length pair and durability as the
// server path. One process owns the embedded directory exclusively.
static int put_key(File *f, uint32_t number, const Byte *data, uint32_t n) {
    Byte k[4];
    put32(k, number);
    return emperor_put(f->owner->db, f->bucket, k, sizeof(k), data, n);
}
#endif
static int read_key(File *f, uint32_t number, Byte *out, int n) {
#ifdef EMPEROR_EMBEDDED
    if (f->owner) {
        Byte k[4];
        put32(k, number);
        pthread_mutex_lock(&engine_lock);
        int got = emperor_get(f->owner->db, f->bucket, k, sizeof(k), out, n);
        pthread_mutex_unlock(&engine_lock);
        return got == n ? 0 : got == -1 ? 1 : -1;
    }
#endif
    Byte req[19];
    key(f, req + 9, number);
    return ask(f, req, sizeof(req), 12, out, n);
}
static int size_of(sqlite3_file *file, sqlite3_int64 *size) {
    Byte data[4];
    if (read_key((File *)file, 0, data, 4) || get32(data) > MAX_SIZE) return SQLITE_IOERR_FSTAT;
    *size = get32(data);
    return SQLITE_OK;
}
static int set_size(File *f, uint32_t size) {
#ifdef EMPEROR_EMBEDDED
    if (f->owner) {
        Byte length[4];
        put32(length, size);
        pthread_mutex_lock(&engine_lock);
        int status = put_key(f, 0, length, 4) || emperor_commit(f->owner->db);
        pthread_mutex_unlock(&engine_lock);
        return status;
    }
#endif
    Byte req[27];
    key(f, req + 9, 0);
    put32(req + 19, 4);
    put32(req + 23, size);
    return ask(f, req, sizeof(req), 10, NULL, 0);
}

// A block and the new length become visible together in a server transaction.
static int write_block(File *f, uint32_t number, const Byte *block, uint32_t size) {
#ifdef EMPEROR_BENCH
    f->block_writes++;
#endif
#ifdef EMPEROR_EMBEDDED
    if (f->owner) {
        Byte length[4];
        put32(length, size);
        pthread_mutex_lock(&engine_lock);
        int status = emperor_begin(f->owner->db);
        if (!status) {
            status = put_key(f, number, block, BLOCK) || put_key(f, 0, length, 4);
            if (status) emperor_undo(f->owner->db);
            else status = emperor_end(f->owner->db) || emperor_commit(f->owner->db);
        }
        pthread_mutex_unlock(&engine_lock);
        return status;
    }
#endif
    Byte req[13 + 15 + BLOCK + 15 + 4];
    put32(req + 9, 2u << 16); // 0 conditions, 2 changes
    req[13] = 10;
    key(f, req + 14, number);
    put32(req + 24, BLOCK);
    memcpy(req + 28, block, BLOCK);
    Byte *p = req + 28 + BLOCK;
    p[0] = 10;
    key(f, p + 1, 0);
    put32(p + 11, 4);
    put32(p + 15, size);
    return ask(f, req, sizeof(req), 14, NULL, 0);
}

static int read_file(sqlite3_file *file, void *out, int n, sqlite3_int64 offset) {
    sqlite3_int64 size;
    Byte block[BLOCK], *dst = out;
    if (offset < 0 || size_of(file, &size)) return SQLITE_IOERR_READ;
    memset(out, 0, n);
    while (n && offset < size) {
        int start = offset % BLOCK, take = BLOCK - start;
        if (take > n) take = n;
        if (take > size - offset) take = (int)(size - offset);
        if (read_key((File *)file, 1 + offset / BLOCK, block, BLOCK)) return SQLITE_IOERR_READ;
        memcpy(dst, block + start, take);
        offset += take;
        dst += take;
        n -= take;
    }
    return n ? SQLITE_IOERR_SHORT_READ : SQLITE_OK;
}

static int write_file(sqlite3_file *file, const void *data, int n, sqlite3_int64 offset) {
    File *f = (File *)file;
    const Byte *src = data;
    sqlite3_int64 size;
    if (f->readonly) return SQLITE_READONLY;
    if (offset < 0 || n < 0 || offset > (sqlite3_int64)MAX_SIZE - n) return SQLITE_FULL;
    if (size_of(file, &size)) return SQLITE_IOERR_WRITE;
    // Fill any hole, including bytes left behind by a previous truncation.
    sqlite3_int64 at = offset < size ? offset : size;
    while (at < offset + n) {
        Byte block[BLOCK] = {0};
        sqlite3_int64 base = at - at % BLOCK, end = base + BLOCK;
        if (end > offset + n) end = offset + n;
        if (base < size && (at > base || end < base + BLOCK)) {
            if (read_key(f, 1 + base / BLOCK, block, BLOCK)) return SQLITE_IOERR_WRITE;
            if (size < base + BLOCK) memset(block + (size - base), 0, base + BLOCK - size);
        }
        sqlite3_int64 from = at > offset ? at : offset;
        if (from < end) memcpy(block + (from - base), src + (from - offset), end - from);
        if (size < end) size = end;
        if (write_block(f, 1 + base / BLOCK, block, (uint32_t)size)) return SQLITE_IOERR_WRITE;
        at = end;
    }
    return SQLITE_OK;
}
static int truncate_file(sqlite3_file *file, sqlite3_int64 n) {
    File *f = (File *)file;
    sqlite3_int64 size;
    if (f->readonly) return SQLITE_READONLY;
    if (n < 0 || n > MAX_SIZE || size_of(file, &size)) return SQLITE_IOERR_TRUNCATE;
    if (n > size) return write_file(file, "\0", 1, n - 1);
    return set_size(f, (uint32_t)n) ? SQLITE_IOERR_TRUNCATE : SQLITE_OK;
}
static int sync_file(sqlite3_file *file, int flags) {
    (void)flags;
    // EmperorDB acknowledges each write only after its durable commit.
#ifdef EMPEROR_EMBEDDED
    if (((File *)file)->owner) {
        pthread_mutex_lock(&engine_lock);
        int status = emperor_status(((File *)file)->owner->db);
        pthread_mutex_unlock(&engine_lock);
        return status ? SQLITE_IOERR_FSYNC : SQLITE_OK;
    }
#endif
    return ((File *)file)->fd < 0 ? SQLITE_IOERR_FSYNC : SQLITE_OK;
}
static int close_file(sqlite3_file *file) {
    File *f = (File *)file;
    if (f->fd >= 0) close(f->fd);
    int status = f->locks->pMethods->xClose(f->locks);
#ifdef EMPEROR_EMBEDDED
    if (f->owner && release_owner(f->owner)) return SQLITE_IOERR_CLOSE;
#endif
    return status;
}
static int lock(sqlite3_file *file, int level) {
    sqlite3_file *os = ((File *)file)->locks;
    return os->pMethods->xLock(os, level);
}
static int unlock(sqlite3_file *file, int level) {
    sqlite3_file *os = ((File *)file)->locks;
    return os->pMethods->xUnlock(os, level);
}
static int reserved(sqlite3_file *file, int *out) {
    sqlite3_file *os = ((File *)file)->locks;
    return os->pMethods->xCheckReservedLock(os, out);
}
static int control(sqlite3_file *file, int op, void *arg) {
    sqlite3_file *os = ((File *)file)->locks;
    if (op == SQLITE_FCNTL_PRAGMA) {
        char **args = arg;
#ifdef EMPEROR_BENCH
        if (!sqlite3_stricmp(args[1], "emperor_counts")) {
            File *f = (File *)file;
            args[0] = sqlite3_mprintf("%u,%u", f->seq, f->block_writes);
            return SQLITE_OK;
        }
#endif
        if (!sqlite3_stricmp(args[1], "emperor_storage")) {
            args[0] = sqlite3_mprintf("sqlite_main_v1");
            return SQLITE_OK;
        }
        if (!sqlite3_stricmp(args[1], "journal_mode") && args[2] && sqlite3_stricmp(args[2], "delete")) {
            args[0] = sqlite3_mprintf("EmperorDB requires DELETE journaling");
            return SQLITE_ERROR;
        }
    }
    if (op == SQLITE_FCNTL_LOCKSTATE || op == SQLITE_FCNTL_HAS_MOVED)
        return os->pMethods->xFileControl(os, op, arg);
    return SQLITE_NOTFOUND;
}
static int sector(sqlite3_file *file) { (void)file; return BLOCK; }
static int features(sqlite3_file *file) { (void)file; return 0; }
static const sqlite3_io_methods methods = {
    .iVersion = 1, .xClose = close_file, .xRead = read_file, .xWrite = write_file,
    .xTruncate = truncate_file, .xSync = sync_file, .xFileSize = size_of,
    .xLock = lock, .xUnlock = unlock, .xCheckReservedLock = reserved,
    .xFileControl = control, .xSectorSize = sector, .xDeviceCharacteristics = features
};

static sqlite3_vfs *parent_vfs;

static int open_file(sqlite3_vfs *vfs, const char *path, sqlite3_file *file, int flags, int *out) {
    (void)vfs;
    sqlite3_vfs *base = parent_vfs;
    int embedded = path && strlen(path) > strlen(LOCAL) && !strcmp(path + strlen(path) - strlen(LOCAL), LOCAL);
    if (!(flags & SQLITE_OPEN_MAIN_DB) || !path || (!embedded &&
        (strlen(path) < strlen(MAIN) || strcmp(path + strlen(path) - strlen(MAIN), MAIN))))
        return base->xOpen(base, path, file, flags, out);

    File *f = (File *)file;
    memset(f, 0, sizeof(*f));
    f->fd = -1;
    f->locks = (sqlite3_file *)(f + 1);
    int actual = 0;
    int rc = base->xOpen(base, path, f->locks, flags, &actual);
    if (rc != SQLITE_OK) return rc;
    if (out) *out = actual;
    f->readonly = (actual & SQLITE_OPEN_READONLY) != 0;
    const sqlite3_io_methods *os = f->locks->pMethods;
    sqlite3_int64 n;
    Byte marker[sizeof(MARKER)-1], length[4];
    if (embedded) {
#ifdef EMPEROR_EMBEDDED
        if (f->readonly) goto fail;
        f->owner = acquire(path);
        if (!f->owner) goto fail;
        f->bucket = f->owner->bucket;
#else
        goto fail;
#endif
    } else if (!connect_db(f, path)) goto fail;
    if (os->xFileSize(f->locks, &n)) goto fail;
    if (!n && !f->readonly && (flags & SQLITE_OPEN_CREATE)) {
        if (lock(file, SQLITE_LOCK_SHARED) || lock(file, SQLITE_LOCK_EXCLUSIVE)) goto fail;
        if (os->xFileSize(f->locks, &n)) goto fail;
        if (!n) {
            int status = read_key(f, 0, length, 4);
            if (status < 0 || (status == 1 && set_size(f, 0))) goto fail;
            if (os->xWrite(f->locks, MARKER, sizeof(marker), 0) ||
                os->xSync(f->locks, SQLITE_SYNC_FULL)) goto fail;
        }
        if (unlock(file, SQLITE_LOCK_NONE)) goto fail;
    }
    if (os->xFileSize(f->locks, &n) || n != sizeof(marker) ||
        os->xRead(f->locks, marker, sizeof(marker), 0) || memcmp(marker, MARKER, sizeof(marker)) ||
        size_of(file, &n)) goto fail;
    file->pMethods = &methods;
    return SQLITE_OK;
fail:
    close_file(file);
    return SQLITE_CANTOPEN;
}

int sqlite3_extension_init(sqlite3 *db, char **error, const sqlite3_api_routines *api) {
    (void)db;
    (void)error;
    SQLITE_EXTENSION_INIT2(api);
    static sqlite3_vfs vfs;
    sqlite3_mutex *mutex = sqlite3_mutex_alloc(SQLITE_MUTEX_STATIC_APP1);
    sqlite3_mutex_enter(mutex);
    if (!sqlite3_vfs_find("emperor")) {
        sqlite3_vfs *base = sqlite3_vfs_find(NULL);
        vfs = *base;
        vfs.zName = "emperor";
        vfs.pNext = NULL;
        parent_vfs = base;
        vfs.szOsFile += sizeof(File);
        vfs.xOpen = open_file;
        sqlite3_vfs_register(&vfs, 1);
    }
    sqlite3_mutex_leave(mutex);
    return SQLITE_OK_LOAD_PERMANENTLY;
}
