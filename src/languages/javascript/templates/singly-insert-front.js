// Insert at the FRONT of a singly linked list — the O(1) end.
//
// Each insertFront call allocates one node whose `next` captures the current
// head, then `head` re-points at the new node. Step through and watch the
// newest card become the entry point while the old chain hangs off it.

function node(value, next) {
  return { value: value, next: next };
}

function insertFront(head, value) {
  return node(value, head);
}

let head = null;
head = insertFront(head, 3);
head = insertFront(head, 2);
head = insertFront(head, 1);

// The list now reads 1 -> 2 -> 3: last inserted, first visited.
let current = head;
while (current !== null) {
  console.log(current.value);
  current = current.next;
}
