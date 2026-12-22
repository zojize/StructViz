// Insert at the BACK of a singly linked list — the O(n) end.
//
// Unlike insert-front, reaching the tail means walking the whole chain:
// watch `current` hop card to card before the new node is linked in.

function node(value, next) {
  return { value: value, next: next };
}

function insertBack(head, value) {
  let fresh = node(value, null);
  if (head === null) {
    return fresh;
  }
  let current = head;
  while (current.next !== null) {
    current = current.next;
  }
  current.next = fresh;
  return head;
}

let head = null;
head = insertBack(head, 1);
head = insertBack(head, 2);
head = insertBack(head, 3);

let current = head;
while (current !== null) {
  console.log(current.value);
  current = current.next;
}
