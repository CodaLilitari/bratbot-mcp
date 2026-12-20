// Use authenticated HA WebSocket lookups for just the four configured entities.
// Never enumerate other devices. Reject mixed integration or device ownership.
export const camera='camera.bratbot_live_view';
export const sensor='sensor.bratbot_live_view_status';
export const start='button.bratbot_start_live_view';
export const stop='button.bratbot_stop_live_view';
const names=[camera,sensor,start,stop];
export const origin='http://127.0.0.1:18123';

export async function checkRegistry(access,signal,Socket=WebSocket){
  const limit=AbortSignal.any([signal,AbortSignal.timeout(6000)]);
  limit.throwIfAborted();
  const socket=new Socket(origin.replace('http:', 'ws:')+'/api/websocket');
  let abort;
  try{
    return await new Promise(resolve=>{
      let stage='auth_required',index=0,device,entry;
      const finish=ok=>{
        socket.onmessage=null;
        resolve(ok);
      };
      abort=()=>finish(false);
      socket.onerror=socket.onclose=abort;
      limit.addEventListener('abort',abort,{once:true});
      if(limit.aborted)return abort();
      socket.onmessage=({data})=>{
        try{
          if(typeof data!=='string'||data.length>65536)return abort();
          const reply=JSON.parse(data);
          if(reply.type!==stage)return abort();
          if(stage==='auth_required'){
            stage='auth_ok';
            socket.send(JSON.stringify({type:'auth',access_token:access}));
            return;
          }
          if(stage==='result'){
            const row=reply.result;
            if(reply.id!==index+1||reply.success!==true||row?.entity_id!==names[index]||
              row.platform!=='ecovacs_live'||row.disabled_by!==null||
              typeof row.device_id!=='string'||!row.device_id||
              typeof row.config_entry_id!=='string'||!row.config_entry_id)return abort();
            device??=row.device_id;entry??=row.config_entry_id;
            if(device!==row.device_id||entry!==row.config_entry_id)return abort();
            if(++index===names.length)return finish(true);
          }
          stage='result';
          socket.send(JSON.stringify({id:index+1,type:'config/entity_registry/get',entity_id:names[index]}));
        }catch{abort();}
      };
    });
  }finally{
    limit.removeEventListener('abort',abort);
    socket.close();
  }
}
