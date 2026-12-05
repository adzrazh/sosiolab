export interface EnrollmentEnvelope {version:1;wrapped:string;iv:string;tag:string;data:string}
export function sealEnrollment(bytes:Buffer,publicKey:string):EnrollmentEnvelope;
export function openEnrollment(envelope:unknown,privateKey:string):Buffer;
