// Reverse a singly linked list in place with the classic three-pointer walk.
//
// At every step `prev` / `current` / `next` frame the arrow being flipped:
// `current.next` swings from the right neighbor to the left one.

function node(value, next) {
  return { value: value, next: next };
}

let head = node(1, node(2, node(3, null)));

let prev = null;
let current = head;
while (current !== null) {
  let next = current.next;
  current.next = prev;
  prev = current;
  current = next;
}
head = prev;

let walk = head;
while (walk !== null) {
  console.log(walk.value);
  walk = walk.next;
}
