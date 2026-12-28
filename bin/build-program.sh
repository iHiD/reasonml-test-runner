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
    printf '@launched\tprograms.stdout\tprograms.structured_errors\n' > "${INTEROP_CALLS}"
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

# bin/compile-errors.js sends the errors in Main.re as @error_raised events,
# from the log that bsb writes.
send_errors() {
    if [ -n "${INTEROP_CALLS:-}" ]; then
        node "${root_dir}/bin/compile-errors.js" "${build_dir}" 2> /dev/null
    fi
}

build
if [ ${exit_code} -ne 0 ]; then
    print_errors
    send_errors
    exit ${exit_code}
fi

# ReasonML gives a function no way to learn the line it was called from.
# A library that needs the line can put preprocess.js in the folder.
# It gets the path of the copy of the code and the path of Main.re's syntax
# tree, as `refmt --print ast` prints it, and changes the copy, and the program
# is built again. The first build was of the code as it was written, so its
# errors are the ones that were printed. If the changed copy doesn't compile,
# the code as it was written is built again.
if [ -f "${program_dir}/preprocess.js" ]; then
    "${platform_dir}/refmt.exe" --print ast Main.re > Main.re.ast 2> /dev/null \
        && node "${program_dir}/preprocess.js" "${build_dir}" "${build_dir}/Main.re.ast" >&2 \
        && build
    if [ ${exit_code} -ne 0 ]; then
        cp "${program_dir}/Main.re" Main.re
        build
        if [ ${exit_code} -ne 0 ]; then print_errors; send_errors; fi
    fi
fi

exit ${exit_code}
