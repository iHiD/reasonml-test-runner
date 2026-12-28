/* The tracer calls that bin/trace-lines.js adds to the build's copy of Main.re. */
[@bs.module "./WorldsTrace.js"] external line: int => unit = "line";
[@bs.module "./WorldsTrace.js"] external changed: (int, string, string, 'a) => unit = "changed";
[@bs.module "./WorldsTrace.js"] external touched: (int, string, string, 'a) => unit = "touched";
