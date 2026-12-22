import {grantsUsing,viewerLogin} from './native/ha-viewer.mjs';
const [action,option,...extra]=process.argv.slice(2);
const print=action==='remember'&&option==='--print';
if(extra.length||option!==undefined&&!print||!['remember','check','forget'].includes(action)){
  console.error('Use node viewer-login.mjs remember [--print] | check | forget');
  process.exitCode=2;
}else{
  if(action==='remember')console.log('Remember Bratbot viewer access for this Windows account. Complete the local Home Assistant browser prompt if shown.');
  // The address works once and only on this PC. It waits an hour for someone to come to it.
  const minutes=action!=='remember'?1/3:print?60:6;
  const provider=print?grantsUsing(url=>console.log('Open on this PC: '+url)):undefined;
  try{
    const result=await viewerLogin(action,AbortSignal.timeout(minutes*60000),provider);
    console.log(JSON.stringify(result));
    if(result==='removed_locally'){
      console.error('Removed on this PC. Server revocation unconfirmed. Review Home Assistant profile sessions.');
      process.exitCode=3;
    }
  }catch(err){
    console.error(({NOT_LINKED:'Check the dedicated Home Assistant process and Bratbot registration.',
      VAULT:'Windows could not use the saved viewer grant.',
      NO_GRANT:'No valid viewer grant saved. Run node viewer-login.mjs remember.'})[err?.code]??
      'Viewer sign-in or read-only status check failed. No device operation requested.');
    process.exitCode=1;
  }
}
