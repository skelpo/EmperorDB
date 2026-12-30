// load <file of requests.ts> <connections> <seconds> <port>: sends the requests to a server, from three threads. Each connection
// sends its next request when the last is answered. The first two seconds are not counted. Prints requests/s, what failed (any
// status but 200, or 409 for a save), and how long half and 99 % of them took at most.
#include <arpa/inet.h>
#include <errno.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <stdatomic.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>
enum { THREADS = 3, HEAD = 8192 };
typedef struct { const char *text; uint32_t length, save; } request;
typedef struct { int fd; const request *q; size_t sent, have; long left; double start; char head[HEAD + 1]; } conn;
static request *requests; static uint32_t count; static atomic_uint next_one;
static int connections, port; static double from, to;
static double *times[THREADS]; static size_t taken[THREADS], failed[THREADS];
static double now(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return t.tv_sec * 1e3 + t.tv_nsec / 1e6; }
static void end(const char *why) { perror(why); exit(1); }
static void push(conn *c) {
  while (c->sent < c->q->length) {
    ssize_t k = send(c->fd, c->q->text + c->sent, c->q->length - c->sent, MSG_DONTWAIT);
    if (k < 0) { if (errno == EAGAIN || errno == EINTR) return; end("send"); }
    c->sent += k;
  }
}
static void ask(conn *c) { c->q = &requests[atomic_fetch_add(&next_one, 1) % count]; c->sent = c->have = 0; c->left = -1; c->start = now(); push(c); }
static void *work(void *arg) {
  int t = (int)(intptr_t)arg, n = 0;
  conn *cs = calloc(connections, sizeof *cs); struct pollfd *ps = calloc(connections, sizeof *ps); static _Thread_local char buf[1 << 18];
  size_t room = 1 << 22; times[t] = malloc(room * sizeof(double));
  for (int i = t; i < connections; i += THREADS, n++) {
    int fd = socket(AF_INET, SOCK_STREAM, 0), on = 1; struct sockaddr_in a = {0};
    a.sin_family = AF_INET; a.sin_port = htons(port); a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (connect(fd, (struct sockaddr *)&a, sizeof a)) end("connect");
    setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
    cs[n].fd = ps[n].fd = fd; ask(&cs[n]);
  }
  for (int open = n; open > 0;) {
    for (int i = 0; i < n; i++) if (ps[i].fd >= 0) ps[i].events = POLLIN | (cs[i].sent < cs[i].q->length ? POLLOUT : 0);
    if (poll(ps, n, -1) < 0 && errno != EINTR) end("poll");
    for (int i = 0; i < n; i++) {
      conn *c = &cs[i];
      if (ps[i].fd < 0 || !ps[i].revents) continue;
      if (ps[i].revents & POLLOUT) push(c);
      if (!(ps[i].revents & (POLLIN | POLLHUP | POLLERR))) continue;
      ssize_t k = read(c->fd, buf, sizeof buf);
      if (k <= 0) { fprintf(stderr, "a connection ended\n"); exit(1); }
      if (c->left < 0) { // the head of the answer
        size_t old = c->have, some = (size_t)k < HEAD - old ? (size_t)k : HEAD - old;
        memcpy(c->head + old, buf, some); c->have += some; c->head[c->have] = 0;
        char *e = strstr(c->head, "\r\n\r\n"), *l = strcasestr(c->head, "content-length:");
        if (!e) { if (c->have == HEAD) { fprintf(stderr, "a head too long\n"); exit(1); } continue; }
        if (!l || l > e) { fprintf(stderr, "no length\n"); exit(1); }
        int status = atoi(c->head + 9);
        if (status != 200 && !(status == 409 && c->q->save)) failed[t]++;
        c->left = atol(l + 15) - ((long)(old + k) - (e + 4 - c->head));
      } else c->left -= k;
      if (c->left > 0) continue;
      double x = now();
      if (c->start >= from && x <= to && taken[t] < room) times[t][taken[t]++] = x - c->start;
      if (x < to) ask(c); else { close(c->fd); ps[i].fd = -1; ps[i].revents = 0; open--; }
    }
  }
  return 0;
}
static int order(const void *a, const void *b) { double x = *(const double *)a, y = *(const double *)b; return (x > y) - (x < y); }
int main(int argc, char **v) {
  if (argc < 5) return 2;
  FILE *f = fopen(v[1], "rb"); if (!f) end(v[1]);
  fseek(f, 0, SEEK_END); long size = ftell(f); rewind(f);
  char *all = malloc(size); if (fread(all, 1, size, f) != (size_t)size) end(v[1]);
  fclose(f);
  for (int pass = 0; pass < 2; pass++) {
    count = 0;
    for (long p = 0; p < size;) { uint32_t h[2]; memcpy(h, all + p, 8); if (pass) requests[count] = (request){all + p + 8, h[0], h[1]}; count++; p += 8 + (long)h[0]; }
    if (!pass) requests = malloc(count * sizeof *requests);
  }
  double seconds = atof(v[3]); connections = atoi(v[2]); port = atoi(v[4]); from = now() + 2000; to = from + seconds * 1000;
  pthread_t threads[THREADS];
  for (intptr_t t = 0; t < THREADS; t++) pthread_create(&threads[t], 0, work, (void *)t);
  size_t n = 0, bad = 0;
  for (int t = 0; t < THREADS; t++) { pthread_join(threads[t], 0); n += taken[t]; bad += failed[t]; }
  double *a = malloc((n + 1) * sizeof(double)); size_t k = 0;
  for (int t = 0; t < THREADS; t++) { memcpy(a + k, times[t], taken[t] * sizeof(double)); k += taken[t]; }
  if (n == 0) { printf("nothing was answered\n"); return 1; }
  qsort(a, n, sizeof(double), order);
  printf("requests/s %.0f failed %zu p50 %.2f p99 %.2f\n", n / seconds, bad, a[n / 2], a[n * 99 / 100]);
  return bad != 0;
}
