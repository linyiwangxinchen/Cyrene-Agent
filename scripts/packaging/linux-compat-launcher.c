// A static bootstrap is needed before the private ELF interpreter is prepared.
#define main cyrene_portable_main
#include "linux-web-launcher.c"
#undef main
#include <sys/wait.h>

int main(int argc, char **argv) {
  if (argc == 2 && (strcmp(argv[1], "--version") == 0 || strcmp(argv[1], "--help") == 0)) {
    return cyrene_portable_main(argc, argv);
  }
  char executable[PATH_MAX], prepare[PATH_MAX];
  const ssize_t length = readlink("/proc/self/exe", executable, sizeof(executable) - 1);
  if (length < 0) fail("cannot locate compatibility launcher");
  if ((size_t)length >= sizeof(executable) - 1) { errno = ENAMETOOLONG; fail("installation path is too long"); }
  executable[length] = '\0';
  char *slash = strrchr(executable, '/');
  if (!slash) { errno = EINVAL; fail("invalid executable path"); }
  *slash = '\0';
  join(prepare, sizeof(prepare), executable, "runtime/prepare.sh");
  const pid_t child = fork();
  if (child < 0) fail("cannot start runtime preparation");
  if (child == 0) {
    execl("/bin/sh", "sh", prepare, executable, (char *)NULL);
    fail("cannot run runtime preparation");
  }
  int status;
  while (waitpid(child, &status, 0) < 0) { if (errno != EINTR) fail("cannot wait for runtime preparation"); }
  if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    fputs("cyrene-web: runtime preparation failed; the extracted directory must be writable on first start.\n", stderr);
    return 127;
  }
  return cyrene_portable_main(argc, argv);
}
