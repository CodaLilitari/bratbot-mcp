// Add Bratbot to Claude Desktop on this PC. Changes only its own entries and keeps a
// copy of the previous file. With --drive Claude may ask to drive. Each session still
// needs a person to press Allow on this PC. No other motion mode is ever written.
import {readdir,readFile,realpath,rename,rm,stat,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {localService} from './native/ha-viewer.mjs';

const server=fileURLToPath(new URL('./server.mjs',import.meta.url));
const file='claude_desktop_config.json';
const modes=Object.freeze({
  bratbot:['--conversation','--memory','--saved-only','--transcript-only','--voice=red'],
  'bratbot-status':['--read-only','--saved-only']
});
const exists=path=>stat(path).then(()=>true,()=>false);
const plain=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
export const entries=(status=false,node=process.execPath,drive=false)=>Object.fromEntries(
  Object.entries(modes).filter(([name])=>status||name==='bratbot')
    .map(([name,options])=>[name,{command:node,args:[server,...options,...(drive&&name==='bratbot'?['--ask-to-drive']:[])]}]));

// The Store app keeps this file in its own data folder. Current versions moved that
// folder to Claude-Data and read nothing else. Older ones used a private copy in
// Packages, or the classic folder until that copy existed.
export async function findConfig({APPDATA,LOCALAPPDATA}=process.env){
  const packages=LOCALAPPDATA?(await readdir(join(LOCALAPPDATA,'Packages')).catch(()=>[]))
    .filter(name=>/^(AnthropicPBC\.)?Claude_[a-z0-9]+$/i.test(name)):[];
  const find=async folders=>{
    for(const folder of folders)if(await exists(join(folder,file)))return join(folder,file);
    for(const folder of folders)if(await exists(folder))return join(folder,file);
    return null;
  };
  return await find(packages.map(name=>join(LOCALAPPDATA,'Claude-Data',name.toLowerCase())))
    ??find([...packages.map(name=>join(LOCALAPPDATA,'Packages',name,'LocalCache','Roaming','Claude')),
      ...(APPDATA?[join(APPDATA,'Claude')]:[])]);
}

async function read(path){
  const before=await readFile(path).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  const text=before?.toString('utf8').replace(/^\uFEFF/,'')??'';
  let config;
  try{config=text.trim()?JSON.parse(text):{};}
  catch{throw Error('The Claude Desktop file is not valid JSON. Nothing was changed.');}
  if(!plain(config)||!plain(config.mcpServers??{}))
    throw Error('The Claude Desktop file has an unexpected layout. Nothing was changed.');
  return {before,config};
}
// Claude Desktop can rewrite this file. Report the names in it now.
export async function listed(path){
  const servers=(await read(path)).config.mcpServers??{},names=Object.keys(servers);
  return {bratbot:names.filter(name=>name in modes),others:names.filter(name=>!(name in modes)),
    drive:!!servers.bratbot?.args?.includes?.('--ask-to-drive')};
}

export async function configure(path,action,{status=false,drive=false,node}={}){
  if(!['install','remove'].includes(action))throw Error('Unknown action.');
  path=await realpath(path).catch(()=>path);
  const {before,config}=await read(path);
  const servers={...config.mcpServers};
  if(action==='install')Object.assign(servers,entries(status,node,drive));
  else for(const name of Object.keys(modes))delete servers[name];
  if(JSON.stringify(servers)===JSON.stringify(config.mcpServers??{}))return {path,changed:false,backup:null};
  const backup=before?path+'.previous':null;
  if(backup)await writeFile(backup,before);
  const draft=path+'.'+process.pid+'.tmp';
  try{
    await writeFile(draft,JSON.stringify({...config,mcpServers:servers},null,2)+'\n',{flag:'wx'});
    await rename(draft,path);
  }finally{await rm(draft,{force:true});}
  return {path,changed:true,backup};
}

// Presence only. Never opens a saved sign-in.
// The ECOVACS sign-in serves telemetry and driving.
export async function readiness(owner,{LOCALAPPDATA,USERPROFILE}=process.env,running=localService){
  const local=(...parts)=>exists(join(LOCALAPPDATA??'','BratbotMCP',...parts));
  const model=join(USERPROFILE??'','.cache','huggingface','hub','models--Systran--faster-whisper-small.en');
  return [
    ['Node packages',await local('runtime-v2','node_modules','@modelcontextprotocol','sdk'),'Run setup.ps1 with PowerShell 7.'],
    ['Home Assistant on 127.0.0.1:18123',await running(),'Start it before you ask for the camera.'],
    ['Remembered viewer access',await local('viewer.dpapi'),'Run node viewer-login.mjs remember and approve it once.'],
    ['English transcripts',await local('speech','venv')&&await exists(model),'Run Setup-Speech.ps1. Without it Claude cannot read replies.'],
    ...(owner?[['Remembered ECOVACS sign-in',await local('owner.dpapi'),'Run Read Bratbot.cmd and choose to remember the sign-in.']]:[])
  ];
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [action='show',...rest]=process.argv.slice(2);
  const status=rest.includes('--status'),drive=rest.includes('--drive');
  const at=rest.indexOf('--config');
  const chosen=at===-1?undefined:rest[at+1];
  const extra=rest.filter((value,i)=>!['--status','--drive'].includes(value)&&(at===-1||i!==at&&i!==at+1));
  if(!['show','install','remove'].includes(action)||extra.length||at!==-1&&!chosen){
    console.error('Use node claude-config.mjs show | install | remove, with optional --drive, --status and --config PATH');
    process.exit(2);
  }
  const path=chosen??await findConfig();
  if(action==='show')console.log(JSON.stringify({mcpServers:entries(status,undefined,drive)},null,2));
  if(!path){
    console.error('Claude Desktop was not found for this Windows account. Open it once, or pass --config PATH.');
    process.exit(1);
  }
  console.log('Claude Desktop file',path);
  try{
    if(action==='show'){
      const {bratbot,others,drive:may}=await listed(path);
      console.log('Set up now:',bratbot.join(', ')||'nothing yet');
      console.log('Driving:',may?'Claude may ask. A person allows each session on this PC.':'off. Use install --drive to let Claude ask.');
      console.log('Other tools in this file:',others.join(', ')||'none');
    }
    else{
      const {changed,backup}=await configure(path,action,{status,drive});
      console.log(changed?action==='install'?'Bratbot added.':'Bratbot removed.':'Already up to date.');
      if(action==='install')console.log('Driving:',drive?'Claude may ask. A person allows each session on this PC.':'off.');
      if(backup)console.log('Previous version kept at',backup);
      if(changed)console.log('Open Claude again. If it was running, quit it from the tray icon first.');
    }
  }catch(e){
    console.error(/^The Claude Desktop file/.test(e.message)?e.message:
      'Could not use the file ('+(e.code??'error')+'). Quit Claude from its tray icon and try again.');
    process.exit(1);
  }
  if(action!=='remove')for(const [name,ok,fix] of await readiness(status||drive))
    console.log((ok?'ready    ':'missing  ')+name+(ok?'':'. '+fix));
}
