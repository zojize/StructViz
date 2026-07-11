// Bubble sort — adjacent swaps ripple the largest value to the end of the
// array on every outer pass. Watch the array card reorder in place.

let arr = [5, 1, 4, 2, 8];

let n = arr.length;
for (let i = 0; i < n - 1; i = i + 1) {
  for (let j = 0; j < n - 1 - i; j = j + 1) {
    if (arr[j] > arr[j + 1]) {
      let tmp = arr[j];
      arr[j] = arr[j + 1];
      arr[j + 1] = tmp;
    }
  }
}

for (let i = 0; i < arr.length; i = i + 1) {
  console.log(arr[i]);
}
