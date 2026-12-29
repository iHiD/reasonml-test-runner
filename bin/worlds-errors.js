// Sends an exception that nothing catches to the caller, as @error_raised and one
// @error_frame_added for each frame in Main.re, innermost first. bin/run-program.sh
// loads this file before the program with `node --require`, and keeps the calls
// pipe open as file descriptor 9.
//
// BuckleScript throws a ReasonML exception as an object such as
// {RE_EXN_ID: "Main.Boom/3", _1: "bad", _2: 3}, with a JavaScript Error in its Error
// field for the stack. It writes no source maps, so a frame's line is found from the
// tracer calls that bin/trace-lines.js puts before each statement, when the build
// added them: `WorldsTrace.line(8);` above a line of Main.bs.js means that line ran
// as part of line 8 of Main.re. Without them, the error has no line and no frames.
const fs = require("fs");
const path = require("path");
const util = require("util");

const out = process.env.INTEROP_CALLS ? 9 : null;
Error.stackTraceLimit = 50;

const escape = (text) => String(text).replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");
const send = (fields) => fs.writeSync(out, fields.map(escape).join("\t") + "\n");

// The line of Main.re that each line of Main.bs.js belongs to.
function lineMap(compiled) {
  const map = [];
  let current = 0;
  fs.readFileSync(compiled, "utf8")
    .split("\n")
    .forEach((text, index) => {
      const m = text.match(/\bWorldsTrace\.line\((\d+)\)/);
      if (m) current = Number(m[1]);
      map[index + 1] = current;
    });
  return map;
}

function show(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === undefined) return "None";
  return util.inspect(value, { depth: 3, breakLength: Infinity });
}

// The exception's name and message, as ReasonML would write them.
function describe(error) {
  if (error && typeof error === "object" && "RE_EXN_ID" in error) {
    const name = String(error.RE_EXN_ID).replace(/^Main\./, "").replace(/\/\d+$/, "");
    const args = Object.keys(error).filter((k) => /^_\d+$/.test(k)).map((k) => error[k]);
    if (["Failure", "Invalid_argument", "Sys_error"].includes(name) && typeof args[0] === "string") {
      return { name, message: args[0] };
    }
    return { name, message: args.length ? `${name}(${args.map(show).join(", ")})` : "" };
  }
  if (error instanceof Error) return { name: error.name, message: error.message };
  return { name: "", message: show(error) };
}

process.on("uncaughtException", (error) => {
  process.stderr.write(`Uncaught ${util.inspect(error)}\n`);
  if (out === null) process.exit(1);

  const { name, message } = describe(error);
  const stack = (error && error.Error instanceof Error ? error.Error : error instanceof Error ? error : {}).stack || "";
  const compiled = path.resolve(process.argv[1]);
  const frames = [];
  try {
    const map = lineMap(compiled);
    for (const frame of stack.split("\n").slice(1)) {
      const m = frame.match(/^\s*at (?:(.*?) \()?(.*):(\d+):\d+\)?$/);
      if (!m || path.resolve(m[2]) !== compiled || !map[Number(m[3])]) continue;
      const fn = (m[1] || "").replace(/^Object\.<anonymous>$|^<anonymous>$/, "").replace(/^\$\$/, "").replace(/\$\d+$/, "");
      frames.push({ line: map[Number(m[3])], fn });
    }
  } catch {}

  const line = frames.length ? frames[0].line : "";
  const raw = name ? `${name}${message ? `: ${message}` : ""}` : util.inspect(error);
  try {
    send(["@error_raised", "runtime", line, name, message, ...(line ? ["file", "Main.re"] : []), "raw", raw]);
    for (const frame of frames) send(["@error_frame_added", frame.line, "Main.re", frame.fn]);
  } catch {}
  process.exit(1);
});
