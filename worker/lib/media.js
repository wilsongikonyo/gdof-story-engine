// Story media. Files live in a PRIVATE Supabase Storage bucket with no
// storage policies; only this Worker (service role) reads or writes them.
// Every editor action is authorised by PostgreSQL: the Worker calls database
// functions with the editor's own access token.
import { HttpError, UUID_RE, bearerToken, clientIp, json, readJson, requiredEnv, text } from './http.js';
import { bytesToBase64 } from './crypto.js';
import { requireEditor } from './auth.js';
import { enforceRateLimit } from './ratelimit.js';
import { jwtClaims, serviceRpc, storageRequest, supabaseBase, userRpc } from './supabase.js';
import { createResponse, parseJsonOutput } from './openai.js';

export const MEDIA_BUCKET = 'story-media';
export const MEDIA_TYPES = {
  'image/jpeg': { ext: 'jpg', max: 5 * 1024 * 1024 },
  'image/png': { ext: 'png', max: 5 * 1024 * 1024 },
  'image/webp': { ext: 'webp', max: 5 * 1024 * 1024 },
  'video/mp4': { ext: 'mp4', max: 25 * 1024 * 1024 },
  'video/webm': { ext: 'webm', max: 25 * 1024 * 1024 },
};
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const MEDIA_CAPTION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { caption: { type: 'string' }, alt_text: { type: 'string' } },
  required: ['caption', 'alt_text'],
};

const ascii = (bytes, start, end) => String.fromCharCode(...bytes.slice(start, end));

// Detect the real type from the file's first bytes. The declared type and
// the file name are never trusted.
export function sniffMediaType(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length >= 8 && png.every((value, index) => bytes[index] === value)) return 'image/png';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP') return 'image/webp';
  // ISO base media (MP4): box "ftyp" at offset 4 with an MP4 brand. QuickTime
  // ('qt  ') and HEIF/AVIF still-image brands are refused.
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === 'ftyp') {
    const brand = ascii(bytes, 8, 12);
    if (['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash', 'mmp4'].includes(brand)) return 'video/mp4';
    return null;
  }
  // WebM: EBML header with DocType "webm" near the start.
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return ascii(bytes, 0, Math.min(bytes.length, 64)).includes('webm') ? 'video/webm' : null;
  }
  return null;
}

export const sniffImageType = (bytes) => {
  const type = sniffMediaType(bytes);
  return type && type.startsWith('image/') ? type : null;
};

export function objectPath(storagePath) {
  return MEDIA_BUCKET + '/' + storagePath.split('/').map(encodeURIComponent).join('/');
}

async function deleteObject(env, storagePath) {
  try {
    await storageRequest(env, 'object/' + MEDIA_BUCKET, {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prefixes: [storagePath] }),
    });
  } catch (error) {
    // The database row is already REMOVED, so the file is unreachable; it
    // only wastes space. Logged for cleanup.
    console.error('Could not delete stored file (orphan left):', storagePath, error.message);
  }
}

