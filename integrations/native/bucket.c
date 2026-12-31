// One database owner per embedded HTTP app. Its caller serializes access.
// The size_t slice ABI is also usable by Blood's extern services.
#include "emperordb.h"
#include <stddef.h>
#include <stdlib.h>

typedef struct { emperor_db *db; uint32_t bucket; } Store;

void edb_close(Store *s) {
    if (s) {
        emperor_close(s->db);
        free(s);
    }
}

Store *edb_open(const uint8_t *dir, size_t dn, const uint8_t *name, size_t nn) {
    if (!dn || dn > UINT32_MAX || !nn || nn > 65535) return NULL;
    Store *s = calloc(1, sizeof(*s));
    if (!s) return NULL;
    s->db = emperor_open(dir, dn, 64, 1);
    if (emperor_status(s->db) || !(s->bucket = emperor_bucket(s->db, name, nn)) || emperor_commit(s->db)) {
        edb_close(s);
        return NULL;
    }
    return s;
}

// GET returns required length, -1 missing, -2 error. Retry with a larger
// output under the same lock. Mutations never return success before commit.
int32_t edb_call(Store *s, uint8_t op, const uint8_t *k, size_t kn,
                 const uint8_t *v, size_t vn, uint8_t *out, size_t n) {
    if (!s || !kn || kn > 1024 || vn > (1u << 24) || n > UINT32_MAX) return -2;
    if (op == 12) return emperor_get(s->db, s->bucket, k, kn, out, n);
    if (op != 10 && op != 11) return -2;
    int status = op == 10 ? emperor_put(s->db, s->bucket, k, kn, v ? v : k, vn)
                          : emperor_delete(s->db, s->bucket, k, kn);
    if (status == EMPEROR_NOT_FOUND) return -1;
    return status || emperor_commit(s->db) ? -2 : 0;
}
