// Closed compatibility contract; older production schemas remain supported during local work.
const migrations = ['001_foundation.sql','002_media.sql','003_editorial.sql','004_scheduler_mock.sql','005_mcp_assisted.sql','006_upload_sessions.sql','007_threads_connections.sql','008_owner_mfa.sql','009_threads_oauth_paused.sql','010_threads_worker_gates.sql','011_threads_operations.sql','012_instagram_connections.sql','013_instagram_images.sql','014_instagram_media_fetch.sql','015_instagram_worker.sql','016_instagram_routine.sql','017_facebook_connections.sql','018_instagram_formats.sql','019_threads_media.sql','020_owner_scheduled_publishing.sql','021_facebook_reels.sql','022_resumable_video_upload.sql','023_invited_workspaces.sql'];
const restoreTables = [39,41,42,43,46,49,52,53,55,55,55,55,57];
export function operationsTableCount(names) {
 if (!Array.isArray(names) || names.length<11 || names.length>migrations.length || names.some((n,i)=>n!==migrations[i])) throw new Error('backup_schema_mismatch');
 return restoreTables[names.length-11];
}
export function validOperationsBackup(report) {
 return report!==null && typeof report==='object' && [39,41,42,43,46,49,52,53,55,57].includes(report.restore_tables) && report.main_mfa_after_restore==='valid'
  && (report.restore_tables===39&&report.schema===undefined || restoreTables[migrations.indexOf(report.schema)-10]===report.restore_tables)
  && (report.instagram_secret_included===undefined || typeof report.instagram_secret_included==='boolean')
  && (report.restore_tables!==39 || report.instagram_secret_included!==true)
  && (report.facebook_secret_included===undefined || typeof report.facebook_secret_included==='boolean')
  && (report.facebook_secret_included!==true || [52,53,55,57].includes(report.restore_tables));
}
export function validVaultScope(names, report) {
 const required=['sosiolab.env','keys/provider-keyring.json','keys/threads-app-secret'];
 const allowed=[...required,'keys/operation-notification.json'];
 if ([41,42,43,46,49,52,53,55,57].includes(report.restore_tables)) allowed.push('keys/instagram-app-secret');
 if ([52,53,55,57].includes(report.restore_tables)) allowed.push('keys/facebook-app-secret');
 return validOperationsBackup(report) && Array.isArray(names) && names.length===new Set(names).size
  && required.every(n=>names.includes(n)) && names.every(n=>allowed.includes(n))
  && names.includes('keys/instagram-app-secret')===Boolean(report.instagram_secret_included)
  && names.includes('keys/facebook-app-secret')===Boolean(report.facebook_secret_included);
}
export function backupScopeKey(report){
 if(!validOperationsBackup(report))throw new Error('backup_scope_invalid');
 return JSON.stringify({schema:report.schema,restore_tables:report.restore_tables,instagram_secret_included:Boolean(report.instagram_secret_included),facebook_secret_included:Boolean(report.facebook_secret_included)});
}