export async function uploadStoryMedia(request, env) {
  const token = bearerToken(request);
  const editorId = await requireEditor(env, token);
  await enforceRateLimit(env, 'media_upload', editorId || clientIp(request));

  const declaredLength = Number(request.headers.get('content-length') || 0);
  if (declaredLength > MAX_UPLOAD_BYTES + 64 * 1024) throw new HttpError(413, 'Files must be 25 MB or smaller (images 5 MB).');

  let form;
  try { form = await request.formData(); } catch { throw new HttpError(400, 'Send the file as multipart/form-data.'); }
  const storyId = String(form.get('story_id') || '');
  const replacesId = String(form.get('replaces_media_id') || '');
  const file = form.get('file');
  if (!UUID_RE.test(storyId)) throw new HttpError(400, 'A valid story_id is required.');
  if (replacesId && !UUID_RE.test(replacesId)) throw new HttpError(400, 'replaces_media_id must be a valid ID.');
  if (!file || typeof file.arrayBuffer !== 'function') throw new HttpError(400, 'A media file is required.');
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'Files must be 25 MB or smaller (images 5 MB).');

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes.length === 0) throw new HttpError(400, 'The file is empty.');
  const sniffed = sniffMediaType(bytes);
  if (!sniffed) throw new HttpError(415, 'Only JPEG, PNG and WebP images and MP4 or WebM videos are accepted.');
  if (file.type && file.type !== sniffed) throw new HttpError(415, "The file's contents do not match its type (" + file.type + ').');
  const rule = MEDIA_TYPES[sniffed];
  if (bytes.length > rule.max) {
    throw new HttpError(413, sniffed.startsWith('image/') ? 'Images must be 5 MB or smaller.' : 'Videos must be 25 MB or smaller.');
  }

  const storagePath = storyId + '/' + crypto.randomUUID() + '.' + rule.ext;
  await storageRequest(env, 'object/' + objectPath(storagePath), {
    method: 'POST',
    headers: { 'content-type': sniffed, 'x-upsert': 'false' },
    body: bytes,
  });

  let mediaId;
  try {
    mediaId = await userRpc(env, token, 'register_story_media', {
      p_story_id: storyId,
      p_storage_path: storagePath,
      p_mime_type: sniffed,
      p_size_bytes: bytes.length,
      p_original_filename: text(file.name, 200) || null,
    });
  } catch (error) {
    // The database refused (e.g. story not editable): remove the orphan file.
    await deleteObject(env, storagePath);
    throw error;
  }

  if (replacesId) {
    try {
      const oldPath = await userRpc(env, token, 'replace_story_media', { p_old_id: replacesId, p_new_id: mediaId });
      if (oldPath) await deleteObject(env, oldPath);
    } catch (error) {
      throw new HttpError(error.status || 502,
        'The new file was uploaded (it is listed as pending), but replacing the old one failed: ' + error.message);
    }
    return json({ message: 'Media replaced. The new file needs a caption, alt text and approval.', media_id: mediaId, media_type: sniffed }, 201);
  }
  return json({ message: 'Media uploaded. It needs a caption, alt text and approval.', media_id: mediaId, media_type: sniffed }, 201);
}

async function editorMediaFile(env, token, mediaId) {
  if (!UUID_RE.test(String(mediaId || ''))) throw new HttpError(400, 'A valid media_id is required.');
  await requireEditor(env, token);
  const rows = await userRpc(env, token, 'get_media_file', { p_media_id: mediaId });
  const file = Array.isArray(rows) ? rows[0] : null;
  if (!file) throw new HttpError(404, 'Media not found.');
  return file;
}

export async function removeStoryMedia(request, env) {
  const token = bearerToken(request);
  const body = (await readJson(request)) || {};
  if (!UUID_RE.test(String(body.media_id || ''))) throw new HttpError(400, 'A valid media_id is required.');
  await requireEditor(env, token);
  const path = await userRpc(env, token, 'remove_story_media', { p_media_id: body.media_id, p_comment: text(body.comment, 500) || null });
  if (path) await deleteObject(env, path);
  return json({ message: 'Media removed.' });
}

