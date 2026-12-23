import {createHash,createHmac,randomBytes,randomInt,timingSafeEqual} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {runtime} from './runtime.mjs';

const {InvalidClientMetadataError,InvalidGrantError,InvalidTargetError,InvalidTokenError}=
  runtime('@modelcontextprotocol/sdk/server/auth/errors.js');

// Claude's hosted apps receive the result of a sign-in here. Nothing else can pair.
export const callbacks=Object.freeze(['https://claude.ai/api/mcp/auth_callback','https://claude.com/api/mcp/auth_callback']);
// Every Claude account registers as this one public client, which holds no secret. So
// there is nothing to remember, and a stranger has nothing to fill up.
const claude=Object.freeze({client_id:'claude',client_name:'Claude',redirect_uris:callbacks,
  token_endpoint_auth_method:'none',grant_types:['authorization_code','refresh_token'],response_types:['code']});
// Pin the one public client and callback in https://chatgpt.com/oauth/client.json.
// The ChatGPT listener advertises RFC 9207 and sends the issuer on every redirect.
export const chatGPTClient=Object.freeze({...claude,client_id:'https://chatgpt.com/oauth/client.json',
  client_name:'ChatGPT',redirect_uris:Object.freeze(['https://chatgpt.com/connector_platform_oauth_redirect'])});
const minute=60000,hour=60*minute,day=24*hour;
const secret=()=>randomBytes(32).toString('base64url');
const digest=value=>createHash('sha256').update(String(value)).digest('base64url');
const same=(a,b)=>timingSafeEqual(Buffer.from(a),Buffer.from(b));

// One host account per file. A person reads a code from a window on the PC and
// types it on the page the host opens. The code works once, for ten minutes, for five
// tries. Only fingerprints of the tokens are saved. Pairing again ends the earlier one.
export function pairing({resource,file,now=()=>Date.now(),changed=()=>{},codeMs=10*minute,tries=5,chatGPT=false}){
  const client=chatGPT?chatGPTClient:claude;
  let grant=null,open=null;
  try{
    const saved=JSON.parse(readFileSync(file,'utf8'));
    if(saved?.resource===resource&&(saved.client??'claude')===client.client_id&&saved.grant)grant=saved.grant;
  }catch{}
  const issued=new Map(),key=randomBytes(32);
  function save(next){
    grant=next;
    mkdirSync(dirname(file),{recursive:true});
    const draft=file+'.'+process.pid+'.tmp';
    writeFileSync(draft,JSON.stringify({resource,client:client.client_id,grant})+'\n',{mode:0o600});
    renameSync(draft,file);
    changed();
  }
  // The page carries its own request, signed here, so an open page needs no memory.
  const mark=text=>createHmac('sha256',key).update(text).digest('base64url');
  function seal(request){
    const text=Buffer.from(JSON.stringify(request)).toString('base64url');
    return text+'.'+mark(text);
  }
  function unseal(id){
    const [text,signed='']=String(id).split('.');
    if(!same(digest(signed),digest(mark(text))))return null;
    const request=JSON.parse(Buffer.from(text,'base64url').toString());
    return now()<request.until?request:null;
  }
  const current=()=>open&&now()<open.until?open:null;
  function tokens(){
    const access=secret(),refresh=secret();
    save({since:grant?.since??now(),
      // A reply can get lost on the way. The previous pair stays good for a moment.
      access:[{is:digest(access),until:now()+hour},...(grant?.access??[]).map(a=>({...a,until:Math.min(a.until,now()+5*minute)}))].slice(0,3),
      refresh:[{is:digest(refresh),until:now()+60*day},...(grant?.refresh??[]).slice(0,1).map(r=>({...r,until:Math.min(r.until,now()+minute)}))]});
    return {access_token:access,token_type:'bearer',expires_in:hour/1000,refresh_token:refresh,scope:'bratbot'};
  }
  const valid=(list,token)=>{
    const seen=digest(token);
    return (list??[]).find(entry=>now()<entry.until&&same(entry.is,seen));
  };
  const target=wanted=>{if((chatGPT||wanted)&&wanted?.href!==resource)throw new InvalidTargetError('This server is '+resource);};
  function spend(code){
    const entry=issued.get(digest(code));
    if(!entry||now()>=entry.until)throw new InvalidGrantError('This sign-in is over. Pair again.');
    return entry;
  }
  return {
    chatGPT,
    newCode(){
      open={code:String(randomInt(1e8)).padStart(8,'0'),until:now()+codeMs,left:tries};
      changed();
    },
    // What the window on the PC shows.
    view:()=>({code:current()?.code??null,until:open?.until??null,paired:!!grant,since:grant?.since??null}),
    forget(){open=null;issued.clear();save(null);},
    // The page has sent a code. Never says how close it was.
    enter(id,typed){
      const request=unseal(id),code=current();
      if(!request)return {gone:true};
      if(!code)return {again:'No code is open. Press New code in the Bratbot window on the PC.'};
      if(!same(digest(String(typed).replace(/\D/g,'')),digest(code.code))){
        if(--code.left<1){open=null;changed();}
        return {again:open?'That code did not match.':'Too many tries. Press New code in the Bratbot window on the PC.'};
      }
      open=null;
      const answer=secret();
      issued.set(digest(answer),{redirect:request.redirect,challenge:request.challenge,until:now()+minute});
      changed();
      const back=new URL(request.redirect);
      back.searchParams.set('code',answer);
      if(chatGPT)back.searchParams.set('iss',new URL(resource).origin+'/');
      if(request.state!==undefined)back.searchParams.set('state',request.state);
      return {redirect:back.href};
    },
    provider:{
      clientsStore:{
        getClient:id=>id===client.client_id?client:undefined,
        registerClient({redirect_uris}){
          if(chatGPT||!redirect_uris?.length||!redirect_uris.every(uri=>callbacks.includes(uri)))
            throw new InvalidClientMetadataError('Only the selected web client can pair with this server.');
          return {...claude,redirect_uris};
        }
      },
      async authorize(_,{redirectUri,state,codeChallenge,resource:wanted,scopes},res){
        target(wanted);
        if(chatGPT&&(!client.redirect_uris.includes(redirectUri)||!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge)||
          scopes?.some(s=>s!=='bratbot'&&s!=='offline_access')))throw new InvalidGrantError('Check the callback, challenge and scope.');
        sendPage(res,seal({redirect:redirectUri,state,challenge:codeChallenge,until:now()+10*minute}),'',200,chatGPT);
      },
      async challengeForAuthorizationCode(_,code){return spend(code).challenge;},
      async exchangeAuthorizationCode(_,code,verifier,redirectUri,wanted){
        const entry=spend(code);
        issued.delete(digest(code));
        if(redirectUri!==undefined&&redirectUri!==entry.redirect)throw new InvalidGrantError('This sign-in is over. Pair again.');
        target(wanted);
        grant=null;
        return tokens();
      },
      async exchangeRefreshToken(_,token,scopes,wanted){
        target(wanted);
        if(!valid(grant?.refresh,token))throw new InvalidGrantError('This pairing has ended. Pair again.');
        return tokens();
      },
      async verifyAccessToken(token){
        const entry=valid(grant?.access,token);
        if(!entry)throw new InvalidTokenError('Not paired, or the token has expired.');
        return {token,clientId:client.client_id,scopes:['bratbot'],expiresAt:Math.floor(entry.until/1000),resource:new URL(resource)};
      },
      async revokeToken(_,{token}){
        if(valid(grant?.access,token)||valid(grant?.refresh,token))save(null);
      }
    }
  };
}

