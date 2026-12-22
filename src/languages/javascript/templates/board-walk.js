// A grid of OBJECTS: every cell is its own {ch, visited} object, rendered
// inline in the grid. Walk a path across the board and mark each visited
// cell — watch the fields flip inside the grid.

function cell(ch) {
  return { ch: ch, visited: false };
}

function mark(board, r, c) {
  let row = board[r];
  let spot = row[c];
  spot.visited = true;
  console.log("visit:", r, c);
}

/** @viz-layout grid */
let board = [
  [cell("."), cell("."), cell("#")],
  [cell("#"), cell("."), cell(".")],
  [cell("."), cell("."), cell(".")],
];

mark(board, 0, 0);
mark(board, 0, 1);
mark(board, 1, 1);
mark(board, 2, 1);
mark(board, 2, 2);

// Print the final board: each cell's row, column, and visited flag.
// (This also captures the outcome in the program's output.)
for (let r = 0; r < board.length; r = r + 1) {
  let row = board[r];
  for (let c = 0; c < row.length; c = c + 1) {
    let spot = row[c];
    console.log("cell:", r, c, spot.visited);
  }
}
console.log("done");
