const http = require('node:http');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const {spawn} = require('node:child_process');
const {emptyModel} = require('./scanner.cjs');
const {runAnalysis}=require('./analysis.cjs');
const {validateRules}=require('./exclusions.cjs');
const {DEFAULT_PROFILE,validateProfile}=require('./profile.cjs');
const ASSET_ROOT = path.resolve(__dirname,'..');
const MIME={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.svg':'image/svg+xml'};
function launch(command,args) {
  return new Promise((resolve,reject)=>{
    const explorer=process.platform==='win32'&&path.win32.basename(command).toLowerCase()==='explorer.exe';
    const child=spawn(command,args,{stdio:'ignore',detached:true,windowsHide:false,windowsVerbatimArguments:explorer});
    child.once('error',reject);
    child.once('spawn',()=>{child.unref();resolve();});
  });
}
function revealCommand(file, platform=process.platform) {
  if(platform==='win32') {
    if(/["\r\n]/.test(file))throw Error('Invalid file path.');
    return [path.win32.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),[`/select,"${path.win32.normalize(file)}"`]];
  }
  if(platform==='darwin') return ['open',['-R',file]];
  return ['xdg-open',[path.dirname(file)]];
}
function revealFolderCommand(folder, platform=process.platform) {
  if(platform==='win32') {
    if(/["\r\n]/.test(folder))throw Error('Invalid folder path.');
    return [path.win32.join(process.env.SystemRoot||'C:\\Windows','explorer.exe'),[`"${path.win32.normalize(folder)}"`]];
  }
  if(platform==='darwin') return ['open',[folder]];
  return ['xdg-open',[folder]];
}
function editorCommand(bin, target, platform) {
  if (platform !== 'win32') return [bin, ['-g', target]];
  // Node refuses to spawn .cmd/.bat shims directly (EINVAL) since the CVE-2024-27980 fix.
  // Route through the command interpreter; Node quotes the spaced path for us.
  return [process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', bin, '-g', target]];
}
function openInEditorCommand(file, line = 1, editor = 'system', platform = process.platform) {
  if (/["\r\n]/.test(file)) throw Error('Invalid file path.');
  const normalized = platform === 'win32' ? path.win32.normalize(file) : file;
  if (editor === 'vscode') {
    return editorCommand(platform === 'win32' ? 'code.cmd' : 'code', `${normalized}:${line}`, platform);
  }
  if (editor === 'cursor') {
    return editorCommand(platform === 'win32' ? 'cursor.cmd' : 'cursor', `${normalized}:${line}`, platform);
  }
  if (platform === 'win32') {
    return [process.env.ComSpec || 'cmd.exe', ['/c', 'start', '""', `"${normalized}"`]];
  }
  if (platform === 'darwin') return ['open', [normalized]];
  return ['xdg-open', [normalized]];
}
async function readBody(req) {
  const chunks=[];let bytes=0;
  for await(const chunk of req) {bytes+=chunk.length;if(bytes>131072) throw Error('Request too large.');chunks.push(chunk);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}');
}
function createApp({root=null,stateFile=path.join(os.homedir(),'.codecity','recent.json'),profileFile=path.join(path.dirname(stateFile),'profile.json'),reveal=launch,editorLaunch=reveal}={}) {
  const token=crypto.randomBytes(32).toString('hex');
  let model=emptyModel(),recent=[],busy=false,exclusionsByRoot={};
  const exclusionsFile=stateFile+'.exclusions.json';
  const snapshots=new Map();
  const callKeys=new WeakMap();
  const pendingSnapshots=new Map();let projectEpoch=0;
  function viewerModel(source) {
    if(!Array.isArray(source.calls))return source;
    if(!callKeys.has(source))callKeys.set(source,crypto.randomUUID());
    const {calls,...view}=source;
    return {...view,meta:{...view.meta,functionCallKey:callKeys.get(source)}};
  }
  let profile=DEFAULT_PROFILE;
  const ready=(async()=>{
    try {profile=validateProfile(JSON.parse(await fs.readFile(profileFile,'utf8')));}catch{}
    try { const data=JSON.parse(await fs.readFile(stateFile,'utf8'));if(Array.isArray(data)) recent=data.filter(p=>typeof p==='string').slice(0,10); } catch {}
    try{const saved=JSON.parse(await fs.readFile(exclusionsFile,'utf8'));if(saved&&typeof saved==='object'&&!Array.isArray(saved))for(const [key,value] of Object.entries(saved)){try{exclusionsByRoot[key]=validateRules(value);}catch{}}}catch{}
    if(root){const project=await fs.realpath(path.resolve(root));model=await runAnalysis('scan',project,undefined,{exclusions:exclusionsByRoot[project]||[]});}
  })();
  // Keep startup failures observable by data requests without an unhandled rejection.
  let initialError=null;
  ready.catch(error=>{initialError=error;});
  const saveRecent=async()=>{try {await fs.mkdir(path.dirname(stateFile),{recursive:true});await fs.writeFile(stateFile,JSON.stringify(recent));}catch{/* Read-only home does not prevent using projects. */}};
  const saveExclusions=async()=>{try{await fs.mkdir(path.dirname(exclusionsFile),{recursive:true});await fs.writeFile(exclusionsFile,JSON.stringify(exclusionsByRoot));}catch{model.meta.warnings.push('Exclusions apply for this session; settings could not be saved on this computer.');}};
  const server=http.createServer(async(req,res)=>{
    const json=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
    try {
      const host=req.headers.host||'';
      // Reject DNS rebinding and cross-origin websites before exposing local paths.
      if(!/^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(host)) return json(403,{error:'Use localhost to access CodeCity.'});
      if(req.headers.origin&&req.headers.origin!==`http://${host}`) return json(403,{error:'Cross-origin requests are not allowed.'});
      const url=new URL(req.url,`http://${host}`);
      // Serve the UI immediately so it can display loading/error feedback during analysis.
      if(url.pathname==='/city.json'){await ready.catch(()=>{});if(initialError)throw initialError;}
      if(url.pathname.startsWith('/api/')) await ready.catch(()=>{});
      if(url.pathname==='/api/session'&&req.method==='GET') return json(200,{token,root:model.meta.root,recent,canReveal:true});
      if(url.pathname==='/city.json'&&req.method==='GET') return json(200,viewerModel(model));
      if(url.pathname.startsWith('/api/')) {
        if(req.headers['x-codecity-token']!==token) return json(403,{error:'Refresh CodeCity to reconnect.'});
        if(url.pathname==='/api/profile'&&req.method==='GET') return json(200,{profile});
        if(url.pathname==='/api/folders'&&req.method==='GET') {
          const requested=url.searchParams.get('path')||model.meta.root||os.homedir();
          const dir=await fs.realpath(path.resolve(requested));
          const entries=await fs.readdir(dir,{withFileTypes:true});
          const folders=entries.filter(e=>e.isDirectory()&&!e.name.startsWith('.')).map(e=>({name:e.name,path:path.join(dir,e.name)})).sort((a,b)=>a.name.localeCompare(b.name));
          const roots=process.platform==='win32'?(await Promise.all('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map(async l=>{try{await fs.access(l+':\\');return l+':\\';}catch{return null;}}))).filter(Boolean):['/'];
          return json(200,{path:dir,parent:path.dirname(dir),folders,roots});
        }
        if(req.method!=='POST') return json(405,{error:'Method not allowed.'});
        const body=await readBody(req);
        if(url.pathname==='/api/profile') {
          const next=validateProfile(body);
          await fs.mkdir(path.dirname(profileFile),{recursive:true});
          const temporary=profileFile+'.'+crypto.randomBytes(8).toString('hex')+'.tmp';
          try {await fs.writeFile(temporary,JSON.stringify(next,null,2)+'\n');await fs.rename(temporary,profileFile);}
          finally {await fs.rm(temporary,{force:true});}
          profile=next;
          return json(200,{profile});
        }
        if(url.pathname==='/api/history/snapshot') {
          if(!model.meta.history?.frames.some(f=>f.hash===body.hash))return json(400,{error:'Choose a commit from this project timeline.'});
          const project=model.meta.root,epoch=projectEpoch;
          if(!snapshots.has(body.hash)) {
            const key=epoch+':'+body.hash;
            if(!pendingSnapshots.has(key))pendingSnapshots.set(key,runAnalysis('snapshot',project,body.hash,{exclusions:model.meta.exclusions?.rules||[]}).finally(()=>pendingSnapshots.delete(key)));
            const snapshot=await pendingSnapshots.get(key);
            if(epoch!==projectEpoch)return json(409,{error:'The open project changed. Select the commit again.'});
            if(snapshots.size>=3)snapshots.delete(snapshots.keys().next().value);snapshots.set(body.hash,snapshot);
          }
          return json(200,{model:viewerModel(snapshots.get(body.hash))});
        }
        if(url.pathname==='/api/function/calls') {
          const source=[model,...snapshots.values()].find(candidate=>callKeys.get(candidate)===body.key && typeof body.key==='string');
          if(!source)return json(409,{error:'This scan changed. Refresh CodeCity and select the function again.'});
          const building=source.buildings.find(candidate=>candidate.id===body.building);
          const member=Number.isInteger(body.member)?building?.members?.[body.member]:null;
          if(member?.kind!=='method')return json(400,{error:'Choose a function in this scan.'});
          const endpoint=member.definition||{building:building.id,member:body.member};
          const matches=other=>other?.building===endpoint.building&&other.member===endpoint.member;
          const callers=[],callees=[];
          for(const call of source.calls){if(matches(call.from))callees.push(call);if(matches(call.to))callers.push(call);}
          return json(200,{callers,callees});
        }
        if(url.pathname==='/api/source') {
          const building=model.buildings.find(b=>b.id===body.id);
          if(!building||!model.meta.root) return json(400,{error:'Select a building in the open project.'});
          const file=await fs.realpath(path.resolve(model.meta.root,building.file));
          const relative=path.relative(model.meta.root,file);
          if(relative.startsWith('..')||path.isAbsolute(relative))return json(403,{error:'File is outside the project.'});
          const stat=await fs.stat(file);if(stat.size>2_000_000)return json(400,{error:'Source exceeds the preview size limit.'});
          const text=await fs.readFile(file,'utf8');
          const member=Number.isInteger(body.member)?building.members?.[body.member]:null;
          if(body.member!=null&&!member)return json(400,{error:'Unknown member.'});
          const start=member?.line||building.start_line,end=member?.end_line||((member?.line||building.start_line)+(member?.loc||building.loc||1)-1);
          const lines=text.split(/\r?\n/),from=Math.max(1,start-3),to=Math.min(lines.length,end+3,from+399);
          return json(200,{file:building.file,path:file,start,end,from,lines:lines.slice(from-1,to),truncated:end>to,
            stale:!!building.source_hash&&crypto.createHash('sha256').update(text).digest('hex')!==building.source_hash});
        }
        if(url.pathname==='/api/project/open') {
          if(busy) return json(409,{error:'A project is already being scanned. Please wait.'});
          if(typeof body.path!=='string'||!body.path.trim()) return json(400,{error:'Choose a project folder.'});
          busy=true;
          try {const project=await fs.realpath(path.resolve(body.path.trim()));const rules=validateRules([...(exclusionsByRoot[project]||[]),...validateRules(body.exclusions,{allowRoot:false})]);const next=await runAnalysis('scan',project,undefined,{exclusions:rules});model=next;initialError=null;projectEpoch++;snapshots.clear();exclusionsByRoot[project]=rules;await saveExclusions();recent=[model.meta.root,...recent.filter(p=>p!==model.meta.root)].slice(0,10);await saveRecent();return json(200,{model:viewerModel(model),recent});}finally{busy=false;}
        }
        if(url.pathname==='/api/project/exclusions') {
          if(busy)return json(409,{error:'Please wait for the scan.'});
          if(!model.meta.root||body.root!==model.meta.root)return json(409,{error:'The open project changed. Open exclusions again.'});
          const rules=validateRules(body.rules,{allowRoot:false}),project=model.meta.root;busy=true;
          try{const next=await runAnalysis('scan',project,undefined,{exclusions:rules});model=next;exclusionsByRoot[project]=rules;projectEpoch++;snapshots.clear();await saveExclusions();return json(200,{model:viewerModel(model)});}finally{busy=false;}
        }
        if(url.pathname==='/api/project/close') {if(busy) return json(409,{error:'Please wait for the scan.'});model=emptyModel();initialError=null;projectEpoch++;snapshots.clear();return json(200,{model});}
        if(url.pathname==='/api/reveal-project') {
          if(!model.meta.root) return json(400,{error:'No project is currently open.'});
          const dir=await fs.realpath(path.resolve(model.meta.root));
          await reveal(...revealFolderCommand(dir));return json(200,{ok:true});
        }
        if(url.pathname==='/api/reveal') {
          const match=model.buildings.find(b=>b.file===body.file||b.file.replaceAll('\\','/')===(body.file||'').replaceAll('\\','/'));
          if(!model.meta.root||typeof body.file!=='string'||!match) return json(400,{error:'Select a file from the open project.'});
          const file=await fs.realpath(path.resolve(model.meta.root,match.file));
          const relative=path.relative(model.meta.root,file);
          if(relative.startsWith('..')||path.isAbsolute(relative)) return json(403,{error:'File is outside the project.'});
          await reveal(...revealCommand(file));return json(200,{ok:true});
        }
        if(url.pathname==='/api/editor/open') {
          const match=model.buildings.find(b=>b.file===body.file||b.file.replaceAll('\\','/')===(body.file||'').replaceAll('\\','/'));
          if(!model.meta.root||typeof body.file!=='string'||!match) return json(400,{error:'Select a file from the open project.'});
          const file=await fs.realpath(path.resolve(model.meta.root,match.file));
          const relative=path.relative(model.meta.root,file);
          if(relative.startsWith('..')||path.isAbsolute(relative)) return json(403,{error:'File is outside the project.'});
          const line=Number.isInteger(body.line)?body.line:1;
          const editor=typeof body.editor==='string'?body.editor:'system';
          await editorLaunch(...openInEditorCommand(file,line,editor));return json(200,{ok:true});
        }
        return json(404,{error:'Unknown action.'});
      }
      if(req.method!=='GET'&&req.method!=='HEAD') return json(405,{error:'Method not allowed.'});
      const name=decodeURIComponent(url.pathname).replace(/^\//,'')||'index.html';
      if(!/^(index\.html|styles\.css|(?:src|vendor)\/[\w.-]+\.js|assets\/[\w.-]+\.svg)$/.test(name)) return json(404,{error:'Not found.'});
      const data=await fs.readFile(path.join(ASSET_ROOT,name));
      // The app is embedded in the VS Code webview, whose document runs on the vscode-webview: scheme,
      // so no frame-ancestors restriction is sent. Host validation, the same-origin check and the API
      // token still protect the loopback server from other pages.
      res.writeHead(200,{'Content-Type':MIME[path.extname(name)]||'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(req.method==='HEAD'?undefined:data);
    }catch(err){json(err.code==='ENOENT'?404:400,{error:err.code==='ENOENT'?'Folder or file no longer exists.':['EACCES','EPERM'].includes(err.code)?'Cannot access this folder. Choose a folder you have permission to read.':err.message});}
  });
  return {server,ready};
}
module.exports={createApp,revealCommand,revealFolderCommand,openInEditorCommand,launch};
