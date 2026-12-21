import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {stat} from 'node:fs/promises';
import {isAbsolute,join} from 'node:path';
import {origin as HA,checkRegistry} from './registry.mjs';

const invalid=(code='SIGN_IN')=>Object.assign(new Error('Viewer sign-in unavailable.'),{code});
const vaultScript=fileURLToPath(new URL('./viewer-vault.ps1',import.meta.url));
const token=s=>typeof s==='string'&&/^[!-~]{16,4096}$/.test(s);
function validate(row){
  const port=typeof row?.client_id==='string'&&/^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/$/.exec(row.client_id)?.[1];
  if(!port||+port<1024||+port>65535||row.origin!==HA||row.version!==1||
     !token(row.refresh_token)||Object.keys(row).length!==4)throw invalid('VAULT');
  return row;
}

// Send the refresh grant only over anonymous pipes. DPAPI protects it at rest.
async function vault(mode,row){
  const root=process.env.LOCALAPPDATA;
  if(!root||!isAbsolute(root))throw invalid('VAULT');
  // Temporary sign-in needs no vault script, file creation or policy changes.
  if(mode==='Read'){
    try{await stat(join(root,'BratbotMCP','viewer.dpapi'));}
    catch(error){if(error.code==='ENOENT')return null;throw invalid('VAULT');}
  }
  return new Promise((resolve,reject)=>{
    const ps=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const child=execFile(ps,['-NoProfile','-NonInteractive','-File',vaultScript,'-Mode',mode],
      {timeout:8000,windowsHide:true,maxBuffer:16384},(err,out)=>{
        if(err)return reject(invalid('VAULT'));
        try{resolve(JSON.parse(out));}catch{reject(invalid('VAULT'));}
      });
    child.stdin.on('error',()=>{});
    child.stdin.end('Bratbot-viewer-v1\r\n'+(row?JSON.stringify(row):'')+'\r\n');
  });
}

export async function postForm(path,params,signal){
  const response=await fetch(HA+path,{method:'POST',redirect:'error',cache:'no-store',
    signal,body:new URLSearchParams(params)});
  if(!response.ok){
    if(response.status===400&&params.grant_type==='refresh_token'){
      const reason=await response.json().catch(()=>null);
      if(reason?.error==='invalid_grant')throw invalid('INVALID_GRANT');
    }else await response.body?.cancel();
    throw invalid();
  }
  return response;
}

// Remembering is a separate, explicit enrollment. Ordinary camera startup can
// borrow that grant, but never silently turns a temporary login into a saved one.
export function viewerGrants(interactive,{store=vault,post=postForm,verify=checkRegistry}={}){
  const revoke=refresh=>post('/auth/revoke',{token:refresh},AbortSignal.timeout(5000));
  async function obtain(signal,mode='open',inspect){
    if(!['open','remember','check'].includes(mode))throw invalid();
    async function confirm(access){
      signal.throwIfAborted();
      try{
        if(!await verify(access,signal))throw invalid('NOT_LINKED');
      }catch{throw invalid('NOT_LINKED');}
      signal.throwIfAborted();
      if(inspect)await inspect(access,signal);
      signal.throwIfAborted();
    }
    signal.throwIfAborted();
    const saved=await store('Read');
    if(saved){
      const {client_id,refresh_token}=validate(saved);
      signal.throwIfAborted();
      let access;
      try{
        const reply=await (await post('/auth/token',{grant_type:'refresh_token',client_id,refresh_token},
          AbortSignal.any([signal,AbortSignal.timeout(8000)]))).json();
        if(!token(reply.access_token)||reply.refresh_token&&reply.refresh_token!==refresh_token)throw invalid();
        access=reply.access_token;
      }catch(error){
        if(error?.code!=='INVALID_GRANT')throw invalid();
        if(await store('Remove',saved)!==true)throw invalid('VAULT');
      }
      if(access){
        await confirm(access);
        return {access_token:access,source:'refreshed'};
      }
    }
    if(mode==='check')throw invalid('NO_GRANT');
    signal.throwIfAborted();
    const result=await interactive(signal);
    try{
      const {client_id,refresh_token,access_token}=result;
      const record=validate({version:1,origin:HA,client_id,refresh_token});
      if(!token(access_token))throw invalid();
      await confirm(access_token);
      if(mode==='remember'){
        if(await store('Create',record)!==true)throw invalid('VAULT');
        return {access_token,source:'remembered'};
      }
      return {access_token,source:'temporary',refresh_token};
    }catch(err){
      if(token(result?.refresh_token))await revoke(result.refresh_token).catch(()=>{});
      throw err;
    }
  }
  async function close(result){
    const refresh=result.refresh_token;
    delete result.access_token;
    delete result.refresh_token;
    if(refresh)await revoke(refresh).catch(()=>{});
  }
  async function forget(serviceReady){
    const record=await store('Read');
    if(!record)return 'absent';
    validate(record);
    if(await store('Remove',record)!==true)throw invalid('VAULT');
    if(serviceReady){
      try{await revoke(record.refresh_token);return 'revoked';}catch{}
    }
    return 'removed_locally';
  }
  return {obtain,close,forget};
}
