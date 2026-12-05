import assert from 'node:assert/strict';
import {FACEBOOK_SCOPES,FacebookOAuthClient,facebookGateway} from '../packages/providers/facebook-oauth.js';
export function facebookProvider(){
  const config={clientId:'123456789',clientSecret:'fixture-facebook-secret',redirectUri:'https://oauth.sosiolab.invalid/oauth/facebook/callback'},calls:string[]=[];
  const state={pageId:'10234567891234567',secondPageId:'10234567891234568',subjectId:'29205364892481529',profileId:undefined as string|undefined,appId:config.clientId,scopes:[...FACEBOOK_SCOPES] as string[],tasks:['CREATE_CONTENT','ANALYZE'],transport:false,authFailure:false,paging:false,granular:undefined as {scope:string;target_ids?:string[]}[]|undefined};
  const client=new FacebookOAuthClient(async(url,init)=>{
    calls.push(url.pathname);assert.equal(url.origin,'https://graph.facebook.com');assert.equal(init.redirect,'error');assert.equal(init.method,'GET');
    if(state.transport)throw new Error('fixture-private-provider-detail');if(state.authFailure)return new Response(JSON.stringify({error:{code:190,message:'fixture-private-provider-detail'}}),{status:401});
    const json=(v:unknown)=>new Response(JSON.stringify(v));
    if(url.pathname==='/v26.0/oauth/access_token')return json(url.searchParams.get('grant_type')==='fb_exchange_token'?{access_token:'fixture-user-long',token_type:'bearer',expires_in:5184000}:{access_token:'fixture-user-short',token_type:'bearer',expires_in:7200});
    const bearer=(init.headers as Record<string,string>).Authorization;assert.ok(bearer);
    if(url.pathname==='/v26.0/debug_token'){
      assert.equal(bearer,`Bearer ${config.clientId}|${config.clientSecret}`);const page=url.searchParams.get('input_token')?.startsWith('fixture-page-');
      return json({data:{is_valid:true,type:page?'PAGE':'USER',app_id:state.appId,user_id:state.subjectId,...(page?{profile_id:state.profileId??url.searchParams.get('input_token')!.slice('fixture-page-'.length)}:{}),scopes:state.scopes,expires_at:page?0:Math.floor(Date.now()/1000)+5184000,data_access_expires_at:Math.floor(Date.now()/1000)+7776000,...(state.granular?{granular_scopes:state.granular}:{})}});
    }
    if(url.pathname===`/v26.0/${state.subjectId}/accounts`){
      assert.equal(bearer,'Bearer fixture-user-long');assert.equal(url.searchParams.get('fields'),'id,name,access_token,tasks');assert.ok(url.searchParams.get('appsecret_proof'));
      const next=url.searchParams.get('after');return json({data:[{id:next?state.secondPageId:state.pageId,name:next?'Page Contoh B':'Page Contoh A',access_token:`fixture-page-${next?state.secondPageId:state.pageId}`,tasks:state.tasks}],...(state.paging&&!next?{paging:{cursors:{after:'fixture_cursor'},next:'https://attacker.invalid/?access_token=must-not-follow'}}:{})});
    }
    assert.equal(url.pathname,'/v26.0/me');assert.equal(url.searchParams.get('fields'),'id,name');return json({id:bearer.slice('Bearer fixture-page-'.length),name:'Page Contoh A'});
  });
  return {state,client,config,calls,gateway:facebookGateway(client,config)};
}
