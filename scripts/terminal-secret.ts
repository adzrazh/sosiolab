import {stdin,stdout} from 'node:process';
export async function terminalSecret(label:string):Promise<string>{
 if(!stdin.isTTY)throw new Error('interactive_terminal_required');
 stdout.write(label);stdin.setRawMode(true);stdin.resume();let value='';
 return new Promise((resolve,reject)=>{
  const onData=(buffer:Buffer)=>{for(const char of buffer.toString()){
   if(char==='\r'||char==='\n'||char==='\u0003'){stdin.off('data',onData);stdin.setRawMode(false);stdin.pause();stdout.write('\n');if(char==='\u0003')reject(new Error('cancelled'));else resolve(value);return;}
   if(char==='\u007f'||char==='\b')value=value.slice(0,-1);else if(value.length<256)value+=char;
  }};stdin.on('data',onData);
 });
}
