import { config } from 'dotenv';
import { resolve } from 'node:path';
import sharp from 'sharp';
import { Temporal } from '@js-temporal/polyfill';
import { createPool } from '../packages/database/index.js';
import { EditorialService } from '../packages/domain/editorial.js';
import { MediaService } from '../packages/domain/media.js';
import type { Principal } from '../packages/domain/index.js';
config({quiet:true});
const pool=createPool();
try {
  const row=(await pool.query(`SELECT b.id AS brand_id,b.workspace_id,m.user_id FROM brands b
    JOIN memberships m ON m.workspace_id=b.workspace_id AND m.role='owner'
    WHERE b.is_demo=true AND b.slug='demo-brand-a' AND b.archived_at IS NULL LIMIT 1`)).rows[0];
  if(!row)throw new Error('Fixture Brand A berlabel demo tidak ditemukan. Tidak menyentuh brand nyata.');
  const principal:Principal={type:'owner',userId:row.user_id,workspaceId:row.workspace_id};
  const editorial=new EditorialService(pool);
  const media=new MediaService(pool,resolve('.local/media'));
  let profile=(await editorial.getProfiles(principal,row.brand_id))[0];
  if(!profile)profile=await editorial.saveProfile(principal,row.brand_id,{expected_version:0,data:{product_description:'Brand fiktif untuk demonstrasi alur editorial SosioLab.',audience:'Operator kreatif yang ingin merapikan ide konten.',objectives:'Menguji alur lokal tanpa menerbitkan apa pun.',voice:'Hangat, ringkas dan konkret.',preferred_words:'ide, cerita, proses',forbidden_words:'janji hasil, angka rekaan',visual_rules:'Ilustrasi geometris lokal; indigo dan krem sebagai contoh.',cta:'Simpan idemu untuk dikembangkan.',language:'id',pillars:['Kebiasaan kreatif','Cerita di balik proses'],claim_sources:[],official_domains:[]}},'fixture-f2-profile-v1');
  const image=await sharp(Buffer.from(`<svg width="1080" height="1080" xmlns="http://www.w3.org/2000/svg"><rect width="1080" height="1080" fill="#eeecff"/><circle cx="890" cy="170" r="260" fill="#c4baff"/><rect x="100" y="100" width="85" height="85" rx="18" fill="#7165e8"/><text x="100" y="420" font-family="sans-serif" font-size="80" font-weight="700" fill="#27213f">Ide kecil.</text><text x="100" y="520" font-family="sans-serif" font-size="80" font-weight="700" fill="#7165e8">Cerita berarti.</text><path d="M100 700h650" stroke="#7165e8" stroke-width="6"/><text x="100" y="870" font-family="sans-serif" font-size="25" fill="#514a69">DEMO SOSIOLAB · ILUSTRASI LOKAL</text></svg>`)).png().toBuffer();
  const asset=await media.upload(principal,row.brand_id,{filename:'demo-ide-kecil.png',rights_note:'Ilustrasi geometris fixture dibuat lokal untuk demo SosioLab. Bukan aset brand nyata.',bytes:image},'fixture-f2-image-v1');
  const existing=(await editorial.listContent(principal,row.brand_id)).find(item=>item.revision.title==='DEMO · Ide kecil, cerita berarti');
  if(!existing){
    const content=await editorial.createContent(principal,row.brand_id,{title:'DEMO · Ide kecil, cerita berarti',brief:'Contoh lokal: satu ide dengan varian berbeda untuk tiap kanal. Seluruh isi dan target adalah simulasi.',profile_revision_id:profile.id,sources:[{url:'https://example.org/',note:'Referensi fiktif untuk mendemonstrasikan field sumber. Caption ini tidak menyatakan fakta produk atau klaim hasil.',checked_at:Temporal.Now.plainDateISO('Asia/Jakarta').toString()}],variants:[{provider:'threads',format:'text',text:'Ide bagus kadang muncul di sela hari yang sibuk. Catat dulu, beri ruang untuk berkembang, lalu pilih cerita yang paling berarti.',asset_ids:[],alt_text:''},{provider:'instagram',format:'image',text:'Mulai dari satu catatan kecil. Kembangkan menjadi cerita yang terasa seperti brand-mu.\n\nData contoh SosioLab — belum diterbitkan.',asset_ids:[asset.id],alt_text:'Ilustrasi demo bertuliskan Ide kecil. Cerita berarti. pada latar ungu muda.'},{provider:'facebook',format:'text',text:'Di balik cerita yang rapi, ada ide kecil yang sempat dicatat. Apa ide yang ingin kamu kembangkan minggu ini?\n\nContoh alur editorial lokal SosioLab.',asset_ids:[],alt_text:''}]},'fixture-f2-content-v1');
    const tomorrow=Temporal.Now.plainDateISO('Asia/Jakarta').add({days:1});
    for(const [i,provider] of (['threads','instagram'] as const).entries()){
      const account=await editorial.createMockAccount(principal,row.brand_id,{provider,display_name:`Brand A · ${provider} · Simulasi`},`fixture-f2-account-${provider}-v1`);
      await editorial.approve(principal,content.id,{expected_version:content.version,provider,account_id:account.id,local_time:`${tomorrow.toString()}T${i===0?'08:00':'19:00'}`,timezone:'Asia/Jakarta',reviewed_snapshot:true},`fixture-f2-approval-${provider}-v1`);
    }
  }
  console.log('Fixture F2 hanya pada Brand A demo: profil, ilustrasi, varian, target mock dan approval belum diantrikan. Tidak ada publishing.');
}catch{console.error('Seed editorial belum berhasil; periksa migration dan fixture demo. Tidak ada error/credential mentah dicetak.');process.exitCode=1;}
finally{await pool.end();}
