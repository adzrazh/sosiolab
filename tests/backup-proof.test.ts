import {test} from 'node:test';import assert from 'node:assert/strict';import {generateKeyPairSync} from 'node:crypto';
import {signBackupProof,verifyBackupProof} from '../scripts/backup-proof.mjs';
const pair=()=>generateKeyPairSync('rsa',{modulusLength:2048,publicKeyEncoding:{type:'spki',format:'pem'},privateKeyEncoding:{type:'pkcs8',format:'pem'}});
test('offsite receipt binds exact data/vault archives to the owner device and rejects forgeries',()=>{
 const owner=pair(),other=pair(),files={'sosiolab-data-20261024.tar.age':'a'.repeat(64),'sosiolab-vault-20261024.tar.age':'b'.repeat(64)},receipt=signBackupProof(files,owner.privateKey);
 assert.equal(verifyBackupProof(receipt,files,owner.publicKey),true);
 assert.equal(verifyBackupProof(receipt,files,other.publicKey),false);
 assert.equal(verifyBackupProof({...receipt,payload:receipt.payload.replace('a'.repeat(64),'c'.repeat(64))},files,owner.publicKey),false);
 assert.equal(verifyBackupProof(receipt,{...files,'sosiolab-data-20261024.tar.age':'c'.repeat(64)},owner.publicKey),false);
 for(const r of [null,{...receipt,signature:'x'},{...receipt,payload:'x'.repeat(5000)}])assert.equal(verifyBackupProof(r,files,owner.publicKey),false);
 assert.throws(()=>signBackupProof({'../escape':'a'.repeat(64)},owner.privateKey),/backup_proof_invalid/);
});
