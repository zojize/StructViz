// Binary search tree lookup — at every node, one comparison discards half
// the remaining tree. The visit log shows the path 5 -> 3 -> 4.

function node(value, left, right) {
  return { value: value, left: left, right: right };
}

// Built leaves-first: arguments evaluate before the enclosing call.
let root = node(5,
  node(3, node(1, null, null), node(4, null, null)),
  node(8, null, null));

function search(root, target) {
  let current = root;
  while (current !== null) {
    console.log("visit:", current.value);
    if (current.value === target) {
      return current;
    }
    if (target < current.value) {
      current = current.left;
    } else {
      current = current.right;
    }
  }
  return null;
}

let found = search(root, 4);
console.log("found:", found.value);
