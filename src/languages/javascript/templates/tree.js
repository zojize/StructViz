// Binary tree — built by hand, then walked in-order with recursion.
//
// Each node is a heap object with `left` / `right` REFERENCE fields (or null).
// The recursive walk pushes a new call frame per node — step through it and
// watch the frames stack up (each `t` param is its own card) and unwind.

function leaf(value) {
  return { value: value, left: null, right: null };
}

// Build this tree:
//        4
//       / \
//      2   6
//     / \
//    1   3
let root = leaf(4);
root.left = leaf(2);
root.right = leaf(6);
root.left.left = leaf(1);
root.left.right = leaf(3);

// In-order traversal: left subtree, node, right subtree. For this tree that
// visits the values in sorted order: 1 2 3 4 6.
function inorder(t) {
  if (t === null) {
    return;
  }
  inorder(t.left);
  console.log("visit:", t.value);
  inorder(t.right);
}

inorder(root);
