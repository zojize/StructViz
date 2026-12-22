// Doubly linked list — every node points BOTH ways (prev and next), so the
// pointer graph shows paired arrows between neighbors. Built back-to-front
// with an O(1) tail insert, then walked forward and backward.

function node(value) {
  return { value: value, prev: null, next: null };
}

function insertBack(tail, value) {
  let fresh = node(value);
  if (tail !== null) {
    tail.next = fresh;
    fresh.prev = tail;
  }
  return fresh;
}

let head = insertBack(null, 1);
let tail = head;
tail = insertBack(tail, 2);
tail = insertBack(tail, 3);

let current = head;
while (current !== null) {
  console.log("forward:", current.value);
  current = current.next;
}
current = tail;
while (current !== null) {
  console.log("backward:", current.value);
  current = current.prev;
}
