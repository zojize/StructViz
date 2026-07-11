// A 2D matrix in JavaScript is an array of REFERENCES to row arrays — but
// with @viz-layout grid, the visualizer folds the single-owner rows into one
// grid card. Sum every cell by walking rows then columns.

/** @viz-layout grid */
let m = [
  [1, 2, 3],
  [4, 5, 6],
];

let sum = 0;
for (let i = 0; i < m.length; i = i + 1) {
  let row = m[i];
  for (let j = 0; j < row.length; j = j + 1) {
    sum = sum + row[j];
  }
}
console.log("sum:", sum);
