// Delete a node from the middle of a singly linked list.
//
// Deletion is just re-linking: `prev.next` skips over the doomed node. The
// moment nothing references it, the tracing GC collects it — watch the
// orphaned card disappear on the next step.

function node(value, next) {
  return { value: value, next: next };
}

let head = node(1, node(2, node(3, null)));

let prev = head;
let current = head.next;
while (current !== null) {
  if (current.value === 2) {
    prev.next = current.next;
    break;
  }
  prev = current;
  current = current.next;
}
current = null;

let walk = head;
while (walk !== null) {
  console.log(walk.value);
  walk = walk.next;
}
