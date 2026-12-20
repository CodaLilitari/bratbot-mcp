// Open only the local integration setup page. HA must already be running.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join} from 'node:path';
import {localService} from './ha-viewer.mjs';

const run=promisify(execFile);
const page='http://127.0.0.1:18123/config/integrations/dashboard/add?domain=ecovacs_live';
export async function setupCamera(signal){
  const shell=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const options={signal,windowsHide:true,timeout:95000,maxBuffer:4096};
  try {
    if(!await localService(signal))throw Error();
    signal.throwIfAborted();
    await run(shell,['-NoProfile','-NonInteractive','-Command',
      "Start-Process -FilePath '"+page+"' -ErrorAction Stop"],{...options,timeout:12000});
    return 'setup';
  }catch{throw Object.assign(Error('Could not open the local camera setup.'),{code:'NOT_RUNNING'});}
}
