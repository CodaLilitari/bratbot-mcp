// Spellings for names a voice misreads. Kept on this PC, never in the project.
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {pathToFileURL} from 'node:url';

const store=()=>join(process.env.LOCALAPPDATA||'','BratbotMCP','say-as.json');
const word=text=>typeof text==='string'&&/^[\p{L}\p{M}]{1,40}$/u.test(text);

// Skip anything malformed. A damaged list must never silence a spoken line.
export function spellings(file=store()){
  try{
    return new Map(Object.entries(JSON.parse(readFileSync(file,'utf8')))
      .filter(([name,sound])=>word(name)&&word(sound)).map(([name,sound])=>[name.toLowerCase(),sound]));
  }catch{return new Map();}
}
// Whole words only, so a possessive keeps its ending. One pass, no chains.
export const respell=(text,names=spellings())=>
  text.replace(/[\p{L}\p{M}]+/gu,token=>names.get(token.toLowerCase())??token);

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const [action='list',name,sound,...extra]=process.argv.slice(2);
  const wanted={list:[],set:[name,sound],remove:[name]}[action];
  const given=[name,sound].filter(value=>value!==undefined);
  if(!wanted||extra.length||given.length!==wanted.length||!wanted.every(word)){
    console.error('Use node say-as.mjs list | set NAME SOUND | remove NAME, with one word of letters for each');
    process.exit(2);
  }
  const names=spellings();
  if(action==='set')names.set(name.toLowerCase(),sound);
  if(action==='remove')names.delete(name.toLowerCase());
  if(action!=='list'){
    mkdirSync(dirname(store()),{recursive:true});
    writeFileSync(store(),JSON.stringify(Object.fromEntries(names),null,2)+'\n');
  }
  console.log([...names].map(([written,spoken])=>written+' is spoken as '+spoken).join('\n')||'No spellings yet.');
}
