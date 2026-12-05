import {test} from 'node:test';
import assert from 'node:assert/strict';
import {matchingPrivateChat,telegramSetupRequest} from '../scripts/telegram-chat-id.js';
test('Telegram pairing accepts only fresh matching private owner messages',()=>{
 const now=Math.floor(Date.now()/1000),command='/start sosiolab_fixture';
 const good={update_id:1,message:{date:now,text:command,from:{id:42,is_bot:false},chat:{id:42,type:'private'}}};
 assert.equal(matchingPrivateChat([good],command,now),'42');
 for(const message of [
  {...good.message,text:'/start wrong'}, {...good.message,date:now-1},
  {...good.message,chat:{id:42,type:'group'}}, {...good.message,from:{id:43,is_bot:false}},
  {...good.message,from:{id:42,is_bot:true}}, {...good.message,date:now+3600},
 ])assert.equal(matchingPrivateChat([{message}],command,now),null);
 assert.throws(()=>matchingPrivateChat([good,{message:{...good.message,from:{id:43,is_bot:false},chat:{id:43,type:'private'}}}],command,now));
});
test('Telegram discovery bounds responses and suppresses token-bearing transport failures',async()=>{
 const token='123456:abcdefghijklmnopqrstuvwxyz';let calls=0;
 const transport:typeof fetch=async(url,options)=>{calls++;assert.equal(new URL(String(url)).host,'api.telegram.org');assert.equal(options?.redirect,'error');return new Response(JSON.stringify({ok:true,result:[]}));};
 assert.deepEqual(await telegramSetupRequest(token,'getUpdates',{},transport),[]);
 assert.equal(await telegramSetupRequest('invalid','getMe',{},transport),null);assert.equal(calls,1);
 assert.equal(await telegramSetupRequest(token,'getMe',{},async()=>{throw new Error(`private ${token}`);}),null);
 for(const response of [new Response('{}',{status:401}),new Response('x'.repeat(65537)),new Response('{bad json'),new Response('{"ok":false}')])assert.equal(await telegramSetupRequest(token,'getMe',{},async()=>response),null);
});
