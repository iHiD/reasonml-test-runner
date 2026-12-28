// Adds tracer calls to the build's copy of Main.re, so the program reports each
// line as it runs and each variable as it gets its value:
//
//   node trace-lines.js <build folder> <refmt.exe> <rescript-editor-analysis.exe>
//
// The build has already compiled the code once, so the folder has lib/bs/Main.cmt.
// rescript-editor-analysis.exe reads it and gives the type of every variable, because
// the compiled JavaScript doesn't keep enough of a value's type to show it.
// `refmt --print ast` gives the place of every expression. The calls are put in as
// text, on the lines they report, so every line of the code keeps its number:
//
//   let total = walk(2);     WorldsTrace.line(10); let total = walk(2); WorldsTrace.changed(10, "total", "int", total);
//   let walk = steps => {    let walk = steps => { WorldsTrace.changed(3, "steps", "int", steps); ...
//   move();                  {WorldsTrace.line(4); move()};
//   while (canMove()) {      while ({WorldsTrace.line(5); canMove()}) {
//   x := x^ + 1;             {WorldsTrace.line(6); x := x^ + 1; WorldsTrace.changed(6, "x", "ref<int>", x)};
//
// The tracer, bin/worlds-trace/, is copied into the folder, with the record and
// variant types that Main.re declares, so it can show their values.
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const ast = require("./reason-ast.js");

const [buildDir, refmt, analysis] = process.argv.slice(2);
const mainFile = path.join(buildDir, "Main.re");
const T = "WorldsTrace";

// The places in the syntax tree count bytes, so the text is read one character per byte.
const text = fs.readFileSync(mainFile).toString("latin1");
const tree = ast.parse(execFileSync(refmt, ["--print", "ast", mainFile], { encoding: "latin1" }));

const lineStarts = [0];
for (let i = 0; i < text.length; i++) if (text[i] === "\n") lineStarts.push(i + 1);
function lineAt(offset) {
  let low = 0, high = lineStarts.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (lineStarts[mid] <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}
const columnAt = (offset) => offset - lineStarts[lineAt(offset) - 1];

// The analysis tool finds the compiler's files through the folder's node_modules.
function readTypes() {
  const link = path.join(buildDir, "node_modules");
  const linked = !fs.existsSync(link);
  if (linked) fs.symlinkSync(path.resolve(path.dirname(refmt), "..", ".."), link);
  try {
    return execFileSync(analysis, ["dump", path.resolve(mainFile)], { encoding: "latin1", maxBuffer: 256 * 1024 * 1024 });
  } finally {
    if (linked) fs.unlinkSync(link);
  }
}

// Each value's type, by the place of its name. The tool counts lines from 0.
const typesAt = new Map();
const typesNamed = new Map();
for (const [, line, column, name, type] of readTypes().matchAll(
  /locItem: (\d+):(\d+)-\d+:\d+ Typed (\S+) (.*) \((?:Definition|LocalReference) Value\)$/gm,
)) {
  typesAt.set(`${Number(line) + 1}:${column}`, type);
  const key = `${Number(line) + 1}:${name}`;
  if (!typesNamed.has(key)) typesNamed.set(key, []);
  typesNamed.get(key).push({ column: Number(column), type });
}

// A labelled parameter's name can sit a column or two from where the tool puts it.
function typeOf(name, place) {
  const exact = typesAt.get(`${place.line}:${columnAt(place.start)}`);
  if (exact !== undefined) return exact;
  const near = (typesNamed.get(`${place.line}:${name}`) || [])
    .map((entry) => ({ ...entry, distance: Math.abs(entry.column - columnAt(place.start)) }))
    .sort((a, b) => a.distance - b.distance)[0];
  return near && near.distance <= 2 ? near.type : null;
}

const isLocal = (place) => {
  // A local name has a "LocalReference Value" entry at its place.
  return typesAt.has(`${place.line}:${columnAt(place.start)}`);
};

// --- Reading the text around the places.

// Skips spaces and comments from offset, and returns where the code starts again.
function skipTrivia(offset) {
  let i = offset;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i++;
    if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (text.startsWith("/*", i)) {
      i = commentEnd(i);
    } else return i;
  }
}

