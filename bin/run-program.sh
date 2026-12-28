#!/usr/bin/env bash

# Synopsis:
# Run the program in a folder once, after bin/build-program.sh has built it.

# Arguments:
# $1: path to the folder that holds the program

# Environment:
# INTEROP_CALLS and INTEROP_REPLIES are the paths of two named pipes, set by the caller.
# The program inherits them, and its library uses them to talk to the caller.

# Output:
# The program's output, error output and exit code.

# Example:
# INTEROP_CALLS=/tmp/calls INTEROP_REPLIES=/tmp/replies ./bin/run-program.sh path/to/program/folder/

if [ $# != 1 ]; then
    echo "usage: ./bin/run-program.sh path/to/program/folder/" >&2
    exit 1
fi

# The build leaves the prints' library in the folder if the changed copy compiled.
features='programs.stdout'
if [ -f "$1/build/WorldsStdout.js" ]; then
    features+=$'\tprograms.stdout_per_line'
fi

# The program inherits this open end of the calls pipe, so a caller that reads
# the pipe until it closes also reads the program's calls.
if [ -n "${INTEROP_CALLS:-}" ]; then
    exec 9> "${INTEROP_CALLS}"
    printf '@launched\t%s\n' "${features}" >&9
fi

root_dir=$(realpath "$(dirname "$0")/..")

cd "$1" || exit 1

if [ ! -f build/Main.bs.js ]; then
    echo "$1 has no built program. Run bin/build-program.sh first." >&2
    exit 1
fi

# The compiled JavaScript loads the compiler's run-time library from the test runner's node_modules.
# WorldsStdout.js is loaded first, so it sends every print, including those the build didn't wrap.
if [ -f build/WorldsStdout.js ]; then
    NODE_PATH="${root_dir}/node_modules" exec node --require ./build/WorldsStdout.js build/Main.bs.js
fi
NODE_PATH="${root_dir}/node_modules" exec node build/Main.bs.js
