// Sends the errors of a failed build in Main.re to the caller, as @error_raised
// events on the calls pipe:
//
//   node compile-errors.js <build folder>
//
// bsb writes each build's errors to lib/bs/.compiler.log. A type error is in
// BuckleScript's form, with the place as Main.re:<line>:<column>-<end column> and
// columns counted from 1:
//
//   We've found a bug for you!
//   /path/Main.re:3:18-22
//
//   <the code around the line>
//
//   This has type: string
//   Somewhere wanted: int
//
// A syntax error comes from Reason's parser in OCaml's form, with columns counted
// from 0 and the end left out:
//
//   File "/path/Main.re", line 3, characters 5-6:
//   Error: Syntax error
//
// Warnings are left out. Each end_column is the column after the error.
const fs = require("fs");
const path = require("path");

const buildDir = path.resolve(process.argv[2]);
const log = fs.readFileSync(path.join(buildDir, "lib", "bs", ".compiler.log"), "utf8");
const lines = log.split("\n").filter((line) => !/^#(Start|Done)\(/.test(line));
const tidy = (text) => text.split(`${buildDir}/`).join("");
const escape = (text) => String(text).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

const errors = [];
for (let i = 0; i < lines.length; i++) {
  const ocaml = lines[i].match(/^File "(.*)", line (\d+), characters (\d+)-(\d+):$/);
  if (ocaml) {
    let j = i + 1;
    while (j < lines.length && lines[j].trim() !== "" && !/^File "/.test(lines[j])) j++;
    const text = lines.slice(i + 1, j).join("\n");
    if (/^Error: /.test(text)) {
      errors.push({
        kind: "syntax",
        file: ocaml[1],
        line: Number(ocaml[2]),
        startColumn: Number(ocaml[3]) + 1,
        endColumn: Math.max(Number(ocaml[4]), Number(ocaml[3]) + 1) + 1,
        message: text.replace(/^Error: /, ""),
        raw: lines.slice(i, j).join("\n"),
      });
    }
    i = j - 1;
    continue;
  }
  if (/^\s*We've found a bug for you!$/.test(lines[i])) {
    const place = (lines[i + 1] || "").trim().match(/^(.*):(\d+):(\d+)(?:-(?:(\d+):)?(\d+))?$/);
    // The block that follows a syntax error names only the file.
    if (!place) continue;
    // After the place come the code around the line, then the message, each
    // ending with a blank line.
    let j = i + 2;
    const blank = () => {
      while (j < lines.length && lines[j].trim() === "") j++;
    };
    blank();
    if (/^\s*\d+ │/.test(lines[j] || "")) {
      while (j < lines.length && /^\s*(\d+ │|\.\.\.?)/.test(lines[j])) j++;
      blank();
    }
    const start = j;
    while (j < lines.length && !/^\s*(We've found a bug for you!|Warning number \d+)$/.test(lines[j]) && !/^File "/.test(lines[j])) j++;
    const message = lines.slice(start, j).map((line) => line.replace(/^ {2}/, "")).join("\n").trim();
    const line = Number(place[2]);
    const startColumn = Number(place[3]);
    errors.push({
      kind: "compile",
      file: place[1],
      line,
      startColumn,
      endLine: place[4] ? Number(place[4]) : line,
      endColumn: place[5] ? Number(place[5]) + 1 : startColumn + 1,
      message,
      raw: lines.slice(i, j).map((line) => line.replace(/^ {2}/, "")).join("\n").trim(),
    });
    i = j - 1;
  }
}

// Only Main.re is the student's code, and Reason's parser stops at the first syntax error.
const own = errors.filter((e) => path.basename(e.file) === "Main.re");
const sent = own.some((e) => e.kind === "syntax") ? own.filter((e) => e.kind === "syntax").slice(0, 1) : own;

const out = fs.openSync(process.env.INTEROP_CALLS, "w");
for (const e of sent) {
  const fields = ["@error_raised", e.kind, e.line, "", e.message, "file", "Main.re", "start_column", e.startColumn];
  if (e.endLine !== undefined) fields.push("end_line", e.endLine);
  fields.push("end_column", e.endColumn, "raw", tidy(e.raw));
  fs.writeSync(out, fields.map(escape).join("\t") + "\n");
}
