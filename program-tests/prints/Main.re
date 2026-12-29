open Maze;

let names = ["a", "b"];
let double = n => {
  print_string("doubling ");
  n * 2;
};
print_endline(string_of_int(double(2)));
move();
List.iter(print_endline, names);
Printf.printf("%d %s\n", 3, "c");
Js.log2("x", 1);
