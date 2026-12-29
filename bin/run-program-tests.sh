#!/usr/bin/env bash

# Synopsis:
# Test bin/build-program.sh and bin/run-program.sh with the programs in
# program-tests, and a stand-in for the caller on the other end of the two
# named pipes.

# Output:
# One line per test, and the differences for each test that fails.

# Example:
# ./bin/run-program-tests.sh

set -uo pipefail

# bin/run-program.sh sends this line before the program starts.
launched=$'@launched\tprograms.stdout\tprograms.executed_lines\tprograms.structured_errors\tprograms.stdout_per_line\n'
exit_code=0

function fail {
  echo "${1}: failed"
  shift
  printf '%s\n' "$@"
  exit_code=1
}

# Each program is built in a copy of its folder, so the tests write nothing
# outside the temporary directory.
maze_dir="$(mktemp -d)"
cp program-tests/maze/* "${maze_dir}"
broken_dir="$(mktemp -d)"
cp program-tests/does-not-compile/* "${broken_dir}"
lines_dir="$(mktemp -d)"
cp program-tests/lines/* "${lines_dir}"
loop_dir="$(mktemp -d)"
cp program-tests/long-loop/* "${loop_dir}"
syntax_dir="$(mktemp -d)"
cp program-tests/syntax-error/* "${syntax_dir}"
crash_dir="$(mktemp -d)"
cp program-tests/crashes/* "${crash_dir}"
prints_dir="$(mktemp -d)"
cp program-tests/prints/* "${prints_dir}"

# Runs the built program in program_dir, answers each call with the next argument (or "ok"
# once they run out), and compares the calls, the output and the exit code.
function check {
  local name="${1}" expected_calls="${2}" expected_output="${3}" expected_exit_code="${4}"
  shift 4
  local work_dir line calls="" output actual_exit_code
  work_dir="$(mktemp -d)"
  mkfifo "${work_dir}/calls" "${work_dir}/replies"

  INTEROP_CALLS="${work_dir}/calls" INTEROP_REPLIES="${work_dir}/replies" \
    bin/run-program.sh "${program_dir}" > "${work_dir}/output" 2>&1 &
  local pid=$!

  # The replies pipe is opened for reading and writing, so the test doesn't wait
  # for a program that never opens it.
  exec 3< "${work_dir}/calls" 4<> "${work_dir}/replies"
  while IFS= read -r line <&3; do
    calls+="${line}"$'\n'
    [[ "${line}" == @* ]] && continue
    printf '%b\n' "${1:-ok}" >&4
    shift || true
  done
  exec 3<&- 4>&-

  wait "${pid}"
  actual_exit_code=$?
  output="$(cat "${work_dir}/output")"

  # The expected output is a pattern, so a test can match the start of an error.
  # shellcheck disable=SC2053
  if [[ "${calls}" == "${expected_calls}" && "${output}" == ${expected_output} && "${actual_exit_code}" == "${expected_exit_code}" ]]; then
    echo "${name}: passed"
  else
    fail "${name}" \
      "calls: expected $(printf '%q' "${expected_calls}"), got $(printf '%q' "${calls}")" \
      "output: expected $(printf '%q' "${expected_output}"), got $(printf '%q' "${output}")" \
      "exit code: expected ${expected_exit_code}, got ${actual_exit_code}"
  fi
}

name="a program builds with no output"
build_output="$(bin/build-program.sh "${maze_dir}" 2>&1)"
build_exit_code=$?
if [[ "${build_exit_code}" == 0 && -z "${build_output}" && -f "${maze_dir}/build/Main.bs.js" ]]; then
  echo "${name}: passed"
else
  fail "${name}" "exit code: ${build_exit_code}" "output: ${build_output}"
fi

# The runs below would fail if they built the program again.
rm "${maze_dir}/Main.re"
program_dir="${maze_dir}"

check "calls carry their lines and replies reach the program" \
  "${launched}"$'program_started\t0\n@line_started\t3\nmove\t3\n@line_started\t4\ncan_move\t4\n@line_started\t5\nturn_left\t5\n@line_started\t10\n@stdout_written\t10\tfinished\\n\n@line_started\t11\n' "" 3 \
  'ok' 'ok' 'ok\ttrue' 'ok'

check "a false reply takes the other branch" \
  "${launched}"$'program_started\t0\n@line_started\t3\nmove\t3\n@line_started\t4\ncan_move\t4\n@line_started\t7\nturn_right\t7\n@line_started\t10\n@stdout_written\t10\tfinished\\n\n@line_started\t11\n' "" 3 \
  'ok' 'ok' 'ok\tfalse' 'ok'

check "an error reply stops the program with exit code 1" \
  "${launched}"$'program_started\t0\n@line_started\t3\nmove\t3\n' "" 1 \
  'ok' 'error\tYou walked into a wall'

check "a done reply stops the program with exit code 0" \
  "${launched}"$'program_started\t0\n@line_started\t3\nmove\t3\n' "" 0 \
  'ok' 'done'

# Each line is sent as it starts, and each variable once it has its value.
# A variable set from a call is sent after the called function's lines, and
# two calls on one line send the line once.
if bin/build-program.sh "${lines_dir}" > /dev/null 2>&1; then
  program_dir="${lines_dir}"
  check "lines and variables are sent as the program runs" \
    "${launched}"$'program_started\t0\n@line_started\t12\n@variable_changed\t3\tsteps\t2\n@line_started\t4\n@variable_changed\t4\tcount\tref(0)\n@line_started\t5\n@line_started\t6\nmove\t6\n@line_started\t7\n@variable_changed\t7\tcount\tref(1)\n@line_started\t5\n@line_started\t6\nmove\t6\n@line_started\t7\n@variable_changed\t7\tcount\tref(2)\n@line_started\t5\n@line_started\t9\n@variable_changed\t12\ttotal\t2\n@line_started\t13\ncan_move\t13\n@variable_changed\t13\tfree\tref(true)\n@line_started\t14\n@variable_changed\t14\tfree\tref(false)\n@line_started\t15\nturn_left\t15\nturn_right\t15\n@line_started\t16\n@stdout_written\t16\t2\\n\n' "" 0 \
    'ok' 'ok' 'ok' 'ok\ttrue' 'ok' 'ok'
else
  fail "lines and variables are sent as the program runs" "the program didn't build"
fi

# After 10,000 lines the program sends @lines_stopped, sends no more lines, and runs to the end.
name="the program stops sending lines after 10,000"
if bin/build-program.sh "${loop_dir}" > /dev/null 2>&1; then
  work_dir="$(mktemp -d)"
  mkfifo "${work_dir}/calls" "${work_dir}/replies"
  INTEROP_CALLS="${work_dir}/calls" INTEROP_REPLIES="${work_dir}/replies" \
    bin/run-program.sh "${loop_dir}" > "${work_dir}/output" 2>&1 &
  calls="$(cat "${work_dir}/calls")"
  wait $!
  started="$(grep -c $'^@line_started\t' <<< "${calls}")"
  stopped="$(grep -c $'^@lines_stopped\t3$' <<< "${calls}")"
  if [[ "${started}" == 10000 && "${stopped}" == 1 && "${calls}" == *$'\n@stdout_written\t5\t200010000\\n' ]]; then
    echo "${name}: passed"
  else
    fail "${name}" "lines: ${started}, stopped: ${stopped}" "output: $(cat "${work_dir}/output")"
  fi
else
  fail "${name}" "the program didn't build"
fi

# Builds a program that doesn't compile, and compares the events it sends.
function check_build_errors {
  local name="${1}" dir="${2}" expected="${3}" work_dir build_output build_exit_code events
  work_dir="$(mktemp -d)"
  mkfifo "${work_dir}/calls"
  cat "${work_dir}/calls" > "${work_dir}/events" &
  local reader=$!
  # The test keeps the pipe open while the build runs, as the caller does, so the
  # reader stops once the test closes it.
  exec 5<> "${work_dir}/calls"
  build_output="$(INTEROP_CALLS="${work_dir}/calls" bin/build-program.sh "${dir}" 2>&1)"
  build_exit_code=$?
  exec 5>&-
  wait "${reader}"
  events="$(cat "${work_dir}/events")"
  if [[ "${build_exit_code}" != 0 && "${build_output}" == *"Main.re"* && "${events}" == "${expected}" ]]; then
    echo "${name}: passed"
  else
    fail "${name}" "exit code: ${build_exit_code}" "output: ${build_output}" \
      "events: expected $(printf '%q' "${expected}"), got $(printf '%q' "${events}")"
  fi
}

check_build_errors "a compile error is sent with its line and columns" "${broken_dir}" \
  "${launched%$'\n'}"$'\n@error_raised\tcompile\t3\t\tThis has type: string\\nSomewhere wanted: int\\n\\nYou can convert string to int with Belt.Int.fromString.\tfile\tMain.re\tstart_column\t18\tend_line\t3\tend_column\t23\traw\tWe\'ve found a bug for you!\\nMain.re:3:18-22\\n\\n1 \u2502 let steps = 2;\\n2 \u2502 \\n3 \u2502 let total: int = "two";\\n4 \u2502 \\n5 \u2502 Js.log(steps + total);\\n\\nThis has type: string\\nSomewhere wanted: int\\n\\nYou can convert string to int with Belt.Int.fromString.'

check_build_errors "a syntax error is sent as the kind syntax" "${syntax_dir}" \
  "${launched%$'\n'}"$'\n@error_raised\tsyntax\t2\t\tSyntax error\tfile\tMain.re\tstart_column\t14\tend_column\t15\traw\tFile "Main.re", line 2, characters 13-14:\\nError: Syntax error'

# The tracer's calls give a runtime error its line and frames, and the output before it arrives as an event.
if bin/build-program.sh "${crash_dir}" > /dev/null 2>&1; then
  program_dir="${crash_dir}"
  check "an uncaught exception is sent as a runtime error" \
    "${launched}"$'@line_started\t3\n@variable_changed\t3\tnames\t["a", "b"]\n@line_started\t6\n@variable_changed\t4\tn\t1\n@line_started\t4\n@stdout_written\t6\tb\\n\n@line_started\t7\n@variable_changed\t4\tn\t5\n@line_started\t4\n@error_raised\truntime\t4\tFailure\tnth\tfile\tMain.re\traw\tFailure: nth\n@error_frame_added\t4\tMain.re\tpick\n@error_frame_added\t7\tMain.re\t\n' 'Uncaught*' 1
else
  fail "an uncaught exception is sent as a runtime error" "the program didn't build"
fi

# Each print is sent with the line that names it, in place of reaching stdout.
# A print passed as a value and a print after a call returns into its line keep
# their own lines, and Printf.printf's pieces arrive as one event.
if bin/build-program.sh "${prints_dir}" > /dev/null 2>&1; then
  program_dir="${prints_dir}"
  check "prints are sent with their lines" \
    "${launched}"$'program_started\t0\n@line_started\t3\n@variable_changed\t3\tnames\t["a", "b"]\n@line_started\t8\n@variable_changed\t4\tn\t2\n@line_started\t5\n@stdout_written\t5\tdoubling \n@line_started\t6\n@stdout_written\t8\t4\\n\n@line_started\t9\nmove\t9\n@line_started\t10\n@stdout_written\t10\ta\\n\n@stdout_written\t10\tb\\n\n@line_started\t11\n@stdout_written\t11\t3 c\\n\n@line_started\t12\n@stdout_written\t12\tx 1\\n\n' "" 0
else
  fail "prints are sent with their lines" "the program didn't build"
fi

name="a program that wasn't built doesn't run"
run_output="$(bin/run-program.sh "${broken_dir}" 2>&1)"
run_exit_code=$?
if [[ "${run_exit_code}" == 1 && "${run_output}" == *"Run bin/build-program.sh first"* ]]; then
  echo "${name}: passed"
else
  fail "${name}" "exit code: ${run_exit_code}" "output: ${run_output}"
fi

exit ${exit_code}
