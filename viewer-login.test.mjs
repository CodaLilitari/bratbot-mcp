import test from 'node:test';
import assert from 'node:assert/strict';
import {origin as HA,sensor} from './native/registry.mjs';
import {viewerGrants,postForm} from './native/viewer-login.mjs';
import {grantsUsing,viewerLogin} from './native/ha-viewer.mjs';

const signal=new AbortController().signal;
const client_id='http://127.0.0.1:42359/';
const demo={client_id,access_token:'dummy-temporary-access',refresh_token:'dummy-rotatable-grant'};
function fixture(){
  const f={opens:0,reads:0,posts:[],verified:[]};
  const store=async(mode,row)=>{
    if(mode==='Read'){f.reads++;return f.row;}
    if(mode==='Remove'){assert.deepEqual(f.row,row);f.row=null;return true}
    if(f.denyWrite)return false;
    assert.equal(mode,'Create');assert.ok(!f.row);f.row=row;return true;
  };
  const post=async(path,params)=>{
    f.posts.push({path,params});
    if(f.fail)throw Object.assign(Error('private'),{code:f.fail});
    return {json:async()=>({access_token:'dummy-new-access-token'})};
  };
  const verify=async access=>{
    f.verified.push(access);
    if(f.registryError)throw Error('private');
    return !f.unlinked;
  };
  f.fresh=()=>viewerGrants(async()=>{f.opens++;return {...demo}},{store,post,verify});
  return f;
}
test('a printed sign-in address stays on this PC and ignores a forged reply',async()=>{
  const stop=new AbortController(),shown=Promise.withResolvers();
  const pending=grantsUsing(shown.resolve,{store:async()=>null}).obtain(stop.signal,'remember');
  const page=new URL(await shown.promise),back=new URL(page.searchParams.get('redirect_uri'));
  assert.equal(page.origin+page.pathname,'http://127.0.0.1:18123/auth/authorize');
  assert.equal(page.searchParams.get('code_challenge_method'),'S256');
  assert.equal(back.hostname,'127.0.0.1');
  assert.equal((await fetch(back+'?code=x&state=forged')).status,404);
  stop.abort();
  await assert.rejects(pending,{code:'SIGN_IN'});
});

