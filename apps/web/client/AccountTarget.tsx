interface Account {id:string;display_name:string;publishing_paused:boolean}

/** A single account is the brand's fixed target. Multiple accounts require an explicit choice. */
export function AccountTarget({accounts,value,onChange,label,disabled=false}:{accounts:Account[];value:string;onChange:(id:string)=>void;label:string;disabled?:boolean}) {
 const account=accounts.find(a=>a.id===value);
 return <label>{accounts.length>1?'Akun tujuan':'Akun brand'}{accounts.length>1?
  <select aria-label={label} value={value} onChange={e=>onChange(e.target.value)} disabled={disabled}><option value="">Pilih akun</option>{accounts.map(a=><option key={a.id} value={a.id}>{a.display_name}{a.publishing_paused?' · dijeda':''}</option>)}</select>:
  <input aria-label={label} readOnly value={account?`${account.display_name}${account.publishing_paused?' · dijeda':''}`:accounts.length?'Target sebelumnya tidak tersedia':'Belum ada akun terhubung'}/>}</label>;
}