function commentEnd(start) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text.startsWith("/*", i)) {
      depth++;
      i++;
    } else if (text.startsWith("*/", i)) {
      depth--;
      i++;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

// The end of the last piece of code before `to`, leaving out spaces, comments and
// a trailing semicolon, so a closing brace inserted there stays inside the block.
function codeEnd(from, to) {
  let last = from;
  let i = from;
  while (i < to) {
    const c = text[i];
    if (/\s/.test(c)) {
      i++;
    } else if (text.startsWith("//", i)) {
      while (i < to && text[i] !== "\n") i++;
    } else if (text.startsWith("/*", i)) {
      i = commentEnd(i);
    } else if (c === '"') {
      i++;
      while (i < to && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      last = ++i;
    } else if (c === "{" && /^\{[a-z_]*\|/.test(text.slice(i, i + 20))) {
      const id = text.slice(i + 1, text.indexOf("|", i));
      const close = text.indexOf(`|${id}}`, i);
      i = close === -1 ? to : close + id.length + 2;
      last = i;
    } else if (c === "'" && text[i + 2] === "'") {
      i += 3;
      last = i;
    } else if (c === "'" && text[i + 1] === "\\") {
      i = text.indexOf("'", i + 2) + 1 || to;
      last = i;
    } else {
      i++;
      if (c !== ";") last = i;
    }
  }
  return last;
}

// The text of an expression. refmt keeps the braces of a block in the expression's
// place, and the code inside them starts and ends a little further in.
function range(e) {
  const { start, end } = e.place;
  if (ast.hasAttribute(e, "reason.preserve_braces") && text[start] === "{" && text[end - 1] === "}") {
    const inner = skipTrivia(start + 1);
    return { start: inner, end: codeEnd(inner, end - 1), braced: true };
  }
  // A statement's place can take in the semicolon after it.
  return { start, end: codeEnd(start, end), braced: false };
}

// The offset of the bracket that closes the one at start.
function closingOf(start) {
  const pairs = { "(": ")", "[": "]", "{": "}" };
  const stack = [];
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
    } else if (text.startsWith("/*", i)) {
      i = commentEnd(i) - 1;
    } else if (text.startsWith("//", i)) {
      while (i < text.length && text[i] !== "\n") i++;
    } else if (pairs[c]) {
      stack.push(pairs[c]);
    } else if (c === ")" || c === "]" || c === "}") {
      if (stack.pop() !== c) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

// Where the code goes on after a semicolon that follows offset, or null if none does.
function afterSemicolon(offset) {
  const i = skipTrivia(offset);
  return text[i] === ";" ? i + 1 : null;
}

// The `let` before a binding's first pattern.
function letKeyword(patternStart) {
  const before = text.slice(Math.max(0, patternStart - 40), patternStart);
  const m = before.match(/\blet\s+(?:rec\s+)?$/);
  return m ? patternStart - before.length + m.index : null;
}

// --- The insertions. An opening insertion made earlier goes further out, so at the
// same offset it comes first, and its closing insertion comes last.
const insertions = [];
let sequence = 0;
const open = (offset, s) => insertions.push({ offset, s, closing: false, sequence: sequence++ });
const close = (offset, s) => insertions.push({ offset, s, closing: true, sequence: sequence++ });

const quote = (s) => JSON.stringify(s);

// Types that a call can change in place. Records with a mutable field are added
// from Main.re's own declarations.
const changeable = [/^array</, /^ref</, /^Js\.Dict\.t</, /^Js\.Array2?\.t</, /^Hashtbl\.t</, /^Queue\.t</, /^Stack\.t</, /^Buffer\.t$/, /^Belt\.(Mutable|Hash)/];
const declarations = {};

function changedCall(kind, line, name, place, knownType) {
  if (name.startsWith("_")) return "";
  const type = knownType || typeOf(name, place);
  if (type !== null && type.includes("=>")) return "";
  return `${T}.${kind}(${line}, ${quote(name)}, ${quote(type || "")}, ${name}); `;
}

// The names a statement may change: `x` in `x := v`, `r` in `r.f = v`, and local
// variables of a changeable type passed to a call that returns unit.
function touchedNames(e, k, line, valueUsed) {
  const children = e.children.filter((c) => c.text.startsWith("expression "));
  if (k === "Pexp_setfield") {
    const id = identifier(children[0]);
    return id ? changedCall("changed", line, id.name, id.place) : "";
  }
  if (k !== "Pexp_apply") return "";
  const fn = identifier(children[0]);
  const args = ast.expressions(e.children.find((c) => c.text === "[") || { children: [] });
  if (fn && fn.name === ":=") {
    const id = identifier(args[0]);
    return id ? changedCall("changed", line, id.name, id.place) : "";
  }
  const fnType = fn && typeOf(fn.name, fn.place);
  if (valueUsed && !(fnType && /=> unit$/.test(fnType))) return "";
  const seen = new Set();
  let calls = "";
  const walk = (node) => {
    for (const c of node.children) {
      if (ast.isAttribute(c)) continue;
      if (c.text.startsWith("expression ") && ["Pexp_fun", "Pexp_function"].includes(ast.kind(c))) continue;
      const m = c.text.match(/^Pexp_ident "([a-z_][\w']*)"/);
      if (m && c.place && !c.place.ghost && !seen.has(m[1]) && isLocal(c.place)) {
        const type = typeOf(m[1], c.place) || "";
        const named = type.split(/[<(]/)[0];
        if (changeable.some((re) => re.test(type)) || (declarations[named] && declarations[named].mutable)) {
          seen.add(m[1]);
          calls += changedCall("touched", line, m[1], c.place);
        }
      }
      walk(c);
    }
  };
  for (const arg of args) walk({ children: [arg] });
  return calls;
}

function identifier(e) {
  if (!e) return null;
  const node = e.children.find((c) => c.text.startsWith("Pexp_ident "));
  const m = node && node.text.match(/^Pexp_ident "([^"]+)"/);
  return m && node.place ? { name: m[1], place: node.place } : null;
}

const childExpressions = (e) => e.children.filter((c) => c.text.startsWith("expression "));
const lastChildExpression = (e) => childExpressions(e).pop();
const isFunction = (e) => e && ["Pexp_fun", "Pexp_function"].includes(ast.kind(e));
const usable = (e) => e && e.place && !e.place.ghost;

// --- Walking the tree.

// A block's statements, each reporting its line. lastLine is the line already
// reported just before the block runs, so a statement on that line isn't reported again.
function block(e, lastLine) {
  if (!e) return lastLine;
  const k = ast.kind(e);
  if (k === "Pexp_sequence") {
    const [first, rest] = childExpressions(e);
    return block(rest, statement(first, lastLine, false));
  }
  if (k === "Pexp_let") return letStatement(e, lastLine);
  if (["Pexp_open", "Pexp_letmodule", "Pexp_letexception"].includes(k)) return block(lastChildExpression(e), lastLine);
  return statement(e, lastLine, true);
}

function statement(e, lastLine, last) {
  if (!usable(e)) {
    visit(e, lastLine);
    return lastLine;
  }
  const k = ast.kind(e);
  if (["Pexp_sequence", "Pexp_let", "Pexp_open", "Pexp_letmodule", "Pexp_letexception"].includes(k)) return block(e, lastLine);
  const { start, end } = range(e);
  if (start >= end) return lastLine;
  const line = lineAt(start);
  if (k === "Pexp_while") {
    whileLoop(e);
    return line;
  }
  const before = line !== lastLine ? `${T}.line(${line}); ` : "";
  const after = touchedNames(e, k, line, last).trimEnd().replace(/;$/, "");
  if (before || after) {
    open(start, `{${before}`);
    close(end, `${after ? `; ${after}` : ""}}`);
  }
  visit(e, line);
  return line;
}

function letStatement(e, lastLine) {
  const definitions = (e.children.find((c) => c.text === "[") || { children: [] }).children.filter((c) => c.text === "<def>");
  const patternOf = (d) => d.children.find((c) => c.text.startsWith("pattern "));
  const valueOf = (d) => childExpressions(d)[0];
  if (definitions.length === 0) return block(lastChildExpression(e), lastLine);

  const start = letKeyword(patternOf(definitions[0]).place.start);
  let line = lastLine;
  if (start !== null && !definitions.every((d) => isFunction(valueOf(d)))) {
    line = lineAt(start);
    if (line !== lastLine) open(start, `${T}.line(${line}); `);
  }
  for (const d of definitions) visit(valueOf(d), line);
  reportBindings(definitions, patternOf, valueOf, line === undefined ? lineAt(patternOf(definitions[0]).place.start) : line);
  const body = lastChildExpression(e);
  return usable(body) ? block(body, line) : line;
}

// Puts the bound variables' calls after the semicolon that ends a `let`.
function reportBindings(definitions, patternOf, valueOf, line) {
  const calls = definitions
    .filter((d) => !isFunction(valueOf(d)))
    .flatMap((d) => ast.boundNames(patternOf(d)))
    .map(({ name, place }) => changedCall("changed", line, name, place))
    .join("");
  if (!calls) return;
  const value = valueOf(definitions[definitions.length - 1]);
  const semicolon = afterSemicolon(value.place.end);
  if (semicolon !== null) open(semicolon, ` ${calls.trimEnd()}`);
  else open(value.place.end, `; ${calls.trimEnd().replace(/;$/, "")}`);
}

// A function's parameters are reported at the start of its body.
function fun(e) {
  const params = [];
  let node = e;
  while (ast.kind(node) === "Pexp_fun") {
    const pattern = node.children.find((c) => c.text.startsWith("pattern "));
    if (pattern) params.push(...ast.boundNames(pattern));
    const defaultValue = node.children.find((c) => c.text === "Some");
    if (defaultValue) childExpressions(defaultValue).forEach((d) => visit(d));
    node = lastChildExpression(node);
  }
  if (!node) return;
  if (ast.kind(node) === "Pexp_function") return cases(node, undefined);
  body(node, params, undefined);
}

// Reports the variables a function or case binds, then runs the body's statements.
function body(e, names, lastLine) {
  if (!usable(e)) return visit(e, lastLine);
  const calls = names.map(({ name, place, type }) => changedCall("changed", place.line, name, place, type)).join("");
  if (calls) {
    const { start, end, braced } = range(e);
    if (braced || ["Pexp_sequence", "Pexp_let"].includes(ast.kind(e))) {
      open(start, calls);
    } else {
      open(start, `{${calls}`);
      close(end, "}");
    }
  }
  block(e, lastLine);
}

function cases(e, lastLine) {
  const list = e.children.filter((c) => c.text === "[").flatMap((c) => c.children.filter((x) => x.text === "<case>"));
  list.forEach((c) => {
    const pattern = c.children.find((x) => x.text.startsWith("pattern "));
    const guard = c.children.find((x) => x.text === "<when>");
    if (guard) childExpressions(guard).forEach((g) => visit(g, lastLine));
    body(lastChildExpression(c), pattern ? ast.boundNames(pattern) : [], lastLine);
  });
}

function whileLoop(e) {
  const [condition, loopBody] = childExpressions(e);
  let { start, end } = condition.place;
  if (text[start] === "(" && closingOf(start) === end - 1) {
    start++;
    end--;
  }
  const line = lineAt(start);
  open(start, `{${T}.line(${line}); `);
  close(end, "}");
  visit(condition, line);
  block(loopBody, undefined);
}

function visit(e, line) {
  if (!e) return;
  const k = ast.kind(e);
  const children = childExpressions(e);
  switch (k) {
    case "Pexp_fun":
      return fun(e);
    case "Pexp_function":
      return cases(e, undefined);
    case "Pexp_match":
      visit(children[0], line);
      return cases(e, line);
    case "Pexp_try": {
      const tried = children[0];
      if (ast.hasAttribute(tried, "reason.preserve_braces")) block(tried, line);
      else visit(tried, line);
      return cases(e, line);
    }
    case "Pexp_ifthenelse": {
      visit(children[0], line);
      block(children[1], line);
      const otherwise = e.children.find((c) => c.text === "Some");
      if (otherwise) block(childExpressions(otherwise)[0], line);
      return;
    }
    case "Pexp_while":
      return whileLoop(e);
    case "Pexp_for": {
      const pattern = e.children.find((c) => c.text.startsWith("pattern "));
      children.slice(0, -1).forEach((c) => visit(c, line));
      const index = pattern ? ast.boundNames(pattern).map((n) => ({ ...n, type: "int" })) : [];
      return body(children[children.length - 1], index, undefined);
    }
    case "Pexp_sequence":
    case "Pexp_let":
      return void block(e, line);
    case "Pexp_extension":
      return;
  }
  for (const child of ast.expressions(e)) visit(child, line);
}

// --- The top level, and modules inside it.

function structure(items) {
  let lastLine;
  for (const item of items) {
    const k = ast.kind(item);
    if (k === "Pstr_eval") {
      const e = childExpressions(item)[0];
      if (!usable(e)) continue;
      if (ast.kind(e) === "Pexp_while") {
        whileLoop(e);
        lastLine = undefined;
        continue;
      }
      const { start, end } = range(e);
      const line = lineAt(start);
      if (line !== lastLine) open(item.place.start, `${T}.line(${line}); `);
      const after = touchedNames(e, ast.kind(e), line, false);
      if (after) {
        const semicolon = afterSemicolon(end);
        if (semicolon !== null) open(semicolon, ` ${after.trimEnd()}`);
        else open(end, `; ${after.trimEnd().replace(/;$/, "")}`);
      }
      visit(e, line);
      lastLine = line;
    } else if (k === "Pstr_value") {
      const definitions = (item.children.find((c) => c.text === "[") || { children: [] }).children.filter((c) => c.text === "<def>");
      const patternOf = (d) => d.children.find((c) => c.text.startsWith("pattern "));
      const valueOf = (d) => childExpressions(d)[0];
      if (definitions.length === 0) continue;
      const start = letKeyword(patternOf(definitions[0]).place.start);
      const line = lineAt(start === null ? item.place.start : start);
      const functions = definitions.every((d) => isFunction(valueOf(d)));
      if (start !== null && !functions && line !== lastLine) {
        open(start, `${T}.line(${line}); `);
        lastLine = line;
      }
      for (const d of definitions) visit(valueOf(d), line);
      reportBindings(definitions, patternOf, valueOf, line);
    } else if (k === "Pstr_module") {
      const moduleExpression = ast.nearest(item, "module_expr ")[0];
      if (moduleExpression && ast.kind(moduleExpression) === "Pmod_structure") structure(ast.nearest(moduleExpression, "structure_item "));
      lastLine = undefined;
    }
  }
}

// --- Main.re's own types, so the tracer can show their values.

function typeText(node) {
  return node && node.place && !node.place.ghost ? text.slice(node.place.start, node.place.end) : "'a";
}

function readDeclarations(item) {
  for (const declaration of ast.nearest(item, "type_declaration ")) {
    const name = declaration.text.match(/^type_declaration "([^"]+)"/)[1];
    const field = (label) => declaration.children.find((c) => c.text === label) || { children: [] };
    const params = ast.nearest(field("ptype_params ="), "core_type ").map((c) => {
      const v = c.children.find((x) => x.text.startsWith("Ptyp_var "));
      return v ? `'${v.text.replace(/^Ptyp_var\s+/, "").replace(/"/g, "")}` : "_";
    });
    const kindNode = field("ptype_kind =").children[0] || { text: "", children: [] };
    if (kindNode.text.startsWith("Ptype_record")) {
      const fields = [];
      let mutable = false;
      for (const group of kindNode.children.filter((c) => c.text === "[")) {
        for (const label of group.children) {
          const nameNode = label.children.find((c) => /^"[^"]+"/.test(c.text));
          if (!nameNode) continue;
          if (label.children.some((c) => c.text === "Mutable")) mutable = true;
          fields.push([nameNode.text.match(/^"([^"]+)"/)[1], typeText(ast.nearest(nameNode, "core_type ")[0])]);
        }
      }
      declarations[name] = { params, record: fields, mutable };
    } else if (kindNode.text.startsWith("Ptype_variant")) {
      const constructors = [];
      for (const group of kindNode.children.filter((c) => c.text === "[")) {
        for (const constructor of group.children) {
          const nameNode = constructor.children.find((c) => /^"[^"]+"/.test(c.text));
          if (!nameNode) continue;
          const args = constructor.children.find((c) => c.text === "[");
          const argTypes = args ? args.children.filter((c) => c.text.startsWith("core_type ")).map(typeText) : [];
          const inlineRecord = constructor.children.some((c) => c.text.startsWith("Pcstr_record"));
          constructors.push([nameNode.text.match(/^"([^"]+)"/)[1], inlineRecord ? null : argTypes]);
        }
      }
      declarations[name] = { params, variant: constructors };
    } else {
      const manifest = ast.nearest(field("ptype_manifest ="), "core_type ")[0];
      if (manifest) declarations[name] = { params, alias: typeText(manifest) };
    }
  }
}

const items = tree.children[0] ? tree.children[0].children.filter((c) => c.text.startsWith("structure_item ")) : [];
// The types first, so a call can see that a record has a mutable field.
for (const item of items) if (ast.kind(item) === "Pstr_type") readDeclarations(item);
structure(items);

insertions.sort((a, b) => b.offset - a.offset || (a.closing === b.closing ? (a.closing ? a.sequence - b.sequence : b.sequence - a.sequence) : a.closing ? 1 : -1));
let out = text;
for (const { offset, s } of insertions) out = out.slice(0, offset) + s + out.slice(offset);
fs.writeFileSync(mainFile, Buffer.from(out, "latin1"));

const traceDir = path.join(__dirname, "worlds-trace");
for (const file of fs.readdirSync(traceDir)) fs.copyFileSync(path.join(traceDir, file), path.join(buildDir, file));
fs.writeFileSync(path.join(buildDir, "WorldsTraceTypes.json"), JSON.stringify(declarations));
