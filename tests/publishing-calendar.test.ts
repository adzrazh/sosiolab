import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {Temporal} from '@js-temporal/polyfill';
import {livePilotFixture} from './live-pilot-fixture.js';
import {PublishingCalendarService} from '../packages/domain/publishing-calendar.js';
import {buildServer} from '../apps/web/server/app.js';
import {hashPassword} from '../apps/web/server/auth.js';
import {instagramWorkerFixture} from './instagram-worker-fixture.js';
import type {InjectOptions} from 'fastify';

test('calendar joins real delivery and unconsumed mock snapshots without changing data or calling providers',async t=>{
  const f=await livePilotFixture(), service=new PublishingCalendarService(f.pool);
  const day=Temporal.Now.plainDateISO('UTC'), query={brand_id:f.brand,from:day.subtract({days:1}).toString(),to:day.add({days:5}).toString(),timezone:'UTC'};
  try {
    const real=await f.delivery(), mock=await f.approve();
    const calls=f.calls.length;
    const before=(await f.pool.query('SELECT row_to_json(d) AS row FROM deliveries d ORDER BY id')).rows;
    await t.test('real schedules are not simulations and approved-only snapshots are not queued',async()=>{
      const result=await service.read(f.principal,query);
      const actual=result.entries.find(e=>e.id===real.approval.id)!, example=result.entries.find(e=>e.id===mock.approval.id)!;
      assert.equal(actual.is_mock,false);assert.equal(actual.status,'scheduled');assert.equal(actual.delivery_id,real.delivery.id);assert.equal(actual.paused,true);
      assert.equal(actual.text,'Teks fixture yang telah disetujui.');assert.equal(actual.account_name,'@fixture_threads');
      assert.equal(example.is_mock,true);assert.equal(example.status,'approved');assert.equal(example.delivery_id,null);
      assert.equal(result.truncated,false);
      assert.deepEqual(Object.keys(actual).sort(),['account_id','account_name','asset_id','brand_id','content_id','delivery_id','id','invalidated','is_mock','local_time','paused','provider','reason','remote_id','scheduled_at','status','text','timezone','title'].sort());
    });
    await t.test('brand/workspace membership and owner-only read enforced',async()=>{
      const denied=(status:number)=>(e:unknown)=>e instanceof Error&&'status' in e&&e.status===status;
      assert.equal((await service.read(f.principal,{...query,brand_id:f.otherBrand})).entries.length,0);
      await assert.rejects(service.read({...f.principal,workspaceId:randomUUID()},query),denied(403));
      await assert.rejects(service.read({...f.principal,userId:randomUUID()},query),denied(403));
      await assert.rejects(service.read({type:'ai',principalId:randomUUID(),workspaceId:f.workspace},query),denied(403));
      for(const brand_id of ['',randomUUID(),'invalid'])await assert.rejects(service.read(f.principal,{...query,brand_id}),denied(404));
    });
    await t.test('local calendar midnight uses UTC range boundaries and preserves invalidation',async()=>{
      const target=day.add({days:2}),previous=target.subtract({days:1});
      for(const time of ['16:59','17:00'])await f.editorial.approve(f.principal,mock.content.id,{expected_version:1,provider:'threads',account_id:f.account.id,local_time:`${previous}T${time}`,timezone:'UTC',reviewed_snapshot:true},randomUUID());
      const prev=await service.read(f.principal,{brand_id:f.brand,from:previous.toString(),to:previous.toString(),timezone:'Asia/Jakarta'});
      assert.ok(prev.entries.some(e=>e.local_time.endsWith('T16:59')&&e.invalidated&&e.status==='invalidated'));
      assert.equal(prev.entries.some(e=>e.local_time.endsWith('T17:00')),false);
      const current=await service.read(f.principal,{brand_id:f.brand,from:target.toString(),to:target.toString(),timezone:'Asia/Jakarta'});
      assert.ok(current.entries.some(e=>e.local_time.endsWith('T17:00')&&e.status==='approved'));
    });
    await t.test('invalid dates, reversed/oversized ranges and zones rejected',async()=>{
      for(const patch of [{from:'2026-02-30'},{from:'bad'},{to:day.subtract({days:2}).toString()},{to:day.add({days:100}).toString()},{timezone:'Not/AZone'},{timezone:'GMT'}])await assert.rejects(service.read(f.principal,{...query,...patch}),e=>e instanceof Error&&'status' in e&&e.status===422);
    });
    assert.equal(f.calls.length,calls);
    assert.deepEqual((await f.pool.query('SELECT row_to_json(d) AS row FROM deliveries d ORDER BY id')).rows,before);
    await t.test('HTTP is authenticated, private, requires a brand, and never triggers public effects',async()=>{
      const password='Fixture-'+randomUUID(),origin='http://127.0.0.1:4310';
      await f.pool.query('UPDATE users SET password_hash=$2 WHERE id=$1',[f.owner,await hashPassword(password)]);
      const app=await buildServer({pool:f.pool,origin}), jar:Record<string,string>={};
      async function req(options:InjectOptions){const r=await app.inject({...options,headers:{cookie:Object.entries(jar).map(([k,v])=>k+'='+v).join('; '),...options.headers}});for(const c of r.cookies)if(c.value)jar[c.name]=c.value;return r;}
      const url='/api/v1/publishing-calendar?'+new URLSearchParams(query);
      try{
        assert.equal((await req({method:'GET',url})).statusCode,401);
        const csrf=(await req({method:'GET',url:'/api/v1/auth/csrf'})).json().csrfToken;
        assert.equal((await req({method:'POST',url:'/api/v1/auth/login',headers:{origin,'x-csrf-token':csrf},payload:{email:f.owner+'@example.invalid',password}})).statusCode,200);
        const r=await req({method:'GET',url});assert.equal(r.statusCode,200);assert.equal(r.headers['cache-control'],'no-store');assert.ok(r.json().calendar.entries.length);
        assert.equal((await req({method:'GET',url:'/api/v1/publishing-calendar'})).statusCode,422);
        assert.equal((await req({method:'GET',url:url.replace(f.brand,randomUUID())})).statusCode,404);
        assert.equal(f.calls.length,calls);
      }finally{await app.close();}
    });
  }finally{await f.close();}
});

