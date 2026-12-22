import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {motionPython} from './motion.mjs';

const script=fileURLToPath(new URL('./fit.py',import.meta.url));

// Uses the optional OpenCV from Setup-Motion.ps1. Pictures stay off disk and the command line.
export function shrink(pictures,budget,signal){
  return new Promise((resolve,reject)=>{
    let text='';
    const child=spawn(motionPython,['-I',script],{windowsHide:true,signal,timeout:20000,stdio:['pipe','pipe','ignore']});
    child.stdout.setEncoding('utf8').on('data',more=>{text+=more;});
    child.stdin.on('error',()=>{});
    child.on('error',reject);
    child.on('close',()=>{try{resolve(JSON.parse(text));}catch{reject(Error('Pictures could not be shrunk.'));}});
    child.stdin.end(JSON.stringify({budget,pictures}));
  });
}

// Claude on the web takes about 150,000 characters per answer. Shrink the pictures in a
// longer one. Without OpenCV, keep the newest and the oldest and leave others out.
export async function fitAnswer(answer,{limit=140000,resize=shrink,signal}={}){
  const size=JSON.stringify(answer).length;
  const pictures=(answer.content??[]).filter(c=>c.type==='image');
  if(size<=limit||!pictures.length)return answer;
  const rest=size-pictures.reduce((n,p)=>n+p.data.length,0);
  try{
    const budget=Math.floor((limit-rest)/pictures.length*3/4)-3;
    const small=await resize(pictures.map(p=>p.data),budget,signal);
    const next=new Map(pictures.map((p,n)=>[p,{...p,data:small[n]}]));
    return {...answer,content:answer.content.map(c=>next.get(c)??c)};
  }catch{
    signal?.throwIfAborted();
    const keep=new Set();
    let left=limit-rest;
    for(const p of [pictures.at(-1),pictures[0],...pictures.slice(1,-1)]){
      if(keep.has(p)||keep.size&&p.data.length>left)continue;
      keep.add(p);
      left-=p.data.length;
    }
    const gone=pictures.length-keep.size;
    return {...answer,content:[...answer.content.filter(c=>c.type!=='image'||keep.has(c)),
      ...(gone?[{type:'text',text:gone+' of '+pictures.length+' pictures left out to fit.'}]:[])]};
  }
}
