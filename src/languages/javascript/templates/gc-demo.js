// Garbage collection — a tracing collector reclaims CYCLES.
//
// This visualizer runs mark-and-sweep after every step: it marks everything
// reachable from the live variables (the "roots") and sweeps the rest.
//
// The lesson: a reference-COUNTING collector can NOT free a cycle — each object
// in the cycle keeps the other's count above zero forever, so the pair leaks.
// A tracing collector doesn't care about counts, only reachability: once no
// root can reach the cycle, the whole thing is swept at once. Watch both heap
// cards vanish together on the final step.

// Build a two-node cycle:  a.other -> b,  b.other -> a.
let a = { name: "a", other: null };
let b = { name: "b", other: null };
a.other = b;
b.other = a;
console.log("cycle built:", a, b);

// Drop ONE link into the cycle. It is still reachable through `b`, so a
// reference count of each object is still 1 — and nothing is collected.
a = null;
console.log("a = null — still reachable via b, nothing collected");

// Drop the LAST root. Now no variable reaches the cycle. A refcount collector
// would leak it here (counts never hit zero); the tracing collector sweeps
// BOTH objects in a single step.
b = null;
console.log("b = null — cycle unreachable, both objects collected");
