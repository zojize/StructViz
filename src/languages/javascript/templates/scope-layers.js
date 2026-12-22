// Step through nested scopes, calls, shared references, and object escape.
const shared = { count: 0 };
let result = null;
function stamp(obj) {
  obj.count = obj.count + 1;
}
function inspect(obj) {
  let alias = obj;
  alias.count = 1;
  {
    const alias = { note: "saved" };
    stamp(obj);
    result = alias;
  }
  return obj;
}
{
  const marker = "module";
  inspect(shared);
}
console.log(shared.count);
