// Sends what the program prints to the caller as @stdout_written events on the calls
// pipe, with the line of the print, in place of writing it to stdout.
// bin/run-program.sh loads this file before the program with `node --require`, and
// keeps the calls pipe open as file descriptor 9. Each event is written at once, so
// it reaches the pipe before the next world call, which InteropHost.js writes to the
// same pipe.
const fs = require("fs");

const out = process.env.INTEROP_CALLS ? 9 : null;
const escape = (text) => text.replace(/\\/g, "\\\\").replace(/\t/g, "\\t").replace(/\n/g, "\\n").replace(/\r/g, "\\r");

// The line of the print that is running, set by `at`. A print the build didn't
// wrap is sent with the line the tracer started last, or with no line if the
// program has no tracer.
let current = "";
let tracer = null;
try {
  tracer = require("./WorldsTrace.js");
} catch {}
const lineNow = () => (current !== "" ? current : tracer ? tracer.currentLine() : "");

// Printf.printf writes each piece of its format separately, so what a wrapped print
// writes is kept until it returns and sent as one event.
let depth = 0;
let pending = "";
let pendingLine = "";

const send = (line, text) => fs.writeSync(out, `@stdout_written\t${line}\t${escape(text)}\n`);

function flush() {
  if (pending !== "") send(pendingLine, pending);
  pending = "";
}

// The compiled code reads a function's `length` to learn how many arguments it
// takes, so the wrapper keeps the length of the function it wraps. Printf.printf
// returns a function that does the printing, so that function is wrapped too.
exports.at = (line, f) => {
  if (typeof f !== "function") return f;
  const wrapper = function (...args) {
    const previous = current;
    current = line;
    depth++;
    try {
      const result = f.apply(this, args);
      return typeof result === "function" ? exports.at(line, result) : result;
    } finally {
      current = previous;
      depth--;
      if (depth === 0 && out !== null) flush();
    }
  };
  return Object.defineProperty(wrapper, "length", { value: f.length });
};

// console.log, print_string and Printf.printf all write through process.stdout.write.
if (out !== null) {
  process.stdout.write = (chunk, encoding, callback) => {
    const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString(typeof encoding === "string" ? encoding : "utf8");
    if (text !== "" && depth > 0) {
      if (pending !== "" && pendingLine !== current) flush();
      pending += text;
      pendingLine = current;
    } else if (text !== "") {
      send(lineNow(), text);
    }
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") process.nextTick(done);
    return true;
  };
  process.on("exit", flush);
}
