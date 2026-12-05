import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
// JavaScript helper is also consumed directly by the Windows and Linux handoff.
import {sealEnrollment,openEnrollment} from '../scripts/private-enrollment-envelope.mjs';
const pair=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
test('private enrollment bridge decrypts only on the owner device and detects swapped or tampered data',()=>{
 const owner=pair(),other=pair(),plain=Buffer.from('Private provisioning fixture, no actual credential'),envelope=sealEnrollment(plain,owner.publicKey);
 assert.deepEqual(openEnrollment(envelope,owner.privateKey),plain);
 assert.throws(()=>openEnrollment(envelope,other.privateKey),/private_enrollment_invalid/);
 for(const field of ['data','tag','iv','wrapped'] as const){
  const copy={...envelope,[field]:(envelope[field][0]==='A'?'B':'A')+envelope[field].slice(1)};
  assert.throws(()=>openEnrollment(copy,owner.privateKey),/private_enrollment_invalid/);
 }
 for(const bad of [{...envelope,version:2},{...envelope,iv:'A'},{...envelope,data:'A'.repeat(12001)},null])assert.throws(()=>openEnrollment(bad,owner.privateKey),/private_enrollment_invalid/);
 assert.throws(()=>sealEnrollment(Buffer.alloc(8193),owner.publicKey),/private_enrollment_invalid/);
 assert.throws(()=>sealEnrollment(Buffer.alloc(0),owner.publicKey),/private_enrollment_invalid/);
});
