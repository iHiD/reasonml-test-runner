// ReasonML gives a function no way to learn the line it was called from, and
// the compiler writes no source maps. The test runner's build script runs this
// file between two builds:
//
//   node preprocess.js <folder with a copy of the code> <Main.re's syntax tree>
//
// The syntax tree is the text that `refmt --print ast` prints, which has the
// position of every name in Main.re. This file puts `Interop.at(<line>, ...)`
// around each of a world's functions there, and the second build compiles the result.
const fs = require("fs");
const path = require("path");

const [sourceDir, treeFile] = process.argv.slice(2);
const mainFile = path.join(sourceDir, "Main.re");

// A world's functions are the names its module defines at the top level.
const functions = new Set();
for (const file of fs.readdirSync(sourceDir)) {
  if (!file.endsWith(".re") || file === "Main.re" || file === "Interop.re") continue;
  const module = file.slice(0, -".re".length);
  for (const [, name] of fs.readFileSync(path.join(sourceDir, file), "utf8").matchAll(/^let (\w+) =/gm)) {
    functions.add(name).add(`${module}.${name}`);
  }
}

const tree = fs.readFileSync(treeFile, "utf8");

// A name that Main.re defines for itself is the student's own, so it is left alone.
for (const [, name] of tree.matchAll(/Ppat_var "(\w+)"/g)) functions.delete(name);

// A position is [line,offset of the line's first byte+column], and a name sits on one line.
const spans = [];
for (const [, name, line, lineStart, start, end] of tree.matchAll(
  /Pexp_ident "([\w.]+)" \([^\[\n]*\[(\d+),(\d+)\+(\d+)\]\.\.\[\d+,\d+\+(\d+)\]\)\n/g,
)) {
  if (functions.has(name)) spans.push({ line, start: Number(lineStart) + Number(start), end: Number(lineStart) + Number(end) });
}

// The positions count bytes, and the last span is rewritten first so the earlier ones stay true.
let source = fs.readFileSync(mainFile);
for (const { line, start, end } of spans.sort((a, b) => b.start - a.start)) {
  source = Buffer.concat([
    source.subarray(0, start),
    Buffer.from(`Interop.at(${line}, `),
    source.subarray(start, end),
    Buffer.from(")"),
    source.subarray(end),
  ]);
}
fs.writeFileSync(mainFile, source);
