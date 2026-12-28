exception Blocked(string);

let names = ["a", "b"];
let pick = n => List.nth(names, n);

Js.log(pick(1));
Js.log(pick(5));
