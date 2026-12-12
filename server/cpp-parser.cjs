const path=require('node:path');
const {field,line,walk,collectCalls}=require('./source-symbols.cjs');
// Mask common declaration annotations, preserving byte positions and source lines.
function maskAnnotations(text) {
  const blank=s=>s.replace(/[^\r\n]/g,' ');
  return text.replace(/\b(?:CV_EXPORTS(?:_W(?:_SIMPLE|_MAP|_AS)?|_AS)?|CV_WRAP(?:_AS)?|CV_PROP(?:_RW)?|CV_OUT|CV_IN_OUT|CV_NODISCARD_STD|CV_NODISCARD|CV_FINAL|CV_OVERRIDE|CV_NOEXCEPT|CV_DEPRECATED)\b(?:\([^\n()]*\))?/g,blank)
    .replace(/\b(class|struct)\s+([A-Z][A-Z0-9_]*(?:_API|_EXPORT|_EXPORTS))(?=\s+\w)/g,(s,kind)=>kind+blank(s.slice(kind.length)));
}
function parse(file,text,lang,parser) {
  const masked=maskAnnotations(text),tree=parser.parse(masked),root=tree.rootNode;
  const buildings=[],classRanges=[],moduleMembers=[],includes=[],diagnostics=[],functions=[],typeReferences=[];
  const range=n=>({line:n.startPosition.row+1,end_line:Math.max(n.startPosition.row+1,n.endPosition.row+(n.endPosition.column?1:0))});
  const original=n=>text.slice(n.startIndex,n.endIndex);
  const analysis={parser:'tree-sitter-'+lang,version:'wasms 0.1.13 / runtime 0.20.8',source:'syntax AST',confidence:root.hasError()?'low':masked===text?'high':'medium',diagnostics,
    limitations:['Syntax analysis without preprocessing; conditional branches are all represented.','Static calls and type references are resolved conservatively; runtime dispatch and template instantiations are not evaluated.','Common export/wrapper annotations are masked while preserving source ranges.']};
  const functionNode=n=>{let d=n.childForFieldName('declarator');while(d){if(d.type==='function_declarator')return d;d=d.childForFieldName('declarator');}return null;};
  const member=(n,kind,label)=>{const r=range(n);let complexity=1;
    if(kind==='method')walk(n,c=>{if(['if_statement','for_statement','for_range_loop','while_statement','do_statement','case_statement','catch_clause','conditional_expression'].includes(c.type))complexity++;});
    return {name:label,kind,...r,loc:r.end_line-r.line+1,...(kind==='method'?{complexity}:{})};};
  const pending=[];
  const enqueue=(children,owner,prefix)=>{for(let i=children.length-1;i>=0;i--)pending.push([children[i],owner,prefix]);};
  function visit(n,owner=null,prefix='') {
    if(n.type==='ERROR'||n.isMissing()){if(diagnostics.length<100)diagnostics.push({line:range(n).line,message:'Unsupported syntax or macro near '+original(n).slice(0,80)});}
    if(n.type==='preproc_include'){
      const ref=n.childForFieldName('path');if(ref&&['string_literal','system_lib_string'].includes(ref.type))includes.push({ref:original(ref).slice(1,-1),quoted:ref.type==='string_literal',line:range(n).line});return;
    }
    if(n.type==='namespace_definition') {
      const name=n.childForFieldName('name')?.text||'(anonymous)';
      enqueue(n.namedChildren,owner,prefix+name+'::');return;
    }
    if(['class_specifier','struct_specifier','union_specifier','enum_specifier'].includes(n.type)&&n.childForFieldName('body')) {
      const r=range(n),label=prefix+(n.childForFieldName('name')?.text||'(anonymous)'),b={id:`${file}::class:${label}`,name:label,kind:'class',file,district:path.posix.dirname(file),language:lang,start_line:r.line,end_line:r.end_line,loc:r.end_line-r.line+1,members:[],analysis};
      buildings.push(b);classRanges.push(r);
      const bases=n.namedChildren.find(child=>child.type==='base_class_clause');
      for(const base of bases?.namedChildren||[]) {
        if(['type_identifier','qualified_identifier','template_type'].includes(base.type)) typeReferences.push({owner:b,kind:'inherits',name:typeName(base),line:line(base)});
      }
      enqueue(n.childForFieldName('body').namedChildren,b,label+'::');return;
    }
    const fn=functionNode(n);
    if(fn&&['function_definition','field_declaration','declaration'].includes(n.type)) {
      const d=field(fn,'declarator'),entry=member(n,'method',d?.text||'anonymous');
      (owner?.members||moduleMembers).push(entry);
      const params=field(fn,'parameters')?.namedChildren.filter(param=>param.type.includes('parameter'))||[];
      const paramTypes=params.map(parameterType);
      const body=field(n,'body');
      const bindings=new Map(params.map(param=>[declaratorName(field(param,'declarator')),typeName(field(param,'type'))]));
      walk(body,node=>{
        if(node.type!=='declaration')return;
        const type=typeName(field(node,'type'));
        for(const child of node.namedChildren) {
          if(!['identifier','pointer_declarator','reference_declarator','array_declarator','init_declarator','function_declarator'].includes(child.type))continue;
          const name=declaratorName(child);
          if(name)bindings.set(name,bindings.has(name)?null:type);
        }
      });
      const qualifiers=fn.namedChildren.filter(child=>['type_qualifier','ref_qualifier'].includes(child.type)).map(child=>child.text);
      const name=prefix+(d?.text||'anonymous');
      const variadic=params.some(param=>param.type.startsWith('variadic'))||field(fn,'parameters')?.children.some(child=>child.type==='...');
      functions.push({owner,member:entry,name,scope:prefix.slice(0,-2),signature:`${name}(${paramTypes.join(',')})${qualifiers.join(' ')}`,
        minArity:params.filter(param=>param.type==='parameter_declaration'&&field(param,'type')?.text!=='void').length,
        maxArity:variadic?Infinity:params.filter(param=>field(param,'type')?.text!=='void').length,
        definition:!!body,local:(!owner&&n.namedChildren.some(child=>child.type==='storage_class_specifier'&&child.text==='static'))||name.includes('(anonymous)::'),
        calls:collectCalls(body,{call:'call_expression',nested:['lambda_expression','function_definition'],expression:call=>cppExpression(call,bindings)})});
      if(owner)for(const type of [field(n,'type'),...params.map(param=>field(param,'type'))])addTypeUse(type,owner,typeReferences);
      return;
    }
    if(owner&&n.type==='field_declaration') {
      if(!field(n,'type')?.childForFieldName('body'))addTypeUse(field(n,'type'),owner,typeReferences);
      for(const c of n.children.filter(c=>n.childForFieldName('type')?.id!==c.id&&['field_identifier','pointer_declarator','reference_declarator','array_declarator','init_declarator'].includes(c.type))) {
        let d=c;while(d.childForFieldName('declarator'))d=d.childForFieldName('declarator');owner.members.push(member(n,'attribute',d.text));
      }
      // A declaration can also contain a nested type.
    }
    enqueue(n.namedChildren,owner,prefix);
  }
  pending.push([root,null,'']);while(pending.length)visit(...pending.pop());
  const lines=text.split(/\r?\n/),loc=lines.length-(text.endsWith('\n')?1:0);
  const occupied=new Set();for(const r of classRanges)for(let i=r.line;i<=r.end_line;i++)occupied.add(i);
  const outside=lines.reduce((sum,s,i)=>sum+(s.trim()&&!occupied.has(i+1)?1:0),0);
  // Keep one file endpoint even for class-only headers: an include is a file dependency.
  const module={id:`${file}::module`,name:path.posix.basename(file),kind:'module',file,district:path.posix.dirname(file),language:lang,start_line:1,end_line:Math.max(1,loc),loc:buildings.length?outside:loc,members:moduleMembers,analysis};
  buildings.push(module);
  for(const fn of functions)fn.owner ||= module;
  for(const b of buildings){const methods=b.members.filter(m=>m.kind==='method'),attrs=b.members.filter(m=>m.kind==='attribute');Object.assign(b,{methods:methods.length,nom:methods.length,attributes:attrs.length,noa:attrs.length,functions:b.kind==='module'?methods.length:0,deps:0,complexity:methods.reduce((s,m)=>s+m.complexity,0)});}
  // Identity includes namespace and occurrence; copies in other files remain distinct.
  const seen=new Map();for(const b of buildings){const id=b.id,count=seen.get(id)||0;seen.set(id,count+1);if(count)b.id+='#'+(count+1);}
  const headerComments=root.namedChildren.filter(n=>n.type==='comment'&&n.startIndex<1024).map(original);
  tree.delete();return {file,lang,loc,buildings,text,imports:[...new Set(includes.map(i=>i.ref))],includes,functions,typeReferences,_headerComments:headerComments};
}

