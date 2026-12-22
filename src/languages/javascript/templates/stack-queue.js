// A stack and a queue, both on plain arrays. The stack uses push/pop (both
// ends at the BACK); the queue pushes at the back and dequeues by advancing
// a head index — the subset has no shift(), and this is O(1) anyway.

let stack = [];
stack.push(1);
stack.push(2);
stack.push(3);
while (stack.length > 0) {
  console.log("pop:", stack.pop());
}

let queue = [];
queue.push(1);
queue.push(2);
queue.push(3);
let head = 0;
while (head < queue.length) {
  console.log("dequeue:", queue[head]);
  head = head + 1;
}
