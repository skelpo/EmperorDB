// macOS: fsync does not make the disk write its own cache, and MySQL has no setting for F_FULLFSYNC. Loaded into mysqld with
// DYLD_INSERT_LIBRARIES, this gives its fsync the meaning that a commit has in the other databases of the comparison.
#include <fcntl.h>
#include <unistd.h>
static int full(int fd) { return fcntl(fd, F_FULLFSYNC) == 0 ? 0 : fsync(fd); }
__attribute__((used, section("__DATA,__interpose"))) static const struct { const void *to, *from; } swap[] = { { (const void *)full, (const void *)fsync } };
