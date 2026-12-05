import {createHmac} from 'node:crypto';
import {FACEBOOK_PUBLISHING_API_VERSION, FacebookPublishingError} from './facebook-publishing.js';

const graph = 'https://graph.facebook.com';
const uploads = 'https://rupload.facebook.com';
const id = /^[1-9][0-9]{0,31}$/;
const token = /^[\x21-\x7e]{1,8192}$/;
const maxResponseBytes = 65536;
export const FACEBOOK_REEL_MIN_SECONDS = 3;
export const FACEBOOK_REEL_MAX_SECONDS = 90;

type RecordValue = Record<string, unknown>;
const object = (value: unknown): value is RecordValue => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const phase = (value: string) => value === 'completed' ? 'complete' : value;
const diagnosticCode = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined;

export class FacebookReelsClient {
  constructor(private readonly fetcher: typeof fetch = fetch, private readonly appSecret?: string) {}

  private async request(url: URL, accessToken: string, stage: 'publish' | 'proof', init: RequestInit = {}, timeout = 12000) {
    if (!token.test(accessToken)) throw new FacebookPublishingError(stage, 'invalid_input');
    try {
      const headers = new Headers(init.headers);
      headers.set('Accept', 'application/json');
      headers.set('Authorization', `${url.origin === uploads ? 'OAuth' : 'Bearer'} ${accessToken}`);
      if (url.origin === graph && this.appSecret) {
        const proof = createHmac('sha256', this.appSecret).update(accessToken).digest('hex');
        if (init.body instanceof URLSearchParams) init.body.set('appsecret_proof',proof);
        else url.searchParams.set('appsecret_proof',proof);
      }
      const response = await this.fetcher(url, {...init, headers, redirect:'error', signal:AbortSignal.timeout(timeout)});
      if (response.redirected || response.status >= 300 && response.status < 400 || response.url && new URL(response.url).origin !== url.origin) {
        throw new FacebookPublishingError(stage, 'redirect');
      }
      const reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      if (reader) {
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            length += chunk.value.length;
            if (length > maxResponseBytes) {
              void reader.cancel().catch(() => undefined);
              throw new FacebookPublishingError(stage, 'response_too_large');
            }
            chunks.push(chunk.value);
          }
        } finally { reader.releaseLock(); }
      }
      let data: unknown;
      try { data = JSON.parse(Buffer.concat(chunks, length).toString('utf8')); } catch { data = null; }
      if (response.status >= 500 || response.status === 429) {
        throw new FacebookPublishingError(stage, response.status === 429 ? 'rate_limit' : 'transient', {httpStatus:response.status});
      }
      if (!object(data)) throw new FacebookPublishingError(stage, 'malformed_response', {httpStatus:response.status});
      if (!response.ok || data.error) {
        const error = object(data.error) ? data.error : {};
        const code = diagnosticCode(error.code), subcode = diagnosticCode(error.error_subcode);
        const details = {httpStatus:response.status,code,subcode};
        if (response.status===401 || code===190) throw new FacebookPublishingError(stage, 'authentication', details);
        if (response.status===403 || code===10 || code===200) throw new FacebookPublishingError(stage, 'permission', details);
        if (code!==undefined && [4, 17, 32, 613].includes(code)) throw new FacebookPublishingError(stage, 'rate_limit', details);
        if (response.status===408 || error.is_transient===true || code===1 || code===2) throw new FacebookPublishingError(stage, 'transient', details);
        throw new FacebookPublishingError(stage, code===undefined?'malformed_response':'rejected', details);
      }
      return data;
    } catch (error) {
      if (error instanceof FacebookPublishingError) throw error;
      throw new FacebookPublishingError(stage, error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'transport');
    }
  }

  private graphUrl(path: string) {
    return new URL(`/${FACEBOOK_PUBLISHING_API_VERSION}/${path}`, graph);
  }

  private reelPath(pageId: string) {
    if (!id.test(pageId)) throw new FacebookPublishingError('publish', 'invalid_input');
    return this.graphUrl(`${pageId}/video_reels`);
  }

  private uploadUrl(videoId: string) {
    if (!id.test(videoId)) throw new FacebookPublishingError('publish', 'invalid_input');
    return `${uploads}/video-upload/${videoId}`;
  }

  private validatedUploadUrl(videoId:string, value:string) {
    const versionless=this.uploadUrl(videoId);
    const version=value.match(/^https:\/\/rupload\.facebook\.com\/video-upload\/(v[1-9][0-9]{0,2}\.0)\//)?.[1];
    if(value!==versionless&&(!version||value!==`${uploads}/video-upload/${version}/${videoId}`)){
      throw new FacebookPublishingError('publish','malformed_response');
    }
    return new URL(value);
  }

  async start(pageId: string, accessToken: string) {
    const data = await this.request(this.reelPath(pageId), accessToken, 'publish', {
      method:'POST', body:new URLSearchParams({upload_phase:'start'}),
    });
    if (typeof data.video_id !== 'string' || !id.test(data.video_id) || typeof data.upload_url !== 'string') {
      throw new FacebookPublishingError('publish', 'malformed_response');
    }
    return {videoId:data.video_id,uploadUrl:this.validatedUploadUrl(data.video_id,data.upload_url).href};
  }

  async upload(videoId: string, accessToken: string, bytes: Buffer, {uploadUrl=this.uploadUrl(videoId),offset=0}: {uploadUrl?:string;offset?:number} = {}) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 50 * 1024 * 1024 || !Number.isSafeInteger(offset) || offset<0 || offset>=bytes.length) {
      throw new FacebookPublishingError('publish', 'invalid_input');
    }
    const data = await this.request(this.validatedUploadUrl(videoId,uploadUrl), accessToken, 'publish', {
      method:'POST', headers:{offset:String(offset),file_size:String(bytes.length),'Content-Type':'application/octet-stream'},
      body:bytes.subarray(offset) as Uint8Array<ArrayBuffer>,
    }, 90000);
    if (data.success !== true) throw new FacebookPublishingError('publish', 'malformed_response');
  }

  async status(videoId: string, accessToken: string) {
    if (!id.test(videoId)) throw new FacebookPublishingError('proof', 'invalid_input');
    const url = this.graphUrl(videoId);
    url.searchParams.set('fields', 'status');
    const data = await this.request(url, accessToken, 'proof');
    const status = data.status;
    if (data.id !== videoId || !object(status) || !object(status.uploading_phase) || !object(status.publishing_phase)
      || typeof status.uploading_phase.status !== 'string' || typeof status.publishing_phase.status !== 'string') {
      throw new FacebookPublishingError('proof', 'malformed_response');
    }
    const publishState = status.publishing_phase.publish_status;
    return {
      upload:phase(status.uploading_phase.status),
      uploadedBytes:diagnosticCode(status.uploading_phase.bytes_transfered??status.uploading_phase.bytes_transferred),
      publish:phase(status.publishing_phase.status),
      publishState:typeof publishState==='string'?publishState:null,
    };
  }

  async publish(pageId: string, videoId: string, accessToken: string, caption: string) {
    if (!id.test(videoId) || Array.from(caption).length > 2200) throw new FacebookPublishingError('publish', 'invalid_input');
    const result = await this.request(this.reelPath(pageId), accessToken, 'publish', {
      method:'POST', body:new URLSearchParams({upload_phase:'finish',video_id:videoId,video_state:'PUBLISHED',description:caption}),
    });
    if (result.success !== true) throw new FacebookPublishingError('publish', 'malformed_response');
  }
}