const escape=text=>String(text).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
// One plain page with no script. It loads nothing from anywhere.
export function sendPage(res,id,message='',status=200,chatGPT=false){
  const host=chatGPT?'ChatGPT':'Claude';
  res.status(status).set({'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY',
    'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' "+(chatGPT?'https://chatgpt.com':'https://claude.ai https://claude.com')
  }).send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pair with Bratbot</title>
<style>body{font:17px/1.5 system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1.25rem;color:#1c1c1c;background:#fafafa}h1{font-size:1.5rem;margin:0 0 .5rem}
input{font:600 1.6rem/1 ui-monospace,Consolas,monospace;letter-spacing:.12em;width:100%;box-sizing:border-box;padding:.7rem;border:1px solid #8a8a8a;border-radius:.4rem;background:#fff;color:inherit}
button{font:600 1rem/1 system-ui,sans-serif;margin-top:1rem;padding:.9rem 1.2rem;border:0;border-radius:.4rem;background:#1f5f4a;color:#fff}.no{color:#a02020;font-weight:600}
@media(prefers-color-scheme:dark){body{background:#181818;color:#eee}input{background:#222;border-color:#777}.no{color:#ff9a9a}}</style>
<h1>Pair with Bratbot</h1>${message?`<p class="no">${escape(message)}</p>`:''}${id?`
<p>Type the eight digits from the Bratbot window on the PC. The ${host} account you came from can use the robot’s camera, microphone and speaker ${chatGPT?'during a visit opened on the PC':'while sharing is on'}. Driving still needs a person at the PC.</p>
<p>Go on only if you just chose to connect in your own ${host}. You will go back to ${chatGPT?'chatgpt.com':'claude.ai'}.</p>
<form method="post" action="/pair"><input type="hidden" name="id" value="${escape(id)}"><label for="c">Code</label><input id="c" name="code" inputmode="numeric" autocomplete="off" maxlength="12" required autofocus><button>Pair</button></form>`:''}</html>`);
}
