// Two-sum, brute force: try every pair once (j starts past i, so no pair is
// checked twice). Prints the matching pair of indices.

let arr = [2, 7, 11, 15];
let target = 18;

for (let i = 0; i < arr.length; i = i + 1) {
  for (let j = i + 1; j < arr.length; j = j + 1) {
    if (arr[i] + arr[j] === target) {
      console.log("indices:", i, j);
      console.log("values:", arr[i], arr[j]);
    }
  }
}
console.log("done");
