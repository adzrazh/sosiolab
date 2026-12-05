import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import sharp from 'sharp';
import {INSTAGRAM_IMAGE_POLICY, InstagramImageError, renderInstagramImage} from '../packages/providers/instagram-image.js';

const hash = (input: Buffer | string) => createHash('sha256').update(input).digest('hex');
const webp = (width = 800, height = 1000) => sharp({create: {width, height, channels: 3, background: '#3366bb'}}).webp({lossless: true}).toBuffer();
const code = (expected: string) => (error: unknown) => error instanceof InstagramImageError && error.code === expected;

test('Instagram derivative is a real metadata-free JPEG with immutable source and exact provenance', async () => {
  const source = await sharp({create: {width: 800, height: 1000, channels: 3, background: '#3366bb'}})
    .withExif({IFD0: {Artist: 'PRIVATE FIXTURE', ImageDescription: 'DO NOT PROPAGATE'}}).webp({lossless: true}).toBuffer();
  const original = Buffer.from(source);
  const result = await renderInstagramImage(source, hash(source));
  const metadata = await sharp(result.bytes).metadata();
  assert.equal(metadata.format, 'jpeg'); assert.equal(metadata.width, 800); assert.equal(metadata.height, 1000);
  assert.equal(metadata.exif, undefined); assert.equal(metadata.icc, undefined); assert.equal(metadata.hasAlpha, false);
  assert.equal(result.descriptor.source_checksum, hash(source)); assert.equal(result.descriptor.checksum, hash(result.bytes));
  assert.equal(result.descriptor.bytes, result.bytes.length); assert.equal(result.descriptor.mime, 'image/jpeg');
  assert.equal(result.transform_hash, hash(JSON.stringify(result.descriptor)));
  assert.deepEqual(source, original); assert.equal(result.bytes.includes(Buffer.from('PRIVATE FIXTURE')), false);
  const repeat = await renderInstagramImage(source, hash(source));
  assert.deepEqual(repeat.bytes, result.bytes); assert.equal(repeat.transform_hash, result.transform_hash);
});

test('resize preserves framing and never enlarges; EXIF orientation is applied before dimension checks', async () => {
  const source = await webp(1600, 2000);
  const result = await renderInstagramImage(source, hash(source));
  assert.equal(result.descriptor.width, 1440); assert.equal(result.descriptor.height, 1800);
  const small = await webp(320, 400);
  const unchanged = await renderInstagramImage(small, hash(small));
  assert.equal(unchanged.descriptor.width, 320); assert.equal(unchanged.descriptor.height, 400);
  const rotated = await sharp({create: {width: 1000, height: 800, channels: 3, background: '#369'}})
    .withMetadata({orientation: 6}).webp({lossless: true}).toBuffer();
  const oriented = await renderInstagramImage(rotated, hash(rotated));
  assert.equal(oriented.descriptor.width, 800); assert.equal(oriented.descriptor.height, 1000);
  assert.equal((await sharp(oriented.bytes).metadata()).orientation, undefined);
});

test('transparent images require an explicit background and the chosen color changes bytes and provenance', async () => {
  const source = await sharp({create: {width: 400, height: 500, channels: 4, background: '#00000000'}}).webp({lossless: true}).toBuffer();
  await assert.rejects(renderInstagramImage(source, hash(source)), code('background_required'));
  const white = await renderInstagramImage(source, hash(source), {background: '#FFFFFF'});
  const cream = await renderInstagramImage(source, hash(source), {background: '#f4e9d8'});
  const pixels = await sharp(white.bytes).raw().toBuffer();
  assert.ok(pixels[0] > 250 && pixels[1] > 250 && pixels[2] > 250);
  assert.equal(white.descriptor.background, '#ffffff');
  assert.notEqual(white.descriptor.checksum, cream.descriptor.checksum);
  assert.notEqual(white.transform_hash, cream.transform_hash);
});

test('corrupt, spoofed, animated, excessive and changed input fail without leaking decoder messages', async () => {
  const valid = await webp();
  await assert.rejects(renderInstagramImage(valid, '0'.repeat(64)), code('source_changed'));
  await assert.rejects(renderInstagramImage(Buffer.alloc(INSTAGRAM_IMAGE_POLICY.maxBytes + 1), '0'.repeat(64)), code('image_too_large'));
  const png = await sharp({create: {width: 400, height: 500, channels: 3, background: '#fff'}}).png().toBuffer();
  await assert.rejects(renderInstagramImage(png, hash(png)), code('source_invalid'));
  const broken = Buffer.concat([valid.subarray(0, 30), Buffer.from('PRIVATE PATH OR CONTENT')]);
  await assert.rejects(renderInstagramImage(broken, hash(broken)), error => {
    assert.ok(error instanceof InstagramImageError); assert.equal(error.message, 'source_invalid'); return true;
  });
  const frames = Buffer.alloc(400 * 1000 * 3, 0x33); frames.fill(0xaa, frames.length / 2);
  const animated = await sharp(frames, {raw: {width: 400, height: 1000, pageHeight: 500, channels: 3}}).webp({loop: 0, delay: [100, 100]}).toBuffer();
  assert.equal((await sharp(animated, {animated: true}).metadata()).pages, 2);
  await assert.rejects(renderInstagramImage(animated, hash(animated)), code('source_invalid'));
});

test('unsupported geometry is rejected without silent cropping and options cannot request another format', async () => {
  for (const [width, height] of [[319, 399], [600, 800], [2000, 500], [8193, 5000], [4000, 4100]]) {
    const source = await webp(width, height);
    await assert.rejects(renderInstagramImage(source, hash(source)), error => error instanceof InstagramImageError && ['dimensions_unsupported', 'source_invalid'].includes(error.code));
  }
  const source = await webp();
  for (const options of [{background: 'red'}, {background: '#fff'}, {background: 'https://private.invalid'}, {format: 'png'}, null, []]) {
    await assert.rejects(renderInstagramImage(source, hash(source), options as never), code('options_invalid'));
  }
});

test('caller mutation while asynchronous decoding runs cannot change the checked source or options', async () => {
  const source = await webp(); const checksum = hash(source);
  const options = {background: '#ffffff'};
  const pending = renderInstagramImage(source, checksum, options);
  source.fill(0); options.background = '#000000';
  const result = await pending;
  assert.equal(result.descriptor.source_checksum, checksum); assert.equal(result.descriptor.background, '#ffffff');
  assert.equal((await sharp(result.bytes).metadata()).format, 'jpeg');
});
