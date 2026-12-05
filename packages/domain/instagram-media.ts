import {DomainError, type Principal} from './index.js';
import {requireResourceId} from './access.js';
import type {MediaService} from './media.js';
import {InstagramImageError, renderInstagramImage, type InstagramImageDerivative, type InstagramImageOptions} from '../providers/instagram-image.js';

type PreparedImage = InstagramImageDerivative & {brand_id: string; source_asset_id: string};
const missing = () => new DomainError(404, 'not_found', 'Aset tidak ditemukan.');
const changed = () => new DomainError(409, 'asset_changed', 'Aset berubah. Periksa kembali media yang dipilih.');
const messages = {
  source_invalid: 'Gambar kanonik tidak dapat dibaca sebagai gambar statis.',
  source_changed: 'Integritas sumber gambar belum dapat diverifikasi.',
  image_too_large: 'Gambar melebihi batas persiapan lokal 5 MiB.',
  dimensions_unsupported: 'Persiapan IG lokal mendukung rasio 4:5 sampai 1,91:1 dan lebar minimal 320 piksel. Pilih atau edit gambar terlebih dahulu.',
  background_required: 'Pilih warna latar JPEG untuk gambar transparan.',
  options_invalid: 'Pilihan warna latar harus berupa warna heksadesimal enam digit.',
} as const;

/** Shared internal service seam for future panel/MCP integration; no HTTP or public-media route. */
export class InstagramMediaPreparationService {
  constructor(private readonly media: Pick<MediaService, 'get' | 'read'>) {}

  async prepare(principal: Principal, input: {brand_id: string; asset_id: string; expected_checksum: string; options?: InstagramImageOptions}): Promise<PreparedImage> {
    requireResourceId(input.brand_id); requireResourceId(input.asset_id);
    // Capture intent before any asynchronous IO. No caller-owned options survive into decoding.
    const brandId = input.brand_id;
    const assetId = input.asset_id;
    const checksum = input.expected_checksum;
    const actor = {...principal};
    if (input.options !== undefined && (!input.options || typeof input.options !== 'object' || Array.isArray(input.options))) throw new DomainError(422, 'instagram_options_invalid', messages.options_invalid);
    const options = input.options === undefined ? {} : {...input.options};
    if (typeof checksum !== 'string' || !/^[a-f0-9]{64}$/.test(checksum)) throw new DomainError(422, 'payload_invalid', 'Checksum media tidak valid.');
    const source = await this.media.read(actor, assetId);
    if (source.asset.brand_id !== brandId) throw missing();
    if (source.asset.checksum !== checksum) throw changed();
    if (source.asset.mime !== 'image/webp') throw new DomainError(422, 'instagram_image_invalid', messages.source_invalid);
    let derivative: InstagramImageDerivative;
    try { derivative = await renderInstagramImage(source.bytes, checksum, options); }
    catch (error) {
      if (!(error instanceof InstagramImageError)) throw error;
      throw new DomainError(422, `instagram_${error.code}`, messages[error.code]);
    }
    // MediaService rechecks active owner/delegation/brand after CPU work, including grant revocation.
    const current = await this.media.get(actor, assetId);
    if (current.brand_id !== brandId) throw missing();
    if (current.checksum !== checksum) throw changed();
    return {...derivative, brand_id: brandId, source_asset_id: assetId};
  }
}
