// Sends the program's lines and variables to the caller, as events on the calls pipe.
// bin/run-program.sh keeps the pipe open as file descriptor 9. Each event is written at once,
// so it reaches the pipe before the next world call, which InteropHost.js writes to the same pipe.
const fs = require("fs");
const path = require("path");
const util = require("util");

const out = process.env.INTEROP_CALLS ? 9 : null;
const lineLimit = 10000;
let lines = 0;
let stopped = out === null;

// The record and variant types declared in Main.re, written by bin/trace-lines.js.
let declarations = {};
try {
  declarations = JSON.parse(fs.readFileSync(path.join(__dirname, "WorldsTraceTypes.json"), "utf8"));
} catch {}

// The text last sent for each name, so a call that may have changed a variable
// only reports it when it did.
const lastSent = new Map();

const escape = (text) => text.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

function send(fields) {
  try {
    fs.writeSync(out, fields.map((f) => escape(String(f))).join("\t") + "\n");
  } catch {
    stopped = true;
  }
}

// --- Types, as the analysis tool writes them (`list<int>`) or as Main.re does (`list(int)`).

function parseType(source) {
  let i = 0;
  const space = () => {
    while (source[i] === " ") i++;
  };
  // Skips a bracketed part that the tracer doesn't need to understand.
  const skip = (openChar, closeChar) => {
    let depth = 0;
    do {
      if (source[i] === openChar) depth++;
      else if (source[i] === closeChar) depth--;
      i++;
    } while (depth > 0 && i < source.length);
  };
  const list = (closeChar) => {
    const items = [];
    space();
    while (i < source.length && source[i] !== closeChar) {
      if (source[i] === "~" || source[i] === "?") {
        while (i < source.length && source[i] !== "," && source[i] !== closeChar) {
          if (source[i] === "(" || source[i] === "<") skip(source[i], source[i] === "(" ? ")" : ">");
          else i++;
        }
        items.push({ name: "_" });
      } else {
        items.push(arrow());
      }
      space();
      if (source[i] === ",") i++;
      space();
    }
    i++;
    return items;
  };
  function atom() {
    space();
    if (source[i] === "(") {
      i++;
      const items = list(")");
      return items.length === 1 ? items[0] : { tuple: items };
    }
    if (source[i] === "{") {
      skip("{", "}");
      return { name: "_" };
    }
    if (source[i] === "[") {
      skip("[", "]");
      return { name: "[polymorphic variant]" };
    }
    const m = source.slice(i).match(/^'?[\w.']+/);
    if (!m) throw new Error(`can't read type ${source}`);
    i += m[0].length;
    const type = { name: m[0], args: [] };
    if (source[i] === "<" || source[i] === "(") {
      const closeChar = source[i] === "<" ? ">" : ")";
      i++;
      type.args = list(closeChar);
    }
    return type;
  }
  function arrow() {
    const left = atom();
    space();
    if (source.startsWith("=>", i)) {
      i += 2;
      arrow();
      return { fn: true };
    }
    if (source.startsWith("=?", i)) i += 2;
    return left;
  }
  const type = arrow();
  return type;
}

const parsedTypes = new Map();
function typeFrom(source) {
  if (!source) return null;
  if (!parsedTypes.has(source)) {
    let type = null;
    try {
      type = parseType(source);
    } catch {}
    parsedTypes.set(source, type);
  }
  return parsedTypes.get(source);
}

function substitute(type, bindings) {
  if (!type) return type;
  if (type.tuple) return { tuple: type.tuple.map((t) => substitute(t, bindings)) };
  if (type.name && type.name.startsWith("'") && bindings[type.name]) return bindings[type.name];
  if (type.args) return { name: type.name, args: type.args.map((t) => substitute(t, bindings)) };
  return type;
}

// --- Values, shown as ReasonML writes them, from the form BuckleScript gives them.

const MAX_ITEMS = 50;
const MAX_DEPTH = 6;

const quoteChar = (code) => {
  const c = String.fromCharCode(code);
  return c === "'" || c === "\\" ? `'\\${c}'` : c === "\n" ? "'\\n'" : `'${c}'`;
};

function showFloat(value) {
  if (Number.isNaN(value)) return "nan";
  if (value === Infinity) return "infinity";
  if (value === -Infinity) return "neg_infinity";
  return Number.isInteger(value) ? `${value}.` : String(value);
}

function items(values, type, depth) {
  const shown = values.slice(0, MAX_ITEMS).map((v) => show(v, type, depth + 1));
  if (values.length > MAX_ITEMS) shown.push("…");
  return shown.join(", ");
}

function listItems(value) {
  const values = [];
  for (let cell = value; cell && typeof cell === "object" && "hd" in cell && values.length <= MAX_ITEMS; cell = cell.tl) {
    values.push(cell.hd);
  }
  return values;
}

