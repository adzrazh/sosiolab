import {createHash, randomBytes, randomUUID} from 'node:crypto';
import type {Pool, PoolClient} from 'pg';
import {transaction} from '../database/index.js';
import {hashPassword} from '../security/password.js';
import {matchTotp, newTotpSecret} from '../security/totp.js';
import type {TokenVault} from '../security/token-vault.js';
import {DomainError, type Principal} from './index.js';
import {assertOwner, requireResourceId} from './access.js';

const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
const invalid=()=>new DomainError(404,'invitation_unavailable','Undangan tidak berlaku, sudah dipakai, dicabut atau kedaluwarsa. Minta undangan baru kepada pengelola.');
const fields='id,email,created_at,expires_at,revoked_at,accepted_at';
export interface InvitationSummary {id:string;email:string;created_at:Date;expires_at:Date;revoked_at:Date|null;accepted_at:Date|null;status:'pending'|'expired'|'revoked'|'accepted'}
interface InvitationRow extends Omit<InvitationSummary,'status'> {
  inviter_user_id:string;inviter_workspace_id:string;new_user_id:string;new_workspace_id:string;
  mfa_ciphertext:string|null;enrollment_expires_at:Date|null;
}
function summary(row:Omit<InvitationSummary,'status'>,now:Date):InvitationSummary {
  return {id:row.id,email:row.email,created_at:row.created_at,expires_at:row.expires_at,revoked_at:row.revoked_at,accepted_at:row.accepted_at,
    status:row.accepted_at?'accepted':row.revoked_at?'revoked':new Date(row.expires_at)<=now?'expired':'pending'};
}

export class InvitationService {
  constructor(private readonly pool:Pool,private readonly vault?:TokenVault) {}

