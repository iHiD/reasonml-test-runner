// Gives each print in the build's copy of Main.re the line it is on:
//
//   node trace-prints.js <build folder> <refmt.exe>
//
// `refmt --print ast` gives the place of every name, so a print on line 7 is
// rewritten as `WorldsStdout.at(7, print_endline)`, and a name inside a string or
// a comment is left alone. The line is fixed where the print is named, so a print
// passed as a value (`List.iter(print_endline, names)`) and a print after a call
// returns into its line both get the right line. If Main.re defines a name of its
// own that a print also has, every use of that name is left alone.
// The prints' library, bin/worlds-stdout/, is copied into the folder.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const [buildDir, refmt] = process.argv.slice(2);
const mainFile = path.join(buildDir, "Main.re");

const prints = new Set(
  ["print_endline", "print_string", "print_int", "print_float", "print_char", "print_bytes", "print_newline"]
    .flatMap((name) => [name, `Pervasives.${name}`])
    .concat(["Printf.printf", "Format.printf", "Js.log", "Js.log2", "Js.log3", "Js.log4", "Js.logMany"])
    .concat(["Js.Console.log", "Js.Console.log2", "Js.Console.log3", "Js.Console.log4", "Js.Console.logMany", "Js.Console.info"]),
);

const tree = execFileSync(refmt, ["--print", "ast", mainFile], { encoding: "latin1" });
for (const [, name] of tree.matchAll(/Ppat_var "(\w+)"/g)) prints.delete(name);

// A place is [line,offset of the line's first byte+column], and a name sits on one line.
// A ghost name is one the parser made up, such as Array.set for `a[0] = 1`.
const spans = [];
for (const [, name, line, lineStart, start, end] of tree.matchAll(
  /Pexp_ident "([\w.]+)" \([^\[\n]*\[(\d+),(\d+)\+(\d+)\]\.\.\[\d+,\d+\+(\d+)\]\)\n/g,
)) {
  if (prints.has(name)) spans.push({ line, start: Number(lineStart) + Number(start), end: Number(lineStart) + Number(end) });
}

// The places count bytes, and the last span is rewritten first so the earlier ones stay true.
let source = fs.readFileSync(mainFile);
for (const { line, start, end } of spans.sort((a, b) => b.start - a.start)) {
  source = Buffer.concat([
    source.subarray(0, start),
    Buffer.from(`WorldsStdout.at(${line}, `),
    source.subarray(start, end),
    Buffer.from(")"),
    source.subarray(end),
  ]);
}
fs.writeFileSync(mainFile, source);

const libraryDir = path.join(__dirname, "worlds-stdout");
for (const file of fs.readdirSync(libraryDir)) fs.copyFileSync(path.join(libraryDir, file), path.join(buildDir, file));
