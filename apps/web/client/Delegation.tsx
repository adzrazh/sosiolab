import {useUnsavedBrandChanges} from './BrandContext.js';
import { useEffect, useState, type FormEvent } from 'react';
import type { AIPrincipalDTO, AccessGrantDTO, CredentialDTO, DelegatedCapability } from '../../../packages/domain/delegation-types.js';
import { DELEGATED_CAPABILITIES } from '../../../packages/domain/delegation-types.js';
import type { Brand, Identity } from './types.js';
import { api, failureMessage } from './api.js';
import { Badge, PageIntro } from './ui.js';
import './delegation.css';

const labels:Record<DelegatedCapability,string>={'brand:read':'Baca konteks brand','content:read':'Baca konten','content:write':'Buat dan revisi draf','media:read':'Baca media','media:write':'Upload media','calendar:read':'Baca kalender','account:read':'Baca akun','schedule:approved':'Jadwalkan approval owner','delivery:read':'Baca hasil publikasi','delivery:cancel':'Batalkan antrean pending'};
type Account={id:string;display_name:string;provider:string};
export function Delegation({identity,brands,selected}:{identity:Identity;brands:Brand[];selected:string}) {
  const [principals,setPrincipals]=useState<AIPrincipalDTO[]>([]),[grants,setGrants]=useState<AccessGrantDTO[]>([]),[credentials,setCredentials]=useState<CredentialDTO[]>([]);
  const [clock,setClock]=useState(Date.now());
  useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),30000);return()=>window.clearInterval(timer);},[]);
  const [loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  useUnsavedBrandChanges(false,busy);
  const [name,setName]=useState(''),[principalId,setPrincipalId]=useState(''),[capabilities,setCapabilities]=useState<DelegatedCapability[]>([]),[accounts,setAccounts]=useState<Account[]>([]),[accountIds,setAccountIds]=useState<string[]>([]),[hours,setHours]=useState('24');
  const brandId=selected;
  async function load(){
    const [p,g,c]=await Promise.all([api<{principals:AIPrincipalDTO[]}>('/ai/principals'),api<{grants:AccessGrantDTO[]}>('/ai/grants'),api<{credentials:CredentialDTO[]}>('/ai/credentials')]);
    setPrincipals(p.principals);setGrants(g.grants);setCredentials(c.credentials);
  }
  useEffect(()=>{void load().catch(e=>setError(failureMessage(e))).finally(()=>setLoading(false));},[]);
  useEffect(()=>{
    let live=true;setAccounts([]);setAccountIds([]);
    if(brandId)void api<{accounts:Account[]}>(`/brands/${brandId}/mock-accounts`).then(r=>{if(live)setAccounts(r.accounts);}).catch(e=>{if(live)setError(failureMessage(e));});
    return()=>{live=false;};
  },[brandId]);
  async function mutate(path:string,body:unknown,message:string){
    if(busy)return;setBusy(true);setError('');setNotice('');
    try{await api(path,{method:'POST',headers:{'X-CSRF-Token':identity.csrfToken},body:JSON.stringify(body)});await load();setNotice(message);}
    catch(e){setError(failureMessage(e));}finally{setBusy(false);}
  }
  function createPrincipal(event:FormEvent){event.preventDefault();void mutate('/ai/principals',{display_name:name},'Principal dibuat dalam keadaan nonaktif.');}
  function createGrant(event:FormEvent){event.preventDefault();void mutate('/ai/grants',{principal_id:principalId,brand_id:brandId,capabilities,account_ids:accountIds,expires_at:new Date(Date.now()+Number(hours)*3600000).toISOString()},'Grant dibuat nonaktif. Periksa scope sebelum mengaktifkan.');}
  const visible=grants.filter(g=>!selected||g.brand_id===selected);
  return <><PageIntro eyebrow="MCP PRIBADI & OPERATOR AI" title="Delegasi jelas. Kendali tetap di tanganmu.">Atur akses klien MCP lokal ke konteks, draf, media dan jadwal yang sudah disetujui.</PageIntro>
    <div className="automation-status"><Badge>MCP stdio lokal · Assisted</Badge><Badge tone="neutral">Runner mati · F7A</Badge><Badge tone="warning">Publishing dijeda</Badge></div>
    {error&&<div className="error-message" role="alert">{error} <button className="button secondary small" disabled={busy} onClick={()=>void load().then(()=>setError('')).catch(e=>setError(failureMessage(e)))}>Muat data terbaru</button></div>}
    {notice&&<p className="success-notice" role="status">{notice}</p>}
    <div className="two-column"><section className="panel-card mode-card"><h2>Assisted</h2><p>AI menyiapkan draf, media dan proposal. Owner menyetujui snapshot revisi, akun dan waktu sebelum AI dapat menjadwalkannya.</p><small>Grant baru nonaktif. Akun yang tidak dipilih tidak dapat diakses.</small></section><section className="panel-card mode-card"><h2>Autonomous bounded</h2><p>Alur otomatis berdasarkan policy, volume dan budget operator hadir pada F7A.</p><Badge tone="neutral">Belum tersedia untuk aktivasi</Badge></section></div>
    {loading?<p role="status">Membaca akses MCP…</p>:<>
    <div className="two-column delegation-forms"><section className="panel-card"><h2>Principal AI</h2><p className="muted">Identitas terpisah dari akun owner.</p><form onSubmit={createPrincipal}><fieldset disabled={busy}><label htmlFor="ai-name">Nama principal</label><input id="ai-name" value={name} onChange={e=>setName(e.target.value)} required maxLength={100} placeholder="Misalnya, Asisten editorial lokal"/><button className="button primary" type="submit">Buat principal nonaktif</button></fieldset></form>
      <div className="delegation-records">{principals.length===0?<p>Belum ada principal AI.</p>:principals.map(p=><article key={p.id}><div className="section-heading"><h3>{p.display_name}</h3><Badge tone={p.state==='active'?'success':'neutral'}>{p.state==='active'?'Aktif':'Nonaktif'}</Badge></div><code>{p.id}</code><p className="field-help">Versi {p.version}</p><button className="button secondary small" disabled={busy} onClick={()=>void mutate(`/ai/principals/${p.id}/state`,{expected_version:p.version,state:p.state==='active'?'inactive':'active'},'Status principal diperbarui.')}>{p.state==='active'?'Nonaktifkan principal':'Aktifkan principal'}</button></article>)}</div></section>
    <section className="panel-card"><h2>Akses untuk {brands.find(b=>b.id===brandId)?.name}</h2><form onSubmit={createGrant}><fieldset disabled={busy}><label htmlFor="grant-principal">Principal</label><select id="grant-principal" required value={principalId} onChange={e=>setPrincipalId(e.target.value)}><option value="">Pilih principal</option>{principals.map(p=><option key={p.id} value={p.id}>{p.display_name}</option>)}</select>
      <fieldset className="scope-options"><legend>Capability</legend>{DELEGATED_CAPABILITIES.map(c=><label className="checkbox-label" key={c}><input type="checkbox" checked={capabilities.includes(c)} onChange={e=>setCapabilities(current=>e.target.checked?[...current,c]:current.filter(x=>x!==c))}/>{labels[c]}</label>)}</fieldset>
      <fieldset className="scope-options"><legend>Akun yang diizinkan</legend>{accounts.length?accounts.map(a=><label className="checkbox-label" key={a.id}><input type="checkbox" checked={accountIds.includes(a.id)} onChange={e=>setAccountIds(current=>e.target.checked?[...current,a.id]:current.filter(x=>x!==a.id))}/>{a.display_name} · {a.provider}</label>):<p className="field-help">{brandId?'Belum ada akun mock untuk brand ini.':'Pilih brand terlebih dahulu.'}</p>}<p className="field-help">Tanpa pilihan berarti tanpa akses akun.</p></fieldset>
      <label htmlFor="grant-hours">Berlaku selama</label><select id="grant-hours" value={hours} onChange={e=>setHours(e.target.value)}><option value="1">1 jam</option><option value="24">24 jam</option><option value="168">7 hari</option></select><button className="button primary" type="submit" disabled={!capabilities.length}>Buat grant nonaktif</button></fieldset></form></section></div>
    <section className="panel-card delegation-list"><div className="section-heading"><h2>Scope yang tersimpan</h2><Badge tone="neutral">{visible.length} grant</Badge></div>{visible.length===0?<p>Belum ada grant untuk filter ini.</p>:visible.map(g=><article key={g.id}><div className="section-heading"><div><h3>{principals.find(p=>p.id===g.principal_id)?.display_name??'Principal'} · {brands.find(b=>b.id===g.brand_id)?.name??'Brand'}</h3><code>{g.id}</code></div><Badge tone={g.revoked_at||new Date(g.expires_at).getTime()<=clock||g.enabled_at&&principals.find(p=>p.id===g.principal_id)?.state!=='active'?'warning':g.enabled_at?'success':'neutral'}>{g.revoked_at?'Dicabut':new Date(g.expires_at).getTime()<=clock?'Kedaluwarsa':g.enabled_at&&principals.find(p=>p.id===g.principal_id)?.state!=='active'?'Ditahan · principal nonaktif':g.enabled_at?'Diaktifkan':'Nonaktif'}</Badge></div><p>{g.capabilities.map(c=>labels[c]).join(' · ')}</p><p className="field-help">{g.accounts.length} akun eksplisit · Versi {g.version} · Berakhir {new Date(g.expires_at).toLocaleString('id-ID')}</p>{!g.revoked_at&&<div className="delegation-actions"><button className="button secondary small" disabled={busy||new Date(g.expires_at).getTime()<=Date.now()} onClick={()=>void mutate(`/ai/grants/${g.id}/enabled`,{expected_version:g.version,enabled:!g.enabled_at},'Status grant diperbarui.')}>{g.enabled_at?'Nonaktifkan grant':'Aktifkan grant'}</button><button className="button danger small" disabled={busy} onClick={()=>void mutate(`/ai/grants/${g.id}/revoke`,{expected_version:g.version},'Grant dicabut. Antrean AI yang terdampak ditahan.')}>Cabut grant</button></div>}</article>)}</section>
    <section className="panel-card delegation-list"><h2>Credential klien lokal</h2><p>Buat credential melalui CLI lokal setelah principal siap. File privat dipakai klien melalui <code>SOSIOLAB_MCP_CREDENTIAL_FILE</code>. Panel hanya menampilkan metadata.</p>{credentials.length?credentials.map(c=><article key={c.id}><h3>{principals.find(p=>p.id===c.principal_id)?.display_name??'Principal'}</h3><code>{c.id}</code><p className="field-help">Berakhir {new Date(c.expires_at).toLocaleString('id-ID')} · {c.revoked_at?'Dicabut':'Belum dicabut'}</p>{!c.revoked_at&&<button className="button danger small" disabled={busy} onClick={()=>void mutate(`/ai/credentials/${c.id}/revoke`,{expected_version:c.version},'Credential dicabut.')}>Cabut credential</button>}</article>):<p className="muted">Belum ada credential klien.</p>}</section></>}
    <div className="inline-info"><p>Pemicu produksi konten AI terpisah dari worker penerbitan. Aktivasi akses MCP tidak menyalakan publisher. Klien AI eksternal belum dikonfigurasi otomatis.</p></div>
  </>;
}
