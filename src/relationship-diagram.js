import {t} from './i18n.js';
import {relationshipNeighbors,relationshipView} from './relationships.js';

export function drawRelationshipDiagram(host, building, city, onSelect) {
  const section=document.createElement('section');section.className='relationship-diagram';
  const heading=document.createElement('h3');heading.textContent=t('Dependency map');section.append(heading);
  const legend=document.createElement('p');legend.className='relationship-legend';
  for(const [role,label] of [['incoming','Incoming'],['outgoing','Outgoing'],['both','Both directions']]){
    const item=document.createElement('span');item.className=role;item.textContent=t(label);legend.append(item);
  }
  section.append(legend);
  const modern=city.model.meta.schemaVersion>=3;
  const views=document.createElement('div');views.className='query-actions relationship-views';
  const viewButtons=new Map();
  const fileLabel=['c','cpp'].includes(building.language)?'Include graph':'File graph';
  let view=modern?(city.relationshipView||'dependencies'):'all',group=building.kind==='module';
  if(modern){
    for(const [key,label] of [['files',fileLabel],['dependencies','Dependency graph']]){
      const button=document.createElement('button');button.type='button';button.className='mini-btn';button.textContent=t(label);
      button.onclick=()=>{view=key;city.relationshipView=key;limit=6;draw();};
      viewButtons.set(key,button);views.append(button);
    }
    section.append(views);
  }
  const scope=document.createElement('button');scope.type='button';scope.className='mini-btn';
  scope.onclick=()=>{group=!group;limit=6;draw();};
  if(modern&&building.kind==='module')section.append(scope);
  const note=document.createElement('p');note.className='muted-note';section.append(note);
  const canvas=document.createElement('div');section.append(canvas);
  const choices=document.createElement('div');section.append(choices);
  const selfNote=document.createElement('p');selfNote.className='muted-note';section.append(selfNote);
  let limit=6;
  const actions=document.createElement('div');actions.className='relationship-actions query-actions';
  const more=document.createElement('button');more.type='button';more.className='mini-btn';
  const less=document.createElement('button');less.type='button';less.className='mini-btn';less.textContent=t('Show less');
  const ns='http://www.w3.org/2000/svg';
  const element=(tag,attrs={})=>{const n=document.createElementNS(ns,tag);for(const [key,value]of Object.entries(attrs))n.setAttribute(key,value);return n;};
  const draw=()=>{
    canvas.replaceChildren();choices.replaceChildren();
    const grouped=modern&&view==='dependencies'&&group;
    const {focus,edges,nodes}=relationshipView(city.model,building,view,grouped);
    for(const [key,button] of viewButtons)button.setAttribute('aria-pressed',String(key===view));
    scope.hidden=view!=='dependencies';scope.textContent=t(grouped?'Show selected module':'Group by district');
    const neighbors=relationshipNeighbors(edges,focus.id);
    const ordered=side=>[...neighbors].filter(([,edge])=>edge[side]).sort((a,b)=>b[1][side]-a[1][side]||a[0].localeCompare(b[0]));
    const incoming=ordered('incoming'),outgoing=ordered('outgoing');
    const self=edges.filter(edge=>edge.a===focus.id&&edge.b===focus.id);
    selfNote.hidden=!self.length;selfNote.textContent=t('Self connections: {n}',{n:self.length});
    note.textContent=t(neighbors.size?'Select a node to explore its connections.':'No connection was identified in the project analysis. This does not prove independence.');
    const rows=Math.max(1,Math.min(limit,Math.max(incoming.length,outgoing.length))),height=rows*46+30,cy=height/2;
    const svg=element('svg',{viewBox:`0 0 330 ${height}`,role:'group','aria-label':t('Dependency map'),dir:'ltr'});
    const defs=element('defs');
    for(const role of ['incoming','outgoing']){const marker=element('marker',{id:`dependency-arrow-${role}`,viewBox:'0 0 10 10',refX:9,refY:5,markerWidth:5,markerHeight:5,orient:'auto-start-reverse'});marker.append(element('path',{d:'M 0 0 L 10 5 L 0 10 z',class:role}));defs.append(marker);}
    svg.append(defs);
    const node=(id,x,y,role)=>{
      const b=nodes.get(id);if(!b)return;
      const label=grouped&&id===focus.id?(city.model.districts.find(d=>d.id===b.district)?.name||b.district):b.name;
      const g=element('g',{class:`dependency-node ${role}`,role:'button',tabindex:'0','aria-label':label,'data-building':id});
      const title=element('title');title.textContent=b.file?`${label} · ${b.file}`:label;
      const rect=element('rect',{x:x-48,y:y-15,width:96,height:30,rx:6});
      const text=element('text',{x,y:y+4,'text-anchor':'middle'});text.textContent=label.length>12?label.slice(0,11)+'…':label;
      const open=()=>{
        if(grouped&&id===focus.id){scope.click();scope.focus();return;}
        if(!b.choices){onSelect(b);return;}
        choices.replaceChildren();
        const heading=document.createElement('p');heading.className='details-section';heading.textContent=b.name;choices.append(heading);
        for(const candidate of b.choices.values()){
          const button=document.createElement('button');button.type='button';button.className='member-row';
          button.textContent=candidate.name;button.title=candidate.file;button.onclick=()=>onSelect(candidate);choices.append(button);
        }
        choices.querySelector('button')?.focus();
      };
      g.append(title,rect,text);g.onclick=open;g.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open();}};svg.append(g);
    };
    for(const [side,list]of [['incoming',incoming],['outgoing',outgoing]]){
      list.slice(0,limit).forEach(([id,edge],i)=>{
        const y=30+i*46,x=side==='incoming'?50:280;
        const d=side==='incoming'?`M 98 ${y} C 109 ${y}, 109 ${cy}, 117 ${cy}`:`M 213 ${cy} C 221 ${cy}, 221 ${y}, 232 ${y}`;
        const path=element('path',{d,class:`dependency-edge ${side}`,'marker-end':`url(#dependency-arrow-${side})`});
        const kinds=new Set(edges.filter(r=>side==='incoming'?r.a===id&&r.b===focus.id:r.a===focus.id&&r.b===id).map(r=>r.kind).filter(Boolean));
        const title=element('title');title.textContent=[`${t(side==='incoming'?'Incoming':'Outgoing')} × ${edge[side]}`,...[...kinds].map(kind=>t(kind))].join(' · ');path.append(title);svg.append(path);
        node(id,x,y,edge.incoming&&edge.outgoing?'both':side);
      });
    }
    node(focus.id,165,cy,'selected');canvas.append(svg);
    const remaining=Math.max(0,incoming.length-limit)+Math.max(0,outgoing.length-limit);
    more.hidden=!remaining;more.textContent=t('Show more ({n} remaining)',{n:remaining});
    less.hidden=limit<=6;
  };
  more.onclick=()=>{limit+=6;draw();};
  less.onclick=()=>{limit=Math.max(6,limit-6);draw();};
  actions.append(more,less);
  section.append(actions);
  draw();host.prepend(section);
}
