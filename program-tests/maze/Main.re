open Maze;

move();
if (canMove()) {
  turnLeft();
} else {
  turnRight();
};

Js.log("finished");
exit(3);
