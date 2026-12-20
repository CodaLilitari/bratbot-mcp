import {join} from 'node:path';
import {existsSync,unlinkSync,writeFileSync} from 'node:fs';

// The expiry also identifies a single session across MCP reconnects. Creating
// a new window never preempts an active trial. No login material is stored.
export function controlWindow(expiresAt,directory=join(process.env.LOCALAPPDATA,'BratbotMCP')){
  if(!Number.isSafeInteger(expiresAt))throw new TypeError('Invalid expiry.');
  const active=join(directory,'bratbot-turn.active');
  const claimed=join(directory,'tap-'+expiresAt+'.used');
  let consumed=false;
  function status(){
    const remaining=expiresAt-Date.now();
    const spent=consumed||existsSync(claimed);
    const busy=existsSync(active);
    return {spent,busy,available:!spent&&!busy&&remaining>=5000&&remaining<=60000};
  }
  async function run(fn){
    if(!status().available)throw new Error('One-shot window unavailable.');
    writeFileSync(active,String(expiresAt),{flag:'wx'});
    try{
      writeFileSync(claimed,'reserved before connection\n',{flag:'wx'});
      consumed=true;
      return await fn();
    }finally{
      unlinkSync(active);
    }
  }
  return {status,run};
}
