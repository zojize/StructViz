// Binary search tree insert — recursive descent. Smaller values go left,
// larger go right; the recursion returns the (possibly new) subtree root so
// parents re-link on the way back up. Watch caller frames stack up (dimmed)
// and unwind.

function node(value) {
  return { value: value, left: null, right: null };
}

function insert(root, value) {
  if (root === null) {
    return node(value);
  }
  if (value < root.value) {
    root.left = insert(root.left, value);
  } else {
    root.right = insert(root.right, value);
  }
  return root;
}

let root = null;
root = insert(root, 5);
root = insert(root, 3);
root = insert(root, 8);
root = insert(root, 1);
root = insert(root, 4);
console.log("root:", root.value);
