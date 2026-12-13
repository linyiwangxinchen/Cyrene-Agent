#!/bin/sh
set -eu
root=$1
runtime=$root/runtime
stamp=$runtime/.prepared-root
# No environment-wide LD_LIBRARY_PATH: work tools must keep using system libc.
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$root" ]; then exit 0; fi
exec 9>"$runtime/.prepare.lock"
flock -x 9
if [ -f "$stamp" ] && [ "$(cat "$stamp")" = "$root" ]; then exit 0; fi
loader=$runtime/lib/ld-linux-x86-64.so.2
patch() { "$loader" --library-path "$runtime/lib" "$runtime/patchelf" "$@"; }
tab=$(printf '\t')
temporary=
trap 'if [ -n "$temporary" ]; then rm -f -- "$temporary"; fi' EXIT HUP INT TERM
while IFS="$tab" read -r kind relative original_rpath; do
  file=$root/$relative
  temporary=$file.cyrene-prepare.$$
  cp -p -- "$file" "$temporary"
  rpath=$runtime/lib
  if [ "$original_rpath" != '-' ]; then rpath=$rpath:$original_rpath; fi
  # patchelf 0.18 can corrupt these binaries when both changes are combined.
  patch --set-rpath "$rpath" "$temporary"
  if [ "$kind" = executable ]; then patch --set-interpreter "$loader" "$temporary"; fi
  mv -f -- "$temporary" "$file"
  temporary=
done < "$runtime/elf-manifest.tsv"
printf '%s\n' "$root" > "$stamp.tmp"
mv -f -- "$stamp.tmp" "$stamp"
