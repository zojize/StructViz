// Scopes bind names; objects have identities, not byte addresses.
class Node {
  constructor(value, next, meta) {
    this.value = value;
    this.next = next;
    this.meta = meta;
  }
}

const meta = { label: "shared", count: 2 };
const tail = new Node(7, null, meta);
const head = new Node(7, tail, meta);
const label = "outer";

function inspect(node) {
  let alias = node;
  const label = "inner";
  alias.value = 9;
  alias = node.next;
  alias.next = node;
  {
    const label = "block";
    console.log(label);
  }
  console.log(label);
}

inspect(head);
console.log(label);
console.log(head.value, tail.value);
