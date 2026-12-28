/* Gives a print the line of Main.re that names it. bin/trace-prints.js puts
   this around each one, as in `WorldsStdout.at(7, print_endline)`. */
[@bs.module "./WorldsStdout.js"] external at: (int, 'a) => 'a = "at";
