// Singly linked list — built with a factory function, then traversed.
//
// A JavaScript object is its OWN heap allocation. A property that "holds"
// another object holds a REFERENCE to it (drawn as an arrow), not the object
// inline — so `head` and each `next` field are pointers into the heap. Click a
// card to inspect its fields and see what references it ("Referenced by").

function node(value, next) {
  return { value: value, /** @arrow-position right @arrow-color #4ade80 @arrow-style horizontal */ next: next };
}

// Build  1 -> 2 -> 3 -> null.  Arguments evaluate inner-first, so the tail
// (value 3) is allocated before the head (value 1).
let head = node(1, node(2, node(3, null)));

// Walk the list from head to tail, printing each value.
let current = head;
while (current !== null) {
  console.log("value:", current.value);
  current = current.next;
}

console.log("done");