test('only explicit enrollment persists and a new viewer reuses the exact initial client ID',async()=>{
  const f=fixture(),a=f.fresh();
  await assert.rejects(a.obtain(signal,'check'),{code:'NO_GRANT'});
  assert.equal(f.opens,0);
  const created=await a.obtain(signal,'remember');
  assert.equal(created.source,'remembered');
  assert.deepEqual(f.row,{version:1,origin:HA,client_id,refresh_token:demo.refresh_token});
  await a.close(created);
  const b=f.fresh(),next=await b.obtain(signal);
  assert.equal(next.source,'refreshed');
  assert.equal(next.refresh_token,undefined);
  await b.close(next);
  assert.equal(next.access_token,undefined);
  assert.equal(f.opens,1);
  assert.deepEqual(f.verified,[demo.access_token,'dummy-new-access-token']);
  assert.deepEqual(f.posts,[{path:'/auth/token',params:{grant_type:'refresh_token',client_id,refresh_token:demo.refresh_token}}]);
  assert.equal(await b.forget(true),'revoked');
  assert.equal(f.posts.at(-1).path,'/auth/revoke');assert.equal(f.row,null);
});
test('temporary sign-in revokes at close, does not create a grant, and sign-out can run offline',async()=>{
  const f=fixture(),a=f.fresh();
  const result=await a.obtain(signal);assert.equal(result.source,'temporary');
  await a.close(result);await a.close(result);assert.equal(f.posts.length,1);
  assert.equal(await a.forget(true),'absent');
  await a.obtain(signal,'remember');
  assert.equal(await a.forget(false),'removed_locally');
  assert.equal(f.posts.length,1);assert.equal(f.row,null);
});
test('outage preserves the grant, definite revocation clears it, check never opens a browser',async()=>{
  const f=fixture(),a=f.fresh();
  await a.obtain(signal,'remember');
  f.fail='ECONNRESET';
  await assert.rejects(a.obtain(signal),{code:'SIGN_IN'});
  assert.ok(f.row);assert.equal(f.opens,1);
  f.fail='INVALID_GRANT';
  await assert.rejects(a.obtain(signal,'check'),{code:'NO_GRANT'});
  assert.equal(f.row,null);assert.equal(f.opens,1);
});
test('reject a foreign service, malformed client ID, extra fields or cancellation before any POST',async()=>{
  const f=fixture(),a=f.fresh();
  await a.obtain(signal,'remember');
  const good=f.row;
  for(const change of [{origin:'http://remote.invalid'},{access_token:'extra'},{client_id:'http://127.0.0.1:91234/'},
    {client_id:'http://127.0.0.1:4567/path'},{client_id:[client_id]},{refresh_token:'broken'}]){
    f.row={...good,...change};
    await assert.rejects(a.obtain(signal),{code:'VAULT'});
  }
  await assert.rejects(a.obtain(AbortSignal.abort()),{name:'AbortError'});
  assert.equal(f.opens,1);assert.equal(f.posts.length,0);
});
test('registry failure blocks temporary and remembered grants and revokes newly issued grants',async()=>{
  for(const mode of ['open','remember']){
    for(const fault of ['unlinked','registryError']){
      const f=fixture();
      f[fault]=true;
      await assert.rejects(f.fresh().obtain(signal,mode),{code:'NOT_LINKED'});
      assert.deepEqual(f.verified,[demo.access_token]);
      assert.deepEqual(f.posts,[{path:'/auth/revoke',params:{token:demo.refresh_token}}]);
      assert.equal(f.row,undefined);
    }
  }
});
test('registry failure also blocks refreshed access without deleting or replacing a saved grant',async()=>{
  const f=fixture(),a=f.fresh();
  await a.close(await a.obtain(signal,'remember'));
  const saved=f.row;
  f.unlinked=true;
  for(const mode of ['open','check','remember']){
    await assert.rejects(f.fresh().obtain(signal,mode),{code:'NOT_LINKED'});
    assert.equal(f.row,saved);
  }
  assert.equal(f.opens,1);
  assert.deepEqual(f.posts.map(x=>x.path),Array(3).fill('/auth/token'));
  assert.deepEqual(f.verified,[demo.access_token,...Array(3).fill('dummy-new-access-token')]);
});
test('failed enrollment revokes the new browser grant and sign-out reports unconfirmed revocation',async()=>{
  const f=fixture(),a=f.fresh();
  f.denyWrite=true;
  await assert.rejects(a.obtain(signal,'remember'),{code:'VAULT'});
  assert.deepEqual(f.posts,[{path:'/auth/revoke',params:{token:demo.refresh_token}}]);
  assert.equal(f.row,undefined);
  f.denyWrite=false;
  await a.close(await a.obtain(signal,'remember'));
  f.fail='ECONNRESET';
  assert.equal(await a.forget(true),'removed_locally');
  assert.equal(f.row,null);
});
test('login checks the service before access and only reads status after registry verification',async t=>{
  const f=fixture(),a=f.fresh(),requests=[];
  let online=false,entity_id='sensor.other';
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    requests.push(url);
    assert.equal(opts.redirect,'error');
    assert.equal(opts.cache,'no-store');
    assert.equal(opts.method??'GET','GET');
    if(url===HA+'/'){
      assert.equal(opts.headers,undefined);
      return new Response(online?'Home Assistant':'unrelated',{headers:{'Content-Type':'text/html'}});
    }
    assert.equal(url,HA+'/api/states/'+sensor);
    assert.equal(opts.headers.Authorization,'Bearer '+f.verified.at(-1));
    return Response.json({entity_id,state:'idle',attributes:{streaming:false,extra:'private'}});
  });
  for(const mode of ['check','remember']){
    await assert.rejects(viewerLogin(mode,signal,a),{code:'NOT_LINKED'});
  }
  assert.equal(f.reads,0);
  assert.equal(f.opens,0);
  online=true;
  await assert.rejects(viewerLogin('remember',signal,a),{code:'NOT_LINKED'});
  assert.equal(f.row,undefined);
  assert.equal(f.posts[0].path,'/auth/revoke');
  entity_id=sensor;
  const status={state:'idle',streaming:false,stage:'no_detail'};
  assert.deepEqual(await viewerLogin('remember',signal,a),{login:'remembered',...status});
  assert.deepEqual(await viewerLogin('check',signal,a),{login:'refreshed',...status});
  f.unlinked=true;
  await assert.rejects(viewerLogin('check',signal,a),{code:'NOT_LINKED'});
  assert.equal(requests.filter(url=>url!==HA+'/').length,3);
  assert.equal(f.opens,2);
  online=false;
  const before=f.posts.length;
  assert.equal(await viewerLogin('forget',signal,a),'removed_locally');
  assert.equal(f.posts.length,before);
  assert.equal(f.row,null);
});
test('refresh distinguishes invalid grants from other HTTP errors and disallows redirects',async t=>{
  let status,reason;
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,HA+'/auth/token');assert.equal(opts.redirect,'error');
    return Response.json({error:reason},{status});
  });
  for([status,reason] of [[401,'unauthorized'],[403,'forbidden'],[503,'unavailable'],[400,'invalid_request'],[400,'invalid_grant']]){
    await assert.rejects(postForm('/auth/token',{grant_type:'refresh_token'},signal),
      {code:reason==='invalid_grant'?'INVALID_GRANT':'SIGN_IN'});
  }
});