  async isAdministrator(p:Principal,client:Pool|PoolClient=this.pool,lock=false):Promise<boolean> {
    if(p.type!=='owner')return false;
    if(!(await client.query("SELECT to_regclass('installation_administrators') AS name")).rows[0].name)return false;
    return Boolean((await client.query(`SELECT 1 FROM installation_administrators a
      JOIN memberships m ON m.user_id=a.user_id AND m.workspace_id=a.workspace_id AND m.role='owner'
      JOIN users u ON u.id=a.user_id AND u.disabled_at IS NULL
      WHERE a.user_id=$1 AND a.workspace_id=$2 ${lock?'FOR SHARE OF a,m,u':''}`,[p.userId,p.workspaceId])).rowCount);
  }
  private async administrator(p:Principal,c:Pool|PoolClient=this.pool) {
    await assertOwner(c,p,true);
    if(!await this.isAdministrator(p,c))throw new DomainError(403,'invitation_forbidden','Hanya administrator instalasi yang dapat mengelola undangan.');
  }
  private ready():TokenVault {
    if(!this.vault)throw new DomainError(503,'invitation_not_ready','Penyimpanan autentikator belum siap. Hubungi pengelola.');
    return this.vault;
  }
  async list(p:Principal) {
    await this.administrator(p);
    const rows=await this.pool.query(`SELECT ${fields},clock_timestamp() AS current_time FROM workspace_invitations
      WHERE inviter_user_id=$1 AND inviter_workspace_id=$2 ORDER BY created_at DESC,id DESC LIMIT 100`,
    [p.type==='owner'?p.userId:null,p.workspaceId]);
    return rows.rows.map(r=>summary({id:r.id,email:r.email,created_at:r.created_at,expires_at:r.expires_at,revoked_at:r.revoked_at,accepted_at:r.accepted_at},r.current_time));
  }
  async create(p:Principal,input:unknown,key:string):Promise<{invitation:InvitationSummary;token:string|null}> {
    this.ready();
    requireResourceId(key);
    const body=input as {email?:unknown};
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>k!=='email')||typeof body.email!=='string')throw new DomainError(422,'invitation_input_invalid','Isi email penerima undangan.');
    const email=body.email.trim().toLowerCase();
    if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))throw new DomainError(422,'invitation_input_invalid','Isi email penerima yang valid.');
    return transaction(this.pool,async c=>{
      await this.administrator(p,c);
      // Serialize duplicate creates/retries without exposing email in lock diagnostics.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[digest(`invitation:${email}`)]);
      const previous=(await c.query(`SELECT ${fields},clock_timestamp() AS current_time FROM workspace_invitations
        WHERE inviter_user_id=$1 AND request_key=$2`,[p.type==='owner'?p.userId:null,key])).rows[0];
      if(previous){
        if(previous.email!==email)throw new DomainError(409,'idempotency_conflict','Permintaan undangan berubah. Muat ulang dan coba lagi.');
        return {invitation:summary(previous,previous.current_time),token:null};
      }
      if((await c.query('SELECT 1 FROM users WHERE email=$1',[email])).rowCount)throw new DomainError(409,'invitation_user_exists','Email ini sudah memiliki akun SosioLab.');
      if((await c.query(`SELECT 1 FROM workspace_invitations WHERE email=$1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at>clock_timestamp()`,[email])).rowCount)throw new DomainError(409,'invitation_pending','Undangan untuk email ini masih aktif. Cabut dahulu bila membutuhkan tautan baru.');
      const id=randomUUID(),token=randomBytes(32).toString('hex');
      const row=(await c.query(`INSERT INTO workspace_invitations(id,inviter_user_id,inviter_workspace_id,request_key,email,token_hash,new_user_id,new_workspace_id)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${fields},clock_timestamp() AS current_time`,[id,p.type==='owner'?p.userId:null,p.workspaceId,key,email,digest(token),randomUUID(),randomUUID()])).rows[0];
      await c.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id)
        VALUES($1,'owner',$2,$3,'identity.invitation_created',$4)`,[randomUUID(),p.type==='owner'?p.userId:null,p.workspaceId,id]);
      return {invitation:summary(row,row.current_time),token};
    });
  }
  async revoke(p:Principal,id:string) {
    requireResourceId(id);
    return transaction(this.pool,async c=>{
      await this.administrator(p,c);
      const row=(await c.query(`SELECT * FROM workspace_invitations WHERE id=$1 AND inviter_user_id=$2 AND inviter_workspace_id=$3 FOR UPDATE`,[id,p.type==='owner'?p.userId:null,p.workspaceId])).rows[0];
      if(!row)throw invalid();
      if(row.accepted_at)throw new DomainError(409,'invitation_already_accepted','Undangan sudah dipakai. Mencabut undangan tidak menonaktifkan akun yang sudah dibuat.');
      if(!row.revoked_at){
        await c.query('UPDATE workspace_invitations SET revoked_at=clock_timestamp(),mfa_ciphertext=NULL,enrollment_expires_at=NULL WHERE id=$1',[id]);
        await c.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id)
          VALUES($1,'owner',$2,$3,'identity.invitation_revoked',$4)`,[randomUUID(),p.type==='owner'?p.userId:null,p.workspaceId,id]);
      }
      return {ok:true};
    });
  }
  private async pending(c:PoolClient,token:unknown):Promise<{row:InvitationRow;now:Date}> {
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw invalid();
    const row=(await c.query<InvitationRow>('SELECT * FROM workspace_invitations WHERE token_hash=$1 FOR UPDATE',[digest(token)])).rows[0];
    const now=(await c.query('SELECT clock_timestamp() AS value')).rows[0].value as Date;
    if(!row||row.accepted_at||row.revoked_at||new Date(row.expires_at)<=now)throw invalid();
    if(!await this.isAdministrator({type:'owner',userId:row.inviter_user_id,workspaceId:row.inviter_workspace_id},c,true))throw invalid();
    return {row,now};
  }
  async prepare(token:unknown) {
    const vault=this.ready();
    return transaction(this.pool,async c=>{
      const {row,now}=await this.pending(c,token);
      const context={workspaceId:row.new_workspace_id,userId:row.new_user_id,purpose:'owner_totp' as const};
      let secret:string;
      if(row.mfa_ciphertext&&row.enrollment_expires_at&&new Date(row.enrollment_expires_at)>now)secret=vault.open(context,row.mfa_ciphertext);
      else {
        secret=newTotpSecret();
        await c.query(`UPDATE workspace_invitations SET mfa_ciphertext=$2,enrollment_expires_at=clock_timestamp()+interval '15 minutes' WHERE id=$1`,[row.id,vault.seal(context,secret)]);
      }
      return {email:row.email,expires_at:row.expires_at,mfa_secret:secret,otpauth_uri:`otpauth://totp/${encodeURIComponent(`SosioLab:${row.email}`)}?secret=${secret}&issuer=SosioLab&algorithm=SHA1&digits=6&period=30`};
    });
  }
  async accept(input:unknown) {
    const vault=this.ready(),body=input as Record<string,unknown>;
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['token','email','password','workspace_name','totp'].includes(k))
      ||typeof body.email!=='string'||typeof body.password!=='string'||body.password.length<12||body.password.length>128
      ||typeof body.workspace_name!=='string'||body.workspace_name.trim().length<1||body.workspace_name.trim().length>100
      ||typeof body.totp!=='string'||!/^\d{6}$/.test(body.totp))throw new DomainError(422,'invitation_input_invalid','Isi nama ruang kerja, password 12–128 karakter dan kode autentikator 6 digit.');
    return transaction(this.pool,async c=>{
      const {row,now}=await this.pending(c,body.token);
      if(body.email!==row.email)throw invalid();
      if(!row.mfa_ciphertext||!row.enrollment_expires_at||new Date(row.enrollment_expires_at)<=now)throw new DomainError(409,'invitation_enrollment_expired','Persiapan autentikator kedaluwarsa. Buka ulang tautan undangan untuk menyiapkannya lagi.');
      const secret=vault.open({workspaceId:row.new_workspace_id,userId:row.new_user_id,purpose:'owner_totp'},row.mfa_ciphertext);
      const step=matchTotp(secret,body.totp,now);
      if(step===null)throw new DomainError(422,'invitation_mfa_invalid','Kode autentikator belum sesuai. Periksa waktu perangkat dan coba kode terbaru.');
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))',[digest(`invitation:${row.email}`)]);
      if((await c.query('SELECT 1 FROM users WHERE email=$1',[row.email])).rowCount)throw invalid();
      // Keep this invitation locked while hashing: concurrent replays cannot run
      // multiple memory-heavy scrypt operations for the same invitation.
      const passwordHash=await hashPassword(body.password as string);
      await c.query('INSERT INTO users(id,email,password_hash) VALUES($1,$2,$3)',[row.new_user_id,row.email,passwordHash]);
      await c.query('INSERT INTO workspaces(id,name) VALUES($1,$2)',[row.new_workspace_id,(body.workspace_name as string).trim()]);
      await c.query('INSERT INTO memberships(user_id,workspace_id,role) VALUES($1,$2,\'owner\')',[row.new_user_id,row.new_workspace_id]);
      await c.query('INSERT INTO owner_mfa(user_id,workspace_id,secret_ciphertext,last_step) VALUES($1,$2,$3,$4)',[row.new_user_id,row.new_workspace_id,row.mfa_ciphertext,step]);
      await c.query('UPDATE workspace_invitations SET accepted_at=clock_timestamp(),mfa_ciphertext=NULL,enrollment_expires_at=NULL WHERE id=$1',[row.id]);
      await c.query(`INSERT INTO audit_events(id,actor_type,actor_id,workspace_id,action,target_id)
        VALUES($1,'owner',$2,$3,'identity.invitation_accepted',$4),($5,'owner',$6,$7,'identity.workspace_created',$6)`,[randomUUID(),row.inviter_user_id,row.inviter_workspace_id,row.id,randomUUID(),row.new_user_id,row.new_workspace_id]);
      return {ok:true};
    });
  }
}
