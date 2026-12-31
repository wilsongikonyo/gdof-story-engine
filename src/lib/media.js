import { supabase } from './supabase';

// Worker base URL; empty means same origin (Vite dev proxy forwards /api).
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

export const MEDIA_ACCEPT = 'image/jpeg,image/png,image/webp,video/mp4,video/webm';
export const MEDIA_LIMITS = { image: 5 * 1024 * 1024, video: 25 * 1024 * 1024 };

async function accessToken() {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Your session has ended. Sign in again.');
  return token;
}

async function workerRequest(path, { body, json } = {}) {
  const token = await accessToken();
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, ...(json ? { 'content-type': 'application/json' } : {}) },
      body: json ? JSON.stringify(json) : body,
    });
  } catch {
    throw new Error('The Story Engine API could not be reached. Check your connection and try again.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

// Checks done in the browser for a quick answer; the Worker and the
// database check everything again.
export function checkMediaFile(file) {
  const kind = file.type.startsWith('video/') ? 'video' : file.type.startsWith('image/') ? 'image' : null;
  if (!kind || !MEDIA_ACCEPT.split(',').includes(file.type)) return `${file.name}: only JPEG, PNG, WebP, MP4 and WebM files are accepted.`;
  if (file.size > MEDIA_LIMITS[kind]) return `${file.name}: ${kind === 'image' ? 'images' : 'videos'} must be ${kind === 'image' ? '5' : '25'} MB or smaller.`;
  return null;
}

export function uploadStoryMedia(storyId, file, replacesMediaId = null) {
  const form = new FormData();
  form.append('story_id', storyId);
  form.append('file', file);
  if (replacesMediaId) form.append('replaces_media_id', replacesMediaId);
  return workerRequest('/api/v1/media/upload', { body: form });
}

export const suggestImageText = (mediaId) => workerRequest('/api/v1/media/suggest', { json: { media_id: mediaId } });
export const refineStoryWithMedia = (payload) => workerRequest('/api/v1/media/refine-story', { json: payload });
export const mediaPreviewUrl = (mediaId) => workerRequest('/api/v1/media/preview-url', { json: { media_id: mediaId } });
export const removeStoryMedia = (mediaId, comment) => workerRequest('/api/v1/media/remove', { json: { media_id: mediaId, comment } });

// Public media path returned by the database (a relative /api/v1/media/... path).
export function publicMediaUrl(path) {
  return path ? `${API_BASE_URL}${path}` : null;
}
