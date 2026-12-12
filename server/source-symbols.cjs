const field = (node, name) => node?.childForFieldName(name);
const line = node => node.startPosition.row + 1;

function walk(node, visit) {
  if (!node) return;
  const pending = [node];
  while (pending.length) {
    const current = pending.pop();
    if (visit(current) === false) continue;
    const children = current.namedChildren;
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

function collectCalls(body, {call, nested, expression}) {
  const calls = [];
  walk(body, node => {
    if (nested.includes(node.type)) return false;
    if (node.type !== call) return;
    const fn = field(node, 'function');
    if (!fn) return;
    calls.push({ref: fn.text, line: line(fn), column: fn.startPosition.column + 1,
      arity: field(node, 'arguments')?.namedChildren.filter(child => child.type !== 'comment').length,
      ...expression(fn)});
  });
  return calls;
}

module.exports = {field, line, walk, collectCalls};
