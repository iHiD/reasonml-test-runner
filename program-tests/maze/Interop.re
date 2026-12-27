/* Sends a call and returns the reply's value. */
[@bs.module "./InteropHost.js"]
external exec: (string, array(string)) => string = "exec";

/* Gives a world function the line of the student's code that names it.
   The build puts this around each one, as in `Interop.at(7, move)`. */
[@bs.module "./InteropHost.js"] external at: (int, 'a) => 'a = "at";
