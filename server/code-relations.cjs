const cpp = lang => lang === 'cpp' || lang === 'c';
const family = lang => cpp(lang) ? 'c-family' : lang;
const scopeNames = (name, scope, separator) => {
  if (name.startsWith(separator)) return [name.slice(separator.length)];
  const parts = scope ? scope.split(separator) : [], names = [];
  while (parts.length) { names.push([...parts, name].join(separator)); parts.pop(); }
  return [...names, name];
};

function codeRelations(files, includeFiles, modules) {
  const functions = new Map(), types = new Map(), output = [], calls = [], definitions = [];
  const byFile = new Map(files.map(file => [file.file, file]));
  const key = (file, name) => `${family(file.lang)}:${name}`;
  const add = (index, k, value) => {
    if (!index.has(k)) index.set(k, []);
    index.get(k).push(value);
  };
  for (const file of files) {
    for (const fn of file.functions || []) {
      fn.file = file;
      fn.endpoint = {building: fn.owner.id, member: fn.owner.members.indexOf(fn.member)};
      add(functions, key(file, fn.name), fn);
    }
    for (const owner of file.buildings) if (owner.kind === 'class') add(types, key(file, owner.name), {owner, file});
  }

  const visibleFiles = new Map();
  function visible(file) {
    if (visibleFiles.has(file.file)) return visibleFiles.get(file.file);
    const seen = new Set([file.file]), pending = [file.file];
    while (pending.length) for (const included of includeFiles.get(pending.pop()) || []) {
      if (!seen.has(included)) { seen.add(included); pending.push(included); }
    }
    visibleFiles.set(file.file, seen);
    return seen;
  }
  function findBinding(file, name, exported = false) {
    const matches = file.importBindings?.filter(binding => binding.local === name && (!exported || binding.exported)) || [];
    return matches.length === 1 ? matches[0] : null;
  }
  function followRustExports(targets, name, visited = new Set()) {
    const target = targets.length === 1 && targets[0];
    if (!target || visited.has(target) || visited.size >= 16) return {files: targets, name};
    visited.add(target);
    const file = byFile.get(target), binding = findBinding(file, name, true);
    if (!binding?.symbol) return {files: targets, name};
    const paths = modules.resolve(file, binding.ref);
    return paths.length ? followRustExports(paths, binding.symbol, visited) : {files: targets, name};
  }
  function imported(file, name) {
    const separator = file.lang === 'rust' ? '::' : '.';
    const parts = name.split(separator);
    // Rust crates can re-export another crate under a public module name.
    if (file.lang === 'rust' && parts.length > 1) {
      let ref = parts.slice(0, -1).join('::');
      const direct = modules.resolve(file, ref);
      if (direct.length) return followRustExports(direct, parts.at(-1));
      const alias = findBinding(file, parts[0]);
      if (alias) {
        ref = [alias.fallback || alias.ref, ...parts.slice(1, -1)].join('::');
        const targets = modules.resolve(file, ref);
        if (targets.length) return followRustExports(targets, parts.at(-1));
      }
      const crateRoot = modules.resolve(file, parts[0]);
      if (crateRoot.length === 1 && parts.length === 3) {
        const reexport = findBinding(byFile.get(crateRoot[0]), parts[1], true);
        const targets = reexport && modules.resolve(file, reexport.fallback || reexport.ref);
        if (targets?.length) return followRustExports(targets, parts[2]);
      }
    }
    if (parts.length > 1) {
      const qualified = parts.slice(0, -1).join(separator);
      const binding = findBinding(file, qualified);
      if (!binding) return null;
      const targets = modules.resolve(file, binding.fallback || binding.ref);
      return targets.length ? {files: targets, name: parts.at(-1)} : null;
    }
    const binding = findBinding(file, name);
    if (!binding?.symbol) return null;
    const targets = modules.resolve(file, binding.ref);
    return targets.length ? (file.lang === 'rust' ? followRustExports(targets, binding.symbol) : {files: targets, name: binding.symbol}) : null;
  }

  const select = (index, file, name, local, predicate) => {
    const external = imported(file, name);
    if (external) return (index.get(key(file, external.name)) || []).filter(symbol => external.files.includes(symbol.file.file) && predicate(symbol));
    return (index.get(key(file, name)) || []).filter(symbol => local(symbol.file) && predicate(symbol));
  };
  const sameModule = file => candidate => file.lang === 'go' ? modules.packageOf(file) === modules.packageOf(candidate) : candidate === file;
  const only = matches => matches.length === 1 ? matches[0] : null;

  function cDefinition(fn) {
    if (fn.definition) return fn;
    if (fn.local) return null;
    return only((functions.get(key(fn.file, fn.name)) || []).filter(candidate => candidate.definition && !candidate.local && candidate.signature === fn.signature));
  }

  const declaredOwners = new Map();
  for (const file of files) for (const fn of file.functions || []) {
    if (!cpp(file.lang) || fn.definition) continue;
    const implementation = cDefinition(fn);
    if (!implementation) continue;
    definitions.push({member: fn.member, target: implementation.endpoint});
    if (fn.owner.kind === 'class') {
      const previous = declaredOwners.get(implementation);
      declaredOwners.set(implementation, previous === undefined || previous === fn.owner ? fn.owner : null);
    }
  }

  function resolveCppCall(file, fn, call) {
    let names = scopeNames(call.name, fn.name.split('::').slice(0, -1).join('::'), '::');
    if (call.self) names = names.slice(0, 1);
    if (call.receiverType) names = scopeNames(`${call.receiverType}::${call.name}`, fn.name.split('::').slice(0, -1).join('::'), '::');
    for (const name of names) {
      const matches = (functions.get(key(file, name)) || []).filter(candidate => visible(file).has(candidate.file.file) && (!candidate.local || candidate.file === file));
      if (!matches.length) continue;
      const eligible = matches.filter(candidate => call.arity >= candidate.minArity && call.arity <= candidate.maxArity);
      const signatures = new Set(eligible.map(candidate => candidate.signature));
      if (signatures.size !== 1) return null;
      const bodies = new Set(eligible.map(cDefinition).filter(Boolean));
      return bodies.size === 1 ? [...bodies][0] : null;
    }
    return null;
  }

  function resolveCall(file, fn, call) {
    if (!call.name) return null;
    if (cpp(file.lang)) return resolveCppCall(file, fn, call);
    const separator = file.lang === 'rust' ? '::' : '.';
    if (call.qualifier) return only(select(functions, file, `${call.qualifier}${separator}${call.name}`, () => false, candidate => candidate.definition));
    if (call.self || call.receiverType) {
      const type = call.self ? fn.scope : call.receiverType;
      if (!type) return null;
      const external = imported(file, type);
      const name = `${external?.name || type}${separator}${call.name}`;
      const local = sameModule(file);
      return only((functions.get(key(file, name)) || []).filter(candidate => candidate.definition &&
        (external ? external.files.includes(candidate.file.file) : local(candidate.file))));
    }
    const name = file.lang === 'rust' && /^(Self|self)::/.test(call.name) && fn.scope && call.name.startsWith('Self::') ? fn.scope + call.name.slice(4) : call.name;
    return only(select(functions, file, name, sameModule(file), candidate => candidate.definition));
  }

  for (const file of files) {
    for (const ref of file.typeReferences || []) {
      let target;
      if (cpp(file.lang)) {
        const scope = ref.kind === 'inherits' ? ref.owner.name.split('::').slice(0, -1).join('::') : ref.owner.name;
        for (const name of scopeNames(ref.name, scope, '::')) {
          const matches = (types.get(key(file, name)) || []).filter(type => visible(file).has(type.file.file));
          if (matches.length) { target = only(matches); break; }
        }
      } else {
        target = only(select(types, file, ref.name, sameModule(file), () => true));
      }
      if (target && target.owner !== ref.owner) output.push({a: ref.owner.id, b: target.owner.id, kind: ref.kind, weight: 1,
        confidence: 'medium', evidence: [{file: file.file, line: ref.line, symbol: ref.name}]});
    }
    for (const fn of file.functions || []) {
      let unresolved = 0;
      const owner = declaredOwners.get(fn) || fn.owner;
      for (const call of fn.calls) {
        const target = resolveCall(file, fn, call);
        if (!target && unresolved++ >= 20) continue;
        calls.push({from: fn.endpoint, to: target?.endpoint || null, file: file.file, line: call.line, column: call.column, ref: call.ref});
        const targetOwner = target && (declaredOwners.get(target) || target.owner);
        if (targetOwner && targetOwner !== owner) output.push({a: owner.id, b: targetOwner.id, kind: 'call', weight: 1, confidence: 'medium',
          evidence: [{file: file.file, line: call.line, symbol: call.ref}]});
      }
      if (unresolved > 20) fn.member.omittedCalls = unresolved - 20;
    }
  }
  return {roads: output, calls, definitions};
}

module.exports = {codeRelations};
