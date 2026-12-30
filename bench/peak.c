// peak <file> <program> <arguments>...: runs the program and adds a line to the file with the most memory it had at once, in MB.
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>
int main(int c, char **v) {
  if (c < 3) return 2;
  pid_t p = fork(); int status; struct rusage u;
  if (p == 0) { execvp(v[2], v + 2); perror(v[2]); _exit(127); }
  if (p < 0 || wait4(p, &status, 0, &u) != p) return 1;
  FILE *f = fopen(v[1], "a"); if (!f) return 1;
#ifdef __APPLE__
  fprintf(f, "%.1f\n", u.ru_maxrss / 1e6);
#else
  fprintf(f, "%.1f\n", u.ru_maxrss * 1024 / 1e6);
#endif
  fclose(f);
  return WIFEXITED(status) ? WEXITSTATUS(status) : 1;
}
