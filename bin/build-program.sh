#!/usr/bin/env bash

# Synopsis:
# Build the program in a folder once, so bin/run-program.sh can run it any number of times.

# Arguments:
# $1: path to the folder that holds the program: a bsconfig.json and its ReasonML files, with Main.re as the entry module

# Output:
# Nothing if the program compiles.
# Otherwise the compiler's output on the error output, and the compiler's exit code.
# The built program is left in the folder, as build/Main.bs.js.

# Example:
# ./bin/build-program.sh path/to/program/folder/

if [ $# != 1 ]; then
    echo "usage: ./bin/build-program.sh path/to/program/folder/" >&2
    exit 1
fi

if [ -n "${INTEROP_CALLS:-}" ]; then
    printf '@launched\tprograms.stdout\tprograms.executed_lines\n' > "${INTEROP_CALLS}"
fi

root_dir=$(realpath "$(dirname "$0")/..")
program_dir=$(realpath "${1%/}") || exit 1
build_dir="${program_dir}/build"
platform_dir="${root_dir}/node_modules/bs-platform/linux"

# The build works on a copy of the code, and leaves the compiled JavaScript next to the copy.
rm -rf "${build_dir}"
mkdir -p "${build_dir}" || exit 1
find "${program_dir}" -maxdepth 1 -type f -exec cp {} "${build_dir}/" \; || exit 1
cd "${build_dir}" || exit 1

build() {
    build_output=$("${platform_dir}/bsb.exe" -make-world 2>&1)
    exit_code=$?
}

# The lines that report the build's progress are left out.
print_errors() {
    printf '%s\n' "${build_output}" | grep -v -e '^bsb: \[' -e '^Dependency Finished$' >&2
}

build
if [ ${exit_code} -ne 0 ]; then
    print_errors
    exit ${exit_code}
fi

# The program reports each line as it runs, and each variable as it gets its value.
# bin/trace-lines.js adds tracer calls to the copy of Main.re, and copies the tracer,
# bin/worlds-trace/, into the folder. It reads the types of the variables from the
# first build. The calls go on the lines they report, so every line of the code keeps
# its number. If the traced copy doesn't compile, the code is built again without the
# tracer, and bin/run-program.sh leaves programs.executed_lines out of the features it sends.
trace() {
    node "${root_dir}/bin/trace-lines.js" "${build_dir}" "${platform_dir}/refmt.exe" \
        "${root_dir}/analysis/rescript-editor-analysis.exe" > /dev/null 2>&1
}

# ReasonML gives a function no way to learn the line it was called from.
# A library that needs the line can put preprocess.js in the folder.
# It gets the path of the copy of the code and the path of Main.re's syntax
# tree, as `refmt --print ast` prints it, and changes the copy. The first build
# was of the code as it was written, so its errors are the ones that were printed.
preprocess() {
    [ -f "${program_dir}/preprocess.js" ] || return 0
    "${platform_dir}/refmt.exe" --print ast Main.re > Main.re.ast 2> /dev/null \
        && node "${program_dir}/preprocess.js" "${build_dir}" "${build_dir}/Main.re.ast" >&2
}

restore() {
    cp "${program_dir}/Main.re" Main.re
    find "${build_dir}" -maxdepth 1 -name 'WorldsTrace*' -delete
}

# The changed copy is built again. If it doesn't compile, the build tries the copy
# without the tracer, and then the code as it was written.
if trace && preprocess && build && [ ${exit_code} -eq 0 ]; then
    exit 0
fi
restore
if preprocess && build && [ ${exit_code} -eq 0 ]; then
    exit 0
fi
restore
build
[ ${exit_code} -ne 0 ] && print_errors
exit ${exit_code}
