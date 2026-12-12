const {field, line, walk, collectCalls} = require('./source-symbols.cjs');

const syntax = {
  python: {call: 'call', nested: ['function_definition', 'class_definition', 'lambda']},
  go: {call: 'call_expression', nested: ['func_literal']},
  rust: {call: 'call_expression', nested: ['function_item', 'closure_expression', 'impl_item']},
};

function readImports(root, lang) {
  const bindings = [];
  const add = (node, ref, local, symbol, fallback) => bindings.push({ref, local, symbol, fallback, line: line(node)});
  walk(root, node => {
    if (lang === 'go' && node.type === 'import_spec') {
      const ref = field(node, 'path')?.text.slice(1, -1);
      if (ref) add(node, ref, field(node, 'name')?.text || ref.split('/').at(-1));
    }
    if (lang === 'python' && ['import_statement', 'import_from_statement'].includes(node.type)) {
      const module = field(node, 'module_name');
      let global = true;
      for (let parent = node.parent; parent; parent = parent.parent) if (syntax.python.nested.includes(parent.type)) { global = false; break; }
      for (const item of node.namedChildren.filter(child => child.id !== module?.id)) {
        if (module && item.type === 'wildcard_import') { add(item, module.text, null); continue; }
        const name = field(item, 'name')?.text || item.text;
        if (!/^[\w.]+$/.test(name)) continue;
        const alias = field(item, 'alias')?.text;
        if (module) {
          const suffix = module.text.endsWith('.') ? name : `.${name}`;
          add(item, module.text, global ? alias || name : null, name, module.text + suffix);
        } else {
          add(item, name, global ? alias || name : null, null);
        }
      }
      return false;
    }
    if (lang === 'rust' && node.parent?.type === 'source_file') {
      if (node.type === 'use_declaration') {
        const exported = node.namedChildren.some(child => child.type === 'visibility_modifier' && child.text === 'pub');
        rustUse(field(node, 'argument'), '', (...args) => { add(...args); bindings.at(-1).exported = exported; });
      }
      if (node.type === 'mod_item' && !field(node, 'body')) {
        const name = field(node, 'name')?.text;
        if (name) add(node, `self::${name}`, name);
      }
    }
  });
  return bindings;
}

function rustUse(node, prefix, add) {
  if (!node) return;
  if (node.type === 'scoped_use_list') {
    const path = field(node, 'path')?.text;
    rustUse(field(node, 'list'), [prefix, path].filter(Boolean).join('::'), add);
    return;
  }
  if (node.type === 'use_list') {
    for (const child of node.namedChildren) rustUse(child, prefix, add);
    return;
  }
  if (node.type === 'use_wildcard') return;
  const path = node.type === 'use_as_clause' ? field(node, 'path')?.text : node.text;
  if (!path) return;
  const qualified = path === 'self' ? prefix : [prefix, path].filter(Boolean).join('::');
  const parts = qualified.split('::'), symbol = parts.pop();
  if (!symbol) return;
  add(node, parts.join('::') || qualified, field(node, 'alias')?.text || symbol, parts.length ? symbol : null, qualified);
}

function simpleType(node) {
  if (!node) return null;
  if (['identifier', 'type_identifier', 'qualified_type', 'scoped_type_identifier', 'attribute'].includes(node.type)) return node.text;
  return simpleType(field(node, 'type') || node.namedChildren.find(child => child.type !== 'mutable_specifier'));
}

function readFunction(node, member, owner, lang) {
  const locals = new Map();
  const params = field(node, 'parameters');
  for (const param of params?.namedChildren || []) {
    const type = simpleType(field(param, 'type'));
    const name = field(param, 'name') || field(param, 'pattern') || param.namedChildren.find(child => child.type === 'identifier') || param;
    if (name.type === 'identifier') locals.set(name.text, type);
    if (param.type === 'self_parameter') locals.set('self', null);
    if (lang === 'go') for (const child of param.namedChildren) if (child.type === 'identifier' && child.id !== name.id) locals.set(child.text, type);
  }
  const receiver = field(node, 'receiver')?.namedChildren[0];
  const receiverName = field(receiver, 'name')?.text;
  const receiverType = simpleType(field(receiver, 'type'));
  const nodeOwner = node.parent?.parent;
  const impl = lang === 'rust' && nodeOwner?.type === 'impl_item' ? simpleType(field(nodeOwner, 'type')) : null;
  const hasSelf = lang === 'python' && owner?.kind === 'class' && params?.namedChildren[0]?.type === 'identifier';
  const self = hasSelf ? params.namedChildren[0].text : receiverName || (locals.has('self') ? 'self' : null);
  const body = field(node, 'body');
  walk(body, child => {
    if (syntax[lang].nested.includes(child.type)) return false;
    if (lang === 'python' && ['import_statement', 'import_from_statement'].includes(child.type)) {
      const module = field(child, 'module_name');
      for (const name of child.namedChildren.filter(item => item.id !== module?.id)) {
        const local = field(name, 'alias')?.text || name.text.split('.')[0];
        locals.set(local, null);
      }
      return false;
    }
    const targets = lang === 'python' && ['assignment', 'for_statement'].includes(child.type) ? field(child, 'left') :
      lang === 'go' && child.type === 'short_var_declaration' ? field(child, 'left') :
      lang === 'go' && child.type === 'var_spec' ? field(child, 'name') :
      lang === 'rust' && child.type === 'let_declaration' ? field(child, 'pattern') : null;
    if (targets) walk(targets, target => {
      if (['attribute', 'field_expression', 'selector_expression', 'subscript'].includes(target.type)) return false;
      if (target.type === 'identifier') locals.set(target.text, simpleType(field(child, 'type')));
    });
  });
  const expression = fn => {
    if (fn.type === 'identifier') return locals.has(fn.text) ? {} : {name: fn.text};
    if (lang === 'rust' && fn.type === 'scoped_identifier') return {name: fn.text};
    if (lang === 'rust' && fn.type === 'generic_function') return expression(field(fn, 'function'));
    const access = {python: ['attribute', 'object', 'attribute'], go: ['selector_expression', 'operand', 'field'], rust: ['field_expression', 'value', 'field']}[lang];
    if (fn.type !== access[0]) return {};
    const receiver = field(fn, access[1])?.text, name = field(fn, access[2])?.text;
    if (self && receiver === self) return {name, self: true};
    if (locals.has(receiver)) return locals.get(receiver) ? {name, receiverType: locals.get(receiver)} : {};
    return {name, qualifier: receiver};
  };
  const type = receiverType || impl || (owner?.kind === 'class' ? owner.name : null);
  const name = type ? `${type}${lang === 'rust' ? '::' : '.'}${member.name}` : member.name;
  return {owner, member, name, scope: type, definition: !!body, calls: collectCalls(body, {...syntax[lang], expression})};
}

function readTypeReferences(node, owner, lang) {
  if (lang === 'python') {
    return (field(node, 'superclasses')?.namedChildren || []).flatMap(base => {
      const name = simpleType(base);
      return name && ['identifier', 'attribute', 'subscript'].includes(base.type) ? [{owner, name, kind: 'inherits', line: line(base)}] : [];
    });
  }
  const refs = [];
  walk(field(node, 'type'), child => {
    if (child.type !== 'field_declaration') return;
    const type = field(child, 'type'), name = simpleType(type);
    if (name) refs.push({owner, name, kind: 'uses', line: line(type)});
  });
  return refs;
}

module.exports = {syntax, readImports, readFunction, readTypeReferences};
