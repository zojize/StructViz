// Objects & arrays — nesting, aliasing (write-through), and array push/pop.

// A nested object: `scores` is an array, itself a separate heap allocation the
// object points at.
let person = { name: "Ada", scores: [90, 85] };

// Aliasing: `alias` and `person` reference the SAME object — no copy is made.
// Both cards point at the one heap object, so a write through one alias is
// visible through the other.
let alias = person;
alias.name = "Grace";
console.log("person.name:", person.name); // Grace — written through the alias

// Arrays are heap objects too. push/pop mutate them in place.
let scores = person.scores;
scores.push(100);
console.log("after push:", scores, "length", scores.length); // [90, 85, 100] length 3

let removed = scores.pop();
console.log("popped", removed, "->", scores, "length", scores.length); // 100 -> [90, 85] length 2

console.log("person:", person);
