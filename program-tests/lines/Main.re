open Maze;

let walk = steps => {
  let count = ref(0);
  while (count^ < steps) {
    move();
    count := count^ + 1;
  };
  count^;
};

let total = walk(2);
let free = ref(canMove());
free := false;
turnLeft(); turnRight();
print_endline(string_of_int(total));
