import {test} from 'node:test';
import assert from 'node:assert/strict';
import {facebookPhotoProofMatches,facebookVariantIssue,type FacebookPhotoPublication} from '../packages/domain/facebook-publication.js';
import type {VariantDTO} from '../packages/domain/editorial-types.js';

const asset={id:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',checksum:'a'.repeat(64),mime:'image/webp',bytes:12345,width:1080,height:1350,rights_note:'Owner supplied'};
const variant:VariantDTO={provider:'facebook',format:'image',text:'Caption',alt_text:'Product in a room',assets:[asset],instagram:undefined} as unknown as VariantDTO;
const plan:FacebookPhotoPublication={version:1,type:'photo',item:{asset,mime:'image/jpeg',bytes:34567,checksum:'b'.repeat(64)}};

test('Facebook first slice accepts one rights-cleared image and bounds caption',()=>{
 assert.equal(facebookVariantIssue(variant),null);
 assert.equal(facebookVariantIssue({...variant,assets:[asset,asset]}), 'variant_incomplete');
 assert.equal(facebookVariantIssue({...variant,format:'video'}), 'variant_incomplete');
 assert.equal(facebookVariantIssue({...variant,text:'x'.repeat(2201)}), 'variant_incomplete');
 assert.equal(facebookVariantIssue({...variant,assets:[{...asset,rights_note:''}]}), 'media_incomplete');
});

test('proof binds the approved JPEG and exact Page/caption/photo/time window',()=>{
 const now=new Date('2026-10-30T10:00:00Z'),proof={pageId:'8001',postId:'8001_9001',photoId:'9001',message:'Caption',createdAt:now};
 const expected={pageId:'8001',postId:'8001_9001',photoId:'9001',caption:'Caption',notBefore:new Date(now.getTime()-1000),notAfter:new Date(now.getTime()+1000)};
 assert.equal(facebookPhotoProofMatches(plan,proof,expected),true);
 assert.equal(facebookPhotoProofMatches(plan,{...proof,pageId:'9000'},expected),false);
 assert.equal(facebookPhotoProofMatches(plan,{...proof,message:'Different'},expected),false);
 assert.equal(facebookPhotoProofMatches(plan,{...proof,createdAt:new Date(now.getTime()+120000)},expected),false);
 assert.equal(facebookPhotoProofMatches(undefined,proof,expected),false);
});
