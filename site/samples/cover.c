#include <emperordb.h>
#define TEXT(s) (s), (sizeof(s) - 1)

int main(void) {
    emperor_db *db = emperor_open(TEXT("data"), 0, EMPEROR_CREATE);
    int status = emperor_status(db);
    if (!status) {
        uint32_t settings = emperor_bucket(db, TEXT("settings"));
        status = emperor_put(db, settings,
            TEXT("cover"), TEXT("Night skies"));
    }
    if (!status) status = emperor_commit(db);
    int closed = emperor_close(db);
    return status ? status : closed;
}