export async function suggestMediaCaption(request, env) {
  requiredEnv(env, ['OPENAI_API_KEY']);
  const token = bearerToken(request);
  const body = (await readJson(request)) || {};
  const file = await editorMediaFile(env, token, body.media_id);
  if (!file.mime_type.startsWith('image/')) throw new HttpError(409, 'AI suggestions are only available for images. Write the video description yourself.');
  if (!['DRAFT', 'PENDING_APPROVAL', 'REJECTED'].includes(file.story_status)) {
    // Checked before anything is sent to OpenAI.
    throw new HttpError(409, 'Media can only change while the story is DRAFT, PENDING_APPROVAL or REJECTED.');
  }
  await enforceRateLimit(env, 'ai_caption', jwtClaims(token).sub || clientIp(request));

  const download = await storageRequest(env, 'object/' + objectPath(file.storage_path));
  const bytes = new Uint8Array(await download.arrayBuffer());

  const responseData = await createResponse(env, {
    instructions: [
      'You write image captions and alt text for Global Development and Opportunity Foundation (GDOF) nonprofit stories.',
      'Describe only what is visible. Do not identify, name or guess the identity, age, health, ethnicity, religion or circumstances of any person.',
      'Do not read out or repeat names, phone numbers, addresses, ID numbers or other personal details visible in the image.',
      'Do not invent places, dates, programmes or outcomes. Use dignified, people-first language.',
      'caption: one short sentence suitable under the image. alt_text: a concise, factual description for screen readers (under 200 characters).',
      'This is a suggestion that an editor will review.',
    ].join('\n'),
    input: [{
      role: 'user',
      content: [
        { type: 'input_text', text: 'Suggest a caption and alt text for this story image.' },
        { type: 'input_image', image_url: 'data:' + file.mime_type + ';base64,' + bytesToBase64(bytes) },
      ],
    }],
    max_output_tokens: 400,
    text: { format: { type: 'json_schema', name: 'gdof_image_caption', strict: true, schema: MEDIA_CAPTION_SCHEMA } },
  });
  const suggestion = parseJsonOutput(responseData);
  const clean = { caption: text(suggestion.caption, 1000), alt_text: text(suggestion.alt_text, 1000) };

  await userRpc(env, token, 'save_media_ai_suggestion', {
    p_media_id: body.media_id,
    p_caption: clean.caption,
    p_alt_text: clean.alt_text,
  });
  return json({ message: 'Suggestion saved. An editor must accept or edit it before approval.', suggestion: clean });
}

export async function mediaPreviewUrl(request, env) {
  const token = bearerToken(request);
  const body = (await readJson(request)) || {};
  const file = await editorMediaFile(env, token, body.media_id);
  const expiresIn = 300;
  const signed = await storageRequest(env, 'object/sign/' + objectPath(file.storage_path), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expiresIn }),
  });
  const data = await signed.json();
  const signedPath = data.signedURL || data.signedUrl;
  if (!signedPath) throw new HttpError(502, 'Storage did not return a signed URL.');
  return json({ url: supabaseBase(env) + '/storage/v1' + signedPath, expires_in: expiresIn, mime_type: file.mime_type });
}

// Public: only APPROVED media of PUBLISHED stories. Everything else is 404.
// Whole-file responses are cached at the edge for 5 minutes; Range requests
// (video seeking) are passed through to storage.
export async function servePublicMedia(request, env, ctx) {
  const mediaId = new URL(request.url).pathname.slice('/api/v1/media/'.length);
  if (!UUID_RE.test(mediaId)) return json({ error: 'Not found' }, 404);
  const range = request.headers.get('range');
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  const cacheKey = new Request(new URL(request.url).toString(), { method: 'GET' });

  if (cache && !range) {
    const hit = await cache.match(cacheKey);
    if (hit) return hit;
  }

  await enforceRateLimit(env, 'public_media', clientIp(request));
  const rows = await serviceRpc(env, 'get_public_media', { p_media_id: mediaId });
  const file = Array.isArray(rows) ? rows[0] : null;
  if (!file) return json({ error: 'Not found' }, 404);

  const download = await storageRequest(env, 'object/' + objectPath(file.storage_path), {
    headers: range ? { range } : {},
  });
  const headers = {
    'content-type': file.mime_type,
    'cache-control': 'public, max-age=300',
    'x-content-type-options': 'nosniff',
    'content-security-policy': "default-src 'none'",
    'accept-ranges': 'bytes',
  };
  for (const name of ['content-length', 'content-range']) {
    const value = download.headers.get(name);
    if (value) headers[name] = value;
  }
  const response = new Response(download.body, { status: download.status === 206 ? 206 : 200, headers });
  if (cache && !range && response.status === 200 && ctx?.waitUntil) {
    ctx.waitUntil(cache.put(cacheKey, response.clone()).catch(() => {}));
  }
  return response;
}
