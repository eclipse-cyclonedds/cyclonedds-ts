#!/bin/sh
set -eu
# Keep V8's JIT out of Memcheck. Track lost native allocations independently
# of the JavaScript heap and fail the job on invalid memory access as well.
exec valgrind --tool=memcheck --leak-check=full --suppressions=test/qa/v8.supp --show-leak-kinds=definite,indirect,possible \
  --errors-for-leak-kinds=definite,indirect --error-exitcode=42 --num-callers=28 \
  node --disable-sigusr1 --jitless --expose-gc test/qa/stress.mjs --cycles 5 --bursts 2 --batch 8 "$@"
