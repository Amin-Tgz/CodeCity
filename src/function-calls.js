import {t} from './i18n.js';
import {callIndex,relationshipIndex} from './relationships.js';

const el = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
};

export function drawFunctionCalls(host, model, building, position, openSource, rows) {
  const {buildings} = relationshipIndex(model), member = building.members[position];
  const endpoint = member.definition || {building: building.id, member: position};
  const implementation = buildings.get(endpoint.building);
  const definition = implementation.members[endpoint.member];
  const index = rows ? null : callIndex(model);
  const calls = rows?.callees || index.from(endpoint), callers = rows?.callers || index.to(endpoint);

  function source(text, file, line) {
    const button = el('button', text, 'mini-btn');
    button.type = 'button';
    button.title = `${file}:${line}`;
    button.onclick = () => openSource(line, file);
    return button;
  }

  host.replaceChildren(el('h3', member.name));
  host.append(source(t('Open function source'), implementation.file, definition.line));
  function renderSection(label, rows, endpointOf) {
    const section = el('details');
    section.open = true;
    section.append(el('summary', t(label, {n: rows.length})));
    if (!rows.length) section.append(el('p', t('No calls found.'), 'muted-note'));
    const list = el('div'), more = el('button', t('Show more calls'), 'mini-btn');
    more.type = 'button';
    let displayed = 0;
    const next = () => {
      for (const call of rows.slice(displayed, displayed + 20)) {
        const linked = endpointOf(call), other = linked && buildings.get(linked.building);
        const target = other?.members[linked.member];
        const row = el('div', null, 'call-row');
        if (target) row.append(source(`${other.name} · ${target.name}`, other.file, target.line));
        else row.append(el('span', t('Unresolved call: {name}', {name: call.ref}), 'muted-note'));
        row.append(source(`${call.file}:${call.line}`, call.file, call.line));
        list.append(row);
      }
      displayed += 20;
      more.hidden = displayed >= rows.length;
    };
    more.onclick = next;
    section.append(list, more);
    next();
    host.append(section);
  }
  renderSection('Callers ({n})', callers, call => call.from);
  renderSection('Callees ({n})', calls, call => call.to);
  if (definition.omittedCalls) host.append(el('p', t('{n} additional unresolved call sites', {n: definition.omittedCalls}), 'muted-note'));
}
