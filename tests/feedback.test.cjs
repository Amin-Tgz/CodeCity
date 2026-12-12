const {test,before}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {modelFromFiles,scan}=require('../server/scanner.cjs');
const {matcher,validateRules}=require('../server/exclusions.cjs');
before(()=>require('../server/language-parsers.cjs').initialize());
const model=(files,options)=>modelFromFiles(files.map(([file,text])=>({file,text})),'project',options);
const validate=async m=>(await import('../src/model.js')).validateModel(m);
test('copies, repeated heuristic declarations and normalized duplicate paths keep valid identities',async()=>{
  const m=model([['a.custom','class A {};\nclass A {};\n'],['copy/a.custom','class A {};\nclass A {};\n'],['./a.custom','class B {};']]);
  await validate(m);assert.equal(m.buildings.filter(b=>b.kind==='class').length,4);
  assert.ok(m.buildings.some(b=>b.id==='a.custom::class:A#2'));assert.ok(m.meta.warnings.some(w=>w.includes('repeated source paths')));
  const shifted=model([['a.custom','\nclass A {};\nclass A {};\n']]);assert.deepEqual(shifted.buildings.map(b=>b.id),m.buildings.filter(b=>b.file==='a.custom').map(b=>b.id));
});
test('documentation and snapshots with code examples are not treated as source',()=>{
  const {isSource}=require('../server/scanner.cjs');for(const file of ['doc.txt','doc.rst','spec.ts.snap','yarn.lock'])assert.equal(isSource(file,'class Example {}'),false);
  assert.equal(isSource('code.custom','class Example {}'),true);
});
test('C++ namespaces, export annotations, overloads, fields and multiline declarations use syntax ranges',async()=>{
  const text=`namespace cv {
class CV_EXPORTS_W Mat {
public:
  Mat();
  int rows, cols;
  void work(
    int count) const;
  void work(double count) { if (count) {} }
  struct Inner { int field; };
};
}
namespace other { class Mat {}; }
`;
  const m=model([['mat.h',text]]);await validate(m);const mat=m.buildings.find(b=>b.name==='cv::Mat');
  assert.equal(mat.analysis.parser,'tree-sitter-cpp');assert.equal(mat.nom,3);assert.equal(mat.noa,2);assert.equal(mat.start_line,2);assert.equal(mat.end_line,10);
  assert.equal(mat.members.find(m=>m.name==='work').end_line,7);assert.ok(m.buildings.some(b=>b.name==='cv::Mat::Inner'));assert.ok(m.buildings.some(b=>b.name==='other::Mat'));
  const aliases=model([['alias.hpp','class CV_EXPORTS_W_AS(Alias) Exported { public: CV_WRAP_AS(run) void work(); };']]);assert.equal(aliases.buildings.find(b=>b.name==='Exported').nom,1);assert.equal(aliases.buildings[0].analysis.confidence,'medium');
});
test('C++ literal/comment includes are ignored; public include folders resolve and ambiguous headers stay unresolved',async()=>{
  const m=model([['modules/img/src/a.cpp','#include "precomp.hpp"\n#include <opencv2/core.hpp>\n#include <duplicate.hpp>\n// #include <fake.hpp>\nconst char *s = "#include <fake.hpp>";\n'],['modules/img/src/precomp.hpp','#include <opencv2/img.hpp>'],['modules/core/include/opencv2/core.hpp','namespace cv { class Core {}; }'],['modules/img/include/opencv2/img.hpp','namespace cv { class Img {}; }'],['one/include/duplicate.hpp','class One {};'],['two/include/duplicate.hpp','class Two {};'],['fake.hpp','class Fake {};']]);
  await validate(m);assert.equal(m.roads.length,3);assert.ok(m.roads.every(r=>r.kind==='include'&&r.evidence[0].line));
  assert.equal(m.meta.dependencies.ambiguous,1);assert.ok(m.meta.dependencies.samples[0].candidates.length===2);
});
test('deep conditional syntax does not overflow traversal on large C++ files',async()=>{
  const depth=2500,text='#if ENABLED\n'.repeat(depth)+'struct Deep { int value; };\n'+'#endif\n'.repeat(depth);
  const m=model([['deep.hpp',text]]);await validate(m);assert.ok(m.buildings.some(b=>b.name==='Deep'));assert.equal(m.buildings.find(b=>b.name==='Deep').noa,1);
});
test('compilation database honors include order, per-file flags, and does not run command strings',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codecity-compile-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const dir of ['src','one','two','quote'])await fs.mkdir(path.join(root,dir));
  await fs.writeFile(path.join(root,'src/a.cpp'),'#include <duplicate.h>\n#include "local.h"\n');
  await fs.writeFile(path.join(root,'src/b.cpp'),'#include <duplicate.h>\n');
  for(const file of ['one/duplicate.h','two/duplicate.h','quote/local.h'])await fs.writeFile(path.join(root,file),'struct Value { int x; };');
  await fs.writeFile(path.join(root,'compile_commands.json'),JSON.stringify([
    {directory:root,file:'src/a.cpp',arguments:['c++','-Itwo','-I','one','-iquote','quote','-c','src/a.cpp']},
    {directory:root,file:'src/b.cpp',command:'c++ -I"one" -I two -c src/b.cpp && touch SHOULD_NOT_EXIST'}]));
  const m=await scan(root);await validate(m);const byId=new Map(m.buildings.map(b=>[b.id,b]));
  const pairs=m.roads.map(r=>byId.get(r.a).file+' -> '+byId.get(r.b).file);
  assert.ok(pairs.includes('src/a.cpp -> two/duplicate.h'));assert.ok(pairs.includes('src/a.cpp -> quote/local.h'));assert.ok(pairs.includes('src/b.cpp -> one/duplicate.h'));
  assert.equal(m.meta.dependencies.compilationDatabase,'compile_commands.json');assert.equal(m.meta.dependencies.ambiguous,0);await assert.rejects(fs.stat(path.join(root,'SHOULD_NOT_EXIST')));
});
test('translation-unit include flags follow headers and quoted and angle directives remain distinct',async()=>{
  const m=model([
    ['src/main.cpp','#include "bridge.hpp"\n#include "choice.hpp"\n#include <choice.hpp>'],
    ['src/bridge.hpp','#include <detail/item.hpp>'],['src/choice.hpp','struct Local {};'],
    ['sdk/choice.hpp','struct Sdk {};'],['sdk/detail/item.hpp','struct Item {};'],
    ['other/detail/item.hpp','struct Other {};'],
  ],{compilation:{commands:[{file:'src/main.cpp',dirs:['sdk'],quoteDirs:[]}]}});
  await validate(m);
  const includes=m.roads.filter(r=>r.kind==='include');
  assert.equal(includes.length,4);
  assert.ok(includes.some(r=>r.a==='src/bridge.hpp::module'&&r.b==='sdk/detail/item.hpp::module'));
  assert.ok(includes.some(r=>r.b==='src/choice.hpp::module'&&r.evidence[0].line===2));
  assert.ok(includes.some(r=>r.b==='sdk/choice.hpp::module'&&r.evidence[0].line===3));
});
test('C++ class relationships and cross-file calls retain scope and call sites',async()=>{
  const m=model([
    ['include/api.hpp',`namespace api {
template<class T> struct Base {};
class Worker : public Base<int> { Base<int> base; public: void run(); };
void helper(int); void helper(double);
}`],
    ['src/api.cpp','#include <api.hpp>\nnamespace api { void helper(int value) {} void helper(double value) {} void Worker::run() { helper(1); } }'],
    ['src/main.cpp','#include <api.hpp>\nvoid main_call(api::Worker& worker) { worker.run(); }'],
    ['other/same.hpp','namespace other { class Base {}; }'],
  ]);
  await validate(m);
  const worker=m.buildings.find(b=>b.name==='api::Worker');
  const base=m.buildings.find(b=>b.name==='api::Base');
  assert.deepEqual(m.roads.filter(r=>r.a===worker.id).map(r=>[r.kind,r.b]),[['inherits',base.id],['uses',base.id]]);
  const run=worker.members.find(member=>member.name==='run');
  assert.equal(run.definition.building,'src/api.cpp::module');
  const {callIndex,relationshipView}=await import('../src/relationships.js');
  const caller=callIndex(m).to(run.definition);
  assert.equal(caller.length,1);
  assert.equal(caller[0].file,'src/main.cpp');assert.equal(caller[0].line,2);
  assert.equal(callIndex(m).from(run.definition)[0].to,null,'same-arity overloads stay unresolved');
  assert.ok(relationshipView(m,worker,'files').edges.every(edge=>edge.kind==='include'));
  assert.ok(relationshipView(m,worker,'dependencies').edges.every(edge=>edge.kind!=='include'));
});
test('C calls honor declarations across files without resolving callbacks or file-local names globally',async()=>{
  const m=model([
    ['include/loop.h','void tick(void);'],
    ['src/timer.c','#include "../include/loop.h"\nvoid tick(void){} static void internal(void){}'],
    ['src/loop.c','#include "../include/loop.h"\nvoid run(void (*callback)(void)){ tick(); callback(); internal(); }'],
  ]);
  await validate(m);
  const calls=m.calls.filter(call=>call.file==='src/loop.c');
  assert.deepEqual(calls.map(call=>[call.ref,call.to?.building]),[['tick','src/timer.c::module'],['callback',undefined],['internal',undefined]]);
  const excluded=model([['include/loop.h','void tick(void);'],['src/loop.c','#include "../include/loop.h"\nvoid tick(void){} void run(void){tick();}']],
    {exclusions:[{kind:'symbol',value:'src/loop.c::module'}]});
  await validate(excluded);assert.equal(excluded.calls.length,0);
});
test('Go, Python and Rust follow local modules to types, functions and call evidence',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codecity-language-graphs-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  for(const [file,text] of [
    ['go.mod','module example.com/cobra\ngo 1.22\n'],
    ['crates/searcher/Cargo.toml','[package]\nname = "grep-searcher"\nversion = "0.1.0"\n'],
    ['command.go','package cobra\ntype Command struct {}\nfunc Help() {}'],
    ['doc/docs.go','package doc\nimport cb "example.com/cobra"\ntype Item struct { C *cb.Command }\nfunc Docs() { cb.Help() }'],
    ['src/click/types.py','class Base: pass\ndef convert(): pass'],
    ['src/click/core.py','from .types import Base as Parent, convert\nclass Command(Parent):\n def run(self):\n  self.check()\n def check(self):\n  convert()'],
    ['crates/searcher/src/lib.rs','mod engine;\npub use engine::Searcher;'],
    ['crates/searcher/src/engine.rs','pub struct Searcher {}\nimpl Searcher { pub fn path(&self) {} }'],
    ['app/src/main.rs','use grep_searcher::{self, Searcher as S};\nfn main(searcher: &mut S) { searcher.path(); }'],
  ]){
    const full=path.join(root,file);await fs.mkdir(path.dirname(full),{recursive:true});await fs.writeFile(full,text);
  }
  const m=await scan(root);
  await validate(m);
  for(const [ref,destination] of [['cb.Help','command.go::module'],['self.check','src/click/core.py::class:Command'],
    ['convert','src/click/types.py::module'],['searcher.path','crates/searcher/src/engine.rs::class:Searcher']]) {
    assert.equal(m.calls.find(call=>call.ref===ref)?.to?.building,destination,ref);
  }
  assert.ok(m.roads.some(r=>r.kind==='uses'&&r.a==='doc/docs.go::class:Item'&&r.b==='command.go::class:Command'));
  assert.ok(m.roads.some(r=>r.kind==='inherits'&&r.a==='src/click/core.py::class:Command'&&r.b==='src/click/types.py::class:Base'));
  const grouped=(await import('../src/relationships.js')).relationshipView(m,m.buildings.find(b=>b.id==='doc/docs.go::module'),'dependencies',true);
  assert.ok(grouped.nodes.get('district:.').choices.has('command.go::class:Command'));
});
test('direct JS imports preserve CommonJS requires and ESM re-export boundaries',async()=>{
  const files=[
    ['src/main.cjs','const { helper } = require("./helper.cjs"); function run() { helper(); }'],
    ['src/helper.cjs','exports.helper = () => {};'],
    ['src/view.js','import { item } from "./facade.js"; import "runtime"; export function view() { item(); }'],
    ['src/facade.js','export { item } from "./leaf.js";'],['src/leaf.js','export const item = () => {};'],
    ['src/runtime.js','export function unrelated() {}'],
  ];
  const m=model(files);await validate(m);
  const {projectCityGraph}=await import('../src/city-graph.js');
  const direct=projectCityGraph(m,'files');await validate(direct);
  assert.deepEqual(direct.roads.map(r=>[r.a,r.b]),[
    ['file:src/main.cjs','file:src/helper.cjs'],['file:src/view.js','file:src/facade.js'],['file:src/facade.js','file:src/leaf.js'],
  ]);
  assert.ok(m.roads.some(r=>r.kind==='call'&&r.a==='src/main.cjs::module'&&r.b==='src/helper.cjs::module'));
  const excluded=model(files,{exclusions:[{kind:'file',value:'src/helper.cjs'}]});await validate(excluded);
  assert.ok(!excluded.fileRoads.some(r=>r.b==='src/helper.cjs'));
});
test('JS and TS call records resolve same-file methods, aliases and overload implementations',async()=>{
  const m=model([
    ['client.js','import {work as alias} from "./index.js";\nexport class Client { run(callback) { alias(); this.same(); callback(); } same() {} }\nfunction shadow(alias){ alias(); }'],
    ['index.js','export {work} from "./work.js";'],['work.js','export const work = () => {};'],
    ['typed.ts','export function work(n: number): void;\nexport function work(n: number) {}\nexport function run() { work(1); }'],
  ]);
  await validate(m);
  const owners=new Map(m.buildings.map(b=>[b.id,b]));
  const name=endpoint=>endpoint&&owners.get(endpoint.building).members[endpoint.member].name;
  const calls=m.calls.map(c=>[name(c.from),name(c.to),c.ref,c.to?.building]);
  assert.deepEqual(calls,[
    ['run','work','alias','work.js::module'],['run','same','this.same','client.js::class:Client'],
    ['run',null,'callback',undefined],['shadow',null,'alias',undefined],['run','work','work','typed.ts::module'],
  ]);
  const overload=owners.get('typed.ts::module').members[0];
  assert.deepEqual(overload.definition,{building:'typed.ts::module',member:1});
  assert.equal(m.calls.find(c=>c.ref==='work').to.member,1);
});
test('viewer delivers function call evidence on demand and rejects an obsolete scan key',async t=>{
  const {Readable}=require('node:stream');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codecity-calls-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'worker.hpp'),'struct Worker { void run(); };');
  await fs.writeFile(path.join(root,'worker.cpp'),'#include "worker.hpp"\nvoid helper() {}\nvoid Worker::run() { helper(); }\nvoid start(Worker& worker) { worker.run(); }');
  await fs.writeFile(path.join(root,'loader.cjs'),'const { run } = require("./run.cjs");\nfunction start() { run(); }');
  await fs.writeFile(path.join(root,'run.cjs'),'exports.run = () => helper();\nfunction helper() {}');
  const {server,ready}=require('../server/app.cjs').createApp({root,stateFile:path.join(root,'recent.json')});
  await ready;
  const send=(url,body,token)=>new Promise((resolve,reject)=>{
    const req=Readable.from(body==null?[]:[Buffer.from(JSON.stringify(body))]);
    Object.assign(req,{url,method:body==null?'GET':'POST',headers:{host:'127.0.0.1','x-codecity-token':token}});
    const response={writeHead(status){this.status=status;},end(text){resolve({status:this.status,data:JSON.parse(text)});}};
    server.listeners('request')[0](req,response).catch(reject);
  });
  const {data:session}=await send('/api/session');
  const {data:view}=await send('/city.json');await validate(view);
  assert.equal(view.calls,undefined);
  const body={key:view.meta.functionCallKey,building:'worker.hpp::class:Worker',member:0};
  assert.equal((await send('/api/function/calls',body)).status,403);
  const {status,data}=await send('/api/function/calls',body,session.token);
  assert.equal(status,200);
  assert.deepEqual(data.callers.map(call=>[call.ref,call.line]),[['worker.run',4]]);
  assert.deepEqual(data.callees.map(call=>[call.ref,call.line]),[['helper',3]]);
  assert.ok(view.meta.analysis.callLanguages.includes('javascript'));
  const js=await send('/api/function/calls',{...body,building:'run.cjs::module'},session.token);
  assert.equal(js.status,200);
  assert.deepEqual(js.data.callers.map(call=>[call.ref,call.file,call.line]),[['run','loader.cjs',2]]);
  assert.deepEqual(js.data.callees.map(call=>[call.ref,call.file,call.line]),[['helper','run.cjs',1]]);
  assert.equal((await send('/api/function/calls',{...body,member:99},session.token)).status,400);
  assert.equal((await send('/api/project/close',{},session.token)).status,200);
  assert.equal((await send('/api/function/calls',body,session.token)).status,409);
});
test('exclusions remove files/folders/symbols and dangling connections; globs include nested paths',async()=>{
  const files=[['src/a.ts',"import {B} from './b'; export class A {run(){new B();}} export class Kept {}"],['src/b.ts','export class B {}'],['tests/a.ts','export class Test {}'],['src/nested/tests/a.ts','export class Nested {}']];
  const m=model(files,{exclusions:[{kind:'symbol',value:'src/a.ts::class:A'},{kind:'pattern',value:'**/tests/**'}]});await validate(m);
  assert.ok(m.buildings.some(b=>b.name==='Kept'));assert.ok(!m.buildings.some(b=>['A','Test','Nested'].includes(b.name)));assert.ok(!m.roads.some(r=>r.a.endsWith('class:A')));
  const gone=model(files,{exclusions:[{kind:'folder',value:'src'}]});await validate(gone);assert.ok(gone.buildings.every(b=>b.file.startsWith('tests/')));
  const match=matcher([{kind:'pattern',value:'**/*.generated.?s'}]);assert.ok(match.file('a.generated.ts'));assert.ok(match.file('deep/a.generated.js'));assert.equal(match.file('a.ts'),false);
  assert.ok(matcher([{kind:'pattern',value:'samples/'}]).file('samples/deep/a.cpp'));
  assert.throws(()=>validateRules([{kind:'folder',value:'../outside'}]));assert.throws(()=>validateRules([{kind:'file',value:'C:/outside'}]));
});
test('exclusion API persists per project across reopen/restart and clearing restores source',async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'codecity-exclusions-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
  const project=path.join(root,'project'),other=path.join(root,'other');for(const dir of [project,other]){await fs.mkdir(dir);await fs.writeFile(path.join(dir,'a.ts'),'export class A {} export class B {}');}
  const stateFile=path.join(root,'recent.json');
  async function launch(){const app=require('../server/app.cjs').createApp({root:project,stateFile});await app.ready;await new Promise(r=>app.server.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>app.server.close(r)));const base=`http://127.0.0.1:${app.server.address().port}`,session=await(await fetch(base+'/api/session')).json();return {base,post:(action,body)=>fetch(base+'/api/'+action,{method:'POST',headers:{'X-CodeCity-Token':session.token,'Content-Type':'application/json'},body:JSON.stringify(body)})};}
  const first=await launch();const rules=[{kind:'symbol',value:'a.ts::class:A'}];
  let res=await first.post('project/exclusions',{root:project,rules});assert.equal(res.status,200);let m=(await res.json()).model;await validate(m);assert.ok(!m.buildings.some(b=>b.name==='A'));
  assert.equal((await first.post('project/exclusions',{root:other,rules:[]})).status,409);
  assert.equal((await first.post('project/exclusions',{root:project,rules:[{kind:'file',value:'../a.ts'}]})).status,400);
  m=(await(await first.post('project/open',{path:other})).json()).model;assert.ok(m.buildings.some(b=>b.name==='A'));
  m=(await(await first.post('project/open',{path:project})).json()).model;assert.ok(!m.buildings.some(b=>b.name==='A'));
  const second=await launch();m=await(await fetch(second.base+'/city.json')).json();assert.ok(!m.buildings.some(b=>b.name==='A'));
  m=(await(await second.post('project/exclusions',{root:project,rules:[]})).json()).model;assert.ok(m.buildings.some(b=>b.name==='A'));assert.equal(await fs.readFile(path.join(project,'a.ts'),'utf8'),'export class A {} export class B {}');
});
