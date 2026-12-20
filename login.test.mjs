import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {runtime} from './runtime.mjs';
import {signIn,publicError,loadClient,dialog} from './stock.mjs';
import {EventEmitter} from 'node:events';

test('Windows dialog script loads with no user interaction', {skip:process.platform!=='win32'},async()=>{
  assert.equal(await dialog('Check'),true);
});

const {EcovacsAPI}=loadClient();
test('SDK restores only the matching client session, without a password or another email',async()=>{
  let exchanged=0;
  class Account extends EcovacsAPI {
    async completeLogin(){exchanged++;return 'ready';}
    async devices(){return [{nick:'Bratbot',class:'1b23du'}];}
    getDeviceObj(){return new EventEmitter();}
    async callVerificationApi(){assert.fail('No password or verification requested');}
  }
  const appId='test-installation';
  const api=new Account(Account.getDeviceId(appId,0),'US');
  await api.loginWithAccountToken('fake-user','fake-token');
  const prompts=[];
  const prompt=async mode=>{
    prompts.push(mode);
    return {country:'US',session:api.getAccountSession()};
  };
  await signIn(prompt,{EcovacsAPI:Account},appId,true);
  await assert.rejects(signIn(prompt,{EcovacsAPI:Account},'other-installation',true),/expired or mismatched/);
  assert.equal(exchanged,2);
  assert.deepEqual(prompts,['Saved','Saved']);
});
const axios=createRequire(runtime.resolve('ecovacs-deebot'))('axios').default;
const publicKey=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({type:'spki',format:'der'}).toString('base64');
for(const scenario of ['challenge','denied','cancel','direct','wrong-code','missing-receipt']){
  test('mocked owner HTTPS sign-in '+scenario,async t=>{
    const original=axios.defaults.adapter;
    t.after(()=>{axios.defaults.adapter=original;});
    const calls=[],prompts=[];
    let finished=false;
    class Account extends EcovacsAPI {
      async completeLogin(value){assert.equal(value,'fake-access');finished=true;return 'ready';}
      async devices(){assert.ok(finished);return [{class:'1vxt52',nick:'Bratbot'}];}
      getDeviceObj(){return new EventEmitter();}
    }
    const login={uid:'user-fixture',accessToken:'fake-access'};
    const challenge={loginResult:'HIGH_RISK',riskTicket:'fake-challenge'};
    axios.defaults.adapter=async config=>{
      const url=new URL(config.url);
      const name=url.pathname.split('/').at(-1);
      calls.push(name);
      assert.equal(url.protocol,'https:');
      assert.equal(url.pathname.startsWith('/v2/private/'),['login2','loginByRiskVerify'].includes(name));
      assert.ok(!config.params.toString().includes('fixture-secret'));
      let data;
      if(name==='getConfig')data=[{key:'PUBLIC.KEY.CONFIG',value:JSON.stringify({publicKey})}];
      else if(name==='login2')data=scenario==='direct'?login:challenge;
      else if(name==='sendEmailVerifyCode'){
        if(scenario==='denied')return {config,status:200,data:{code:'0003',msg:'must-hide'}};
        data=scenario==='missing-receipt'?{}:{verifyId:'fake-receipt'};
      } else if(name==='loginByRiskVerify'){
        assert.equal(config.params.get('verifyCode'),'000000');
        if(scenario==='wrong-code')return {config,status:200,data:{code:'1012',msg:'must-hide'}};
        data=login;
      } else assert.fail('unexpected service call');
      return {config,status:200,data:{code:'0000',data}};
    };
    const prompt=async mode=>{
      prompts.push(mode);
      if(mode==='Login')return {account:'test@example.invalid',input:'fixture-secret',country:'US'};
      if(mode==='Verify'&&scenario==='cancel')throw new Error('must-hide');
      if(mode==='Code')return {input:' 000000 '};
      return {};
    };
    const attempt=signIn(prompt,{EcovacsAPI:Account});
    if(['direct','challenge'].includes(scenario)){
      await attempt;
      assert.equal(finished,true);
    } else {
      const expected={denied:'Service code 0003',cancel:'failed', 'wrong-code':'Service code 1012',
        'missing-receipt':'No email receipt'}[scenario];
      await assert.rejects(attempt,e=>publicError(e).includes(expected)&&!publicError(e).includes('must-hide'));
      assert.equal(finished,false);
    }
    assert.deepEqual(calls,['getConfig','login2',...(['cancel','direct'].includes(scenario)?[]:['sendEmailVerifyCode']),
      ...(['challenge','wrong-code'].includes(scenario)?['loginByRiskVerify']:[])]);
    assert.equal(prompts.includes('Code'),['challenge','wrong-code'].includes(scenario));
  });
}