function typeName(node) {
  if(!node)return null;
  if(node.type==='template_type')return typeName(field(node,'name'));
  if(node.type==='qualified_identifier')return `${field(node,'scope')?.text||''}::${typeName(field(node,'name'))||''}`;
  if(['type_identifier','identifier','class_specifier','struct_specifier','union_specifier','enum_specifier'].includes(node.type))return field(node,'name')?.text||node.text;
  return null;
}

function addTypeUse(node,owner,refs) {
  if(!node)return;
  const name=typeName(node);
  if(name)refs.push({owner,kind:'uses',name,line:line(node)});
  const args=field(node,'arguments')||field(field(node,'name'),'arguments');
  for(const arg of args?.namedChildren||[])if(arg.type==='type_descriptor')addTypeUse(field(arg,'type'),owner,refs);
}

function declaratorName(node) {
  if(!node)return null;
  if(node.type==='identifier')return node.text;
  return declaratorName(field(node,'declarator')||node.namedChildren.find(child=>child.type==='identifier'||child.type.endsWith('_declarator')));
}

function parameterType(param) {
  const declarator=field(param,'declarator'),name=declaratorName(declarator);
  const shape=declarator&&name?declarator.text.replace(new RegExp(`\\b${name}\\b`),''):declarator?.text||'';
  return [param.namedChildren.filter(child=>child.type==='type_qualifier').map(child=>child.text).join(' '),field(param,'type')?.text,shape].join('').replace(/\s+/g,'');
}

function cppExpression(node,bindings) {
  if(node.type==='identifier')return bindings.has(node.text)?{}:{name:node.text};
  if(node.type==='qualified_identifier')return {name:node.text};
  if(node.type==='template_function')return cppExpression(field(node,'name'),bindings);
  if(node.type!=='field_expression')return {};
  const receiver=field(node,'argument'),method=field(node,'field')?.text;
  if(receiver?.type==='this')return {name:method,self:true};
  const type=bindings.get(receiver?.text);
  return type?{name:method,receiverType:type}:{};
}
module.exports={parse,maskAnnotations};