function show(value, type, depth = 0) {
  if (depth > MAX_DEPTH) return "…";
  if (!type) return guess(value, depth);
  if (type.fn) return "<fun>";
  if (type.tuple) {
    if (!Array.isArray(value)) return guess(value, depth);
    return `(${type.tuple.map((t, k) => show(value[k], t, depth + 1)).join(", ")})`;
  }
  const [arg] = type.args || [];
  switch (type.name) {
    case "int":
      return String(value);
    case "float":
      return typeof value === "number" ? showFloat(value) : guess(value, depth);
    case "string":
      return JSON.stringify(value);
    case "bool":
      return value ? "true" : "false";
    case "char":
      return typeof value === "number" ? quoteChar(value) : guess(value, depth);
    case "unit":
      return "()";
    case "[polymorphic variant]":
      if (typeof value === "string") return `\`${value}`;
      return guess(value, depth);
    case "option":
      if (value === undefined) return "None";
      if (value && typeof value === "object" && "BS_PRIVATE_NESTED_SOME_NONE" in value) {
        const depthLeft = value.BS_PRIVATE_NESTED_SOME_NONE;
        return `Some(${show(depthLeft === 0 ? undefined : { BS_PRIVATE_NESTED_SOME_NONE: depthLeft - 1 }, arg, depth + 1)})`;
      }
      return `Some(${show(value, arg, depth + 1)})`;
    case "ref":
      return value && typeof value === "object" ? `ref(${show(value.contents, arg, depth + 1)})` : guess(value, depth);
    case "array":
    case "Js.Array.t":
    case "Js.Array2.t":
      return Array.isArray(value) ? `[|${items(value, arg, depth)}|]` : guess(value, depth);
    case "list":
      return value === 0 || (value && typeof value === "object" && "hd" in value)
        ? `[${items(listItems(value), arg, depth)}]`
        : guess(value, depth);
    case "Js.Dict.t":
      if (value && typeof value === "object") {
        const keys = Object.keys(value);
        const shown = keys.slice(0, MAX_ITEMS).map((k) => `${JSON.stringify(k)}: ${show(value[k], arg, depth + 1)}`);
        if (keys.length > MAX_ITEMS) shown.push("…");
        return `{${shown.join(", ")}}`;
      }
      return guess(value, depth);
  }
  const declaration = declarations[type.name] || declarations[String(type.name).replace(/^Main\./, "")];
  if (!declaration) return guess(value, depth);
  const bindings = {};
  (declaration.params || []).forEach((p, k) => {
    if (type.args && type.args[k]) bindings[p] = type.args[k];
  });
  const typed = (source) => substitute(typeFrom(source), bindings);
  if (declaration.alias) return show(value, typed(declaration.alias), depth);
  if (declaration.record) {
    if (!value || typeof value !== "object") return guess(value, depth);
    return `{${declaration.record.map(([field, fieldType]) => `${field}: ${show(value[field], typed(fieldType), depth + 1)}`).join(", ")}}`;
  }
  if (declaration.variant) {
    const constant = declaration.variant.filter(([, args]) => args && args.length === 0);
    const withArgs = declaration.variant.filter(([, args]) => !args || args.length > 0);
    if (typeof value === "number") return constant[value] ? constant[value][0] : guess(value, depth);
    // A variant with one constructor that takes arguments gives it no TAG.
    const tag = value && typeof value === "object" ? (typeof value.TAG === "number" ? value.TAG : withArgs.length === 1 ? 0 : -1) : -1;
    if (withArgs[tag]) {
      const [name, args] = withArgs[tag];
      if (!args) return `${name}(${guess(Object.fromEntries(Object.entries(value).filter(([k]) => k !== "TAG")), depth + 1)})`;
      return `${name}(${args.map((argType, k) => show(value[`_${k}`], typed(argType), depth + 1)).join(", ")})`;
    }
  }
  return guess(value, depth);
}

// Shows a value of a type the tracer doesn't know, from its JavaScript form.
function guess(value, depth = 0) {
  if (depth > MAX_DEPTH) return "…";
  if (value === undefined) return "None";
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
    case "boolean":
      return String(value);
    case "function":
      return "<fun>";
    case "bigint":
    case "symbol":
      return String(value);
  }
  if (Array.isArray(value)) return `[|${items(value, null, depth)}|]`;
  if (value instanceof Error) return `${value.name}(${JSON.stringify(value.message)})`;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return util.inspect(value, { depth: 2, breakLength: Infinity });
  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === "contents") return `ref(${guess(value.contents, depth + 1)})`;
  if (keys.length === 2 && "hd" in value && "tl" in value) return `[${items(listItems(value), null, depth)}]`;
  if (keys.length === 2 && typeof value.NAME === "string" && "VAL" in value) return `\`${value.NAME}(${guess(value.VAL, depth + 1)})`;
  if ("RE_EXN_ID" in value) {
    const name = String(value.RE_EXN_ID).replace(/^Main\./, "").replace(/\/\d+$/, "");
    const args = keys.filter((k) => /^_\d+$/.test(k)).map((k) => guess(value[k], depth + 1));
    return args.length ? `${name}(${args.join(", ")})` : name;
  }
  return `{${keys.map((k) => `${/^[a-z_][\w']*$/.test(k) ? k : JSON.stringify(k)}: ${guess(value[k], depth + 1)}`).join(", ")}}`;
}

function format(value, typeSource) {
  try {
    return show(value, typeFrom(typeSource));
  } catch {
    return guess(value);
  }
}

// --- The calls in the traced program.

// The line that started last, which WorldsStdout.js gives a print the build didn't wrap.
let currentLine = "";
exports.currentLine = () => currentLine;

exports.line = (line) => {
  currentLine = line;
  if (stopped) return;
  if (lines === lineLimit) {
    send(["@lines_stopped", line]);
    stopped = true;
    return;
  }
  lines++;
  send(["@line_started", line]);
};

exports.changed = (line, name, type, value) => {
  if (stopped || typeof value === "function") return;
  const text = format(value, type);
  lastSent.set(name, text);
  send(["@variable_changed", line, name, text]);
};

exports.touched = (line, name, type, value) => {
  if (stopped || typeof value === "function") return;
  const text = format(value, type);
  if (lastSent.get(name) === text) return;
  lastSent.set(name, text);
  send(["@variable_changed", line, name, text]);
};

exports.format = format;
