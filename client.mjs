import { fileURLToPath } from 'node:url';
import { runtime } from './runtime.mjs';

export async function launch(mode,expiresAt,{memory=false,savedOnly=false,transcriptOnly=false,askToDrive=false,voice}={}){
  const conversation=mode==='--conversation'||mode==='--conversation-drive';
  if((memory||transcriptOnly)&&!conversation)throw new Error('Memory and transcripts require a conversation mode.');
  const options=[...(memory?['--memory']:[]),...(savedOnly?['--saved-only']:[]),...(transcriptOnly?['--transcript-only']:[]),
    ...(askToDrive?['--ask-to-drive']:[]),
    ...(voice?['--voice='+voice]:[])];
  if(mode==='--supervised'&&!Number.isSafeInteger(expiresAt))throw new Error('Supply a single-use expiry.');
  const {Client}=runtime('@modelcontextprotocol/sdk/client/index.js');
  const {StdioClientTransport}=runtime('@modelcontextprotocol/sdk/client/stdio.js');
  const server=fileURLToPath(new URL('./server.mjs', import.meta.url));
  const client=new Client({name:'bratbot-check',version:'0.1.0'});
  const transport=new StdioClientTransport({
    command:process.execPath,args:mode==='--supervised'?[server,mode,String(expiresAt)]:[server,mode,...options],
    env:{LOCALAPPDATA:process.env.LOCALAPPDATA,SystemRoot:process.env.SystemRoot,NODE_ENV:'production',
      ...(conversation||mode==='--windows-view'?{...(process.env.APPDATA?{APPDATA:process.env.APPDATA}:{}),USERPROFILE:process.env.USERPROFILE}:{})},
    stderr:'ignore'
  });
  await client.connect(transport);
  return {client,call:(name,args={})=>client.callTool({name,arguments:args},undefined,
      {timeout:name==='bratbot_connect'?1320000:mode==='--windows-view'||conversation?510000:90000})};
}
