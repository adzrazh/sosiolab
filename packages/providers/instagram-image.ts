import {createHash} from 'node:crypto';
import sharp from 'sharp';

// A conservative local subset, not the complete or live-verified Meta capability matrix.
export const INSTAGRAM_IMAGE_POLICY = Object.freeze({
  version: 'instagram-jpeg-v1', maxBytes: 5 * 1024 * 1024, maxPixels: 16_000_000,
  minWidth: 320, maxWidth: 1440, minRatio: 4 / 5, maxRatio: 1.91, quality: 90,
});
type ImageCode = 'source_invalid' | 'source_changed' | 'image_too_large' | 'dimensions_unsupported' | 'background_required' | 'options_invalid';
export class InstagramImageError extends Error {
  constructor(readonly code: ImageCode) { super(code); this.name = 'InstagramImageError'; }
}
export interface InstagramImageOptions { background?: string;placement?:'story' }
export interface InstagramImageDescriptor {
  version: string;
  source_checksum: string;
  checksum: string;
  mime: 'image/jpeg';
  width: number;
  height: number;
  bytes: number;
  background: string | null;
  quality: number;
}
export interface InstagramImageDerivative {
  descriptor: InstagramImageDescriptor;
  transform_hash: string;
  bytes: Buffer;
}
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
// JSONB and API serialization may reorder keys; provenance must not depend on their order.
export function instagramDescriptorHash(d:InstagramImageDescriptor):string {
  return digest(JSON.stringify({version:d.version,source_checksum:d.source_checksum,checksum:d.checksum,mime:d.mime,width:d.width,height:d.height,bytes:d.bytes,background:d.background,quality:d.quality}));
}
function dimensions(width: number, height: number,story=false): void {
  const ratio = width / height;
  if (width < INSTAGRAM_IMAGE_POLICY.minWidth || width > 8192 || height > 8192 ||
      width * height > INSTAGRAM_IMAGE_POLICY.maxPixels || (story?Math.abs(ratio-9/16)>.01:ratio < INSTAGRAM_IMAGE_POLICY.minRatio || ratio > INSTAGRAM_IMAGE_POLICY.maxRatio)) {
    throw new InstagramImageError('dimensions_unsupported');
  }
}

/** Internal buffer preparation only. It never fetches, stores, exposes or publishes media. */
export async function renderInstagramImage(source: Buffer, expectedChecksum: string, options: InstagramImageOptions = {}): Promise<InstagramImageDerivative> {
  if (!Buffer.isBuffer(source) || source.length < 12) throw new InstagramImageError('source_invalid');
  if (source.length > INSTAGRAM_IMAGE_POLICY.maxBytes) throw new InstagramImageError('image_too_large');
  if (typeof expectedChecksum !== 'string' || !/^[a-f0-9]{64}$/.test(expectedChecksum) || digest(source) !== expectedChecksum) throw new InstagramImageError('source_changed');
  if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !['background','placement'].includes(key)) || options.placement!==undefined&&options.placement!=='story' ||
      options.background !== undefined && (typeof options.background !== 'string' || !/^#[a-fA-F0-9]{6}$/.test(options.background))) throw new InstagramImageError('options_invalid');
  if (source.subarray(0, 4).toString('ascii') !== 'RIFF' || source.subarray(8, 12).toString('ascii') !== 'WEBP') throw new InstagramImageError('source_invalid');
  // Own the input during asynchronous decoding; caller mutation cannot change a checked source.
  const bytes = Buffer.from(source);
  const background = options.background?.toLowerCase() ?? null;
  try {
    const image = sharp(bytes, {limitInputPixels: INSTAGRAM_IMAGE_POLICY.maxPixels, failOn: 'warning', animated: true});
    const metadata = await image.metadata();
    if (metadata.format !== 'webp' || (metadata.pages ?? 1) !== 1 || !metadata.width || !metadata.height) throw new InstagramImageError('source_invalid');
    const rotated = [5, 6, 7, 8].includes(metadata.orientation ?? 1);
    dimensions(rotated ? metadata.height : metadata.width, rotated ? metadata.width : metadata.height,options.placement==='story');
    if (metadata.hasAlpha && background === null) throw new InstagramImageError('background_required');
    let pipeline = image.rotate().resize({width: INSTAGRAM_IMAGE_POLICY.maxWidth, withoutEnlargement: true});
    if (background !== null) pipeline = pipeline.flatten({background});
    const output = await pipeline.toColourspace('srgb').jpeg({quality: INSTAGRAM_IMAGE_POLICY.quality, chromaSubsampling: '4:4:4'}).toBuffer({resolveWithObject: true});
    dimensions(output.info.width, output.info.height,options.placement==='story');
    if (output.data.length > INSTAGRAM_IMAGE_POLICY.maxBytes) throw new InstagramImageError('image_too_large');
    const descriptor: InstagramImageDescriptor = {
      version: options.placement==='story'?'instagram-story-jpeg-v1':INSTAGRAM_IMAGE_POLICY.version, source_checksum: expectedChecksum, checksum: digest(output.data), mime: 'image/jpeg',
      width: output.info.width, height: output.info.height, bytes: output.data.length, background, quality: INSTAGRAM_IMAGE_POLICY.quality,
    };
    return {descriptor, transform_hash: instagramDescriptorHash(descriptor), bytes: output.data};
  } catch (error) {
    if (error instanceof InstagramImageError) throw error;
    throw new InstagramImageError('source_invalid');
  }
}
