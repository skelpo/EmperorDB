#include <emperordb.h>
#include <memory>

int main() {
    auto close = &emperor_close;
    std::unique_ptr<emperor_db, decltype(close)> db(
        emperor_open("data", 4, 0, EMPEROR_CREATE), close);
    if (auto error = emperor_status(db.get())) return error;

    auto settings = emperor_bucket(db.get(), "settings", 8);
    auto error = emperor_put(db.get(), settings,
        "cover", 5, "Night skies", 11);
    return error ? error : emperor_commit(db.get());
}