test('calendar includes the exact approved Instagram image and leaves all publishing state untouched',async()=>{
  const f=await instagramWorkerFixture();
  try {
    const item=await f.delivery(),service=new PublishingCalendarService(f.pool),day=Temporal.Instant.from(item.delivery.scheduled_at).toZonedDateTimeISO('Asia/Jakarta').toPlainDate().toString();
    const calls=f.calls.length;
    const result=await service.read(f.principal,{brand_id:f.brand,from:day,to:day,timezone:'Asia/Jakarta'});
    const entry=result.entries.find(e=>e.delivery_id===item.delivery.id)!;
    assert.equal(entry.provider,'instagram');assert.equal(entry.is_mock,false);assert.equal(entry.status,'scheduled');assert.equal(entry.paused,true);
    assert.equal(entry.text,'JPEG fixture only.');assert.ok(entry.asset_id);
    assert.equal(f.calls.length,calls);assert.equal(f.state.created,0);assert.equal(f.state.published,0);assert.equal(f.state.refreshed,0);
  }finally{await f.close();}
});

test('automatic owner schedules show effective pause controls instead of missing legacy defaults',async()=>{
 const f=await instagramWorkerFixture({automaticScheduling:true});try{
  const item=await f.delivery(),service=new PublishingCalendarService(f.pool,{automaticScheduling:true});
  const day=Temporal.Instant.from(item.delivery.scheduled_at).toZonedDateTimeISO('UTC').toPlainDate().toString(),query={brand_id:f.brand,from:day,to:day,timezone:'UTC'};
  const entry=async()=>(await service.read(f.principal,query)).entries.find(e=>e.delivery_id===item.delivery.id)!;
  const before=(await f.pool.query('SELECT to_jsonb(d) AS row FROM deliveries d WHERE id=$1',[item.delivery.id])).rows;
  assert.equal((await entry()).paused,false);
  assert.equal((await f.pool.query('SELECT publishing_paused FROM social_accounts WHERE id=$1',[f.connection.account_id])).rows[0].publishing_paused,true);
  assert.equal((await new PublishingCalendarService(f.pool).read(f.principal,query)).entries.find(e=>e.delivery_id===item.delivery.id)!.paused,true);
  for(const scope of ['account','brand','workspace'] as const){await f.control(scope,true);assert.equal((await entry()).paused,true,scope);await f.control(scope,false);assert.equal((await entry()).paused,false,scope);}
  const control=(await f.scheduler.getControls(f.principal)).find(c=>c.scope==='workspace')!;
  await f.scheduler.setControl(f.principal,{scope:'workspace',resource_id:f.workspace,expected_version:control.version,paused:true,emergency_stop:true},randomUUID());assert.equal((await entry()).paused,true);
  assert.deepEqual((await f.pool.query('SELECT to_jsonb(d) AS row FROM deliveries d WHERE id=$1',[item.delivery.id])).rows,before);
  assert.equal(f.state.created,0);assert.equal(f.state.published,0);
 }finally{await f.close();}
});
