// Separate owner utility. No MCP tool can change the speaker level.
import {checkSpeakerLevel,adjustSpeakerLevel} from './stock.mjs';
const args=process.argv.slice(2);
try{
  if(!args.length)console.log(await checkSpeakerLevel());
  else if(args.length===3&&args[0]==='--change'&&args.slice(1).every(s=>/^(?:[0-9]|10)$/.test(s))){
    const result=await adjustSpeakerLevel(Number(args[1]),Number(args[2]));
    console.log(result);
    if(!result.verified)process.exitCode=1;
  }else{
    console.error('Use node speaker.mjs to read or node speaker.mjs --change EXPECTED TARGET.');
    process.exitCode=2;
  }
}catch{
  console.error('Could not confirm volume. Read the current level before making any other change.');
  process.exitCode=1;
}
