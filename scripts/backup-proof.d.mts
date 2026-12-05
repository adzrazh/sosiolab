export interface BackupProof {payload:string;signature:string}
export function signBackupProof(files:Record<string,string>,privateKey:string):BackupProof;
export function verifyBackupProof(receipt:unknown,expected:Record<string,string>,publicKey:string):boolean;
