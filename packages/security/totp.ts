import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret():string {
  const bytes=randomBytes(20);let bits=0,value=0,out='';
  for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(value>>>(bits-5))&31];bits-=5;}}
  return out;
}
function decode(secret:string):Buffer {
  if(!/^[A-Z2-7]{32}$/.test(secret))throw new Error('mfa_secret_invalid');
  let bits=0,value=0;const bytes:number[]=[];
  for(const char of secret){value=(value<<5)|alphabet.indexOf(char);bits+=5;if(bits>=8){bytes.push((value>>>(bits-8))&255);bits-=8;}}
  return Buffer.from(bytes);
}
export function totpCode(secret:string,step:number,digits=6):string {
  if(!Number.isSafeInteger(step)||step<0||![6,8].includes(digits))throw new Error('mfa_input_invalid');
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));
  const hash=createHmac('sha1',decode(secret)).update(counter).digest();const offset=hash[19]&15;
  return String((hash.readUInt32BE(offset)&0x7fffffff)%10**digits).padStart(digits,'0');
}
export function matchTotp(secret:string,code:unknown,now:Date,lastStep=-1):number|null {
  if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;
  const step=Math.floor(now.getTime()/30000);let matched:number|null=null;
  for(const candidate of [step-1,step,step+1])if(candidate>=0){
    const equal=timingSafeEqual(Buffer.from(code),Buffer.from(totpCode(secret,candidate)));
    if(equal&&candidate>lastStep)matched=candidate;
  }
  return matched;
}
