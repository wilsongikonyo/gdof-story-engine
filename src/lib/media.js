import { supabase } from './supabase';

// Worker base URL; empty means same origin (Vite dev proxy forwards /api).
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

async function accessToken() {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in again to manage images.');
  return token;
}

async function workerRequest(path, { body, json } = {}) {
  const token = await accessToken();
  const response = await fetch(`${API_BASE_URL}${path}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      ...(json ? { 'content-type': 'application/json' } : {}),
    },
    body: json ? JSON.stringify(json) : body,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data;
}

export function uploadStoryImage(storyId, file) {
  const form = new FormData();
  form.append('story_id', storyId);
  form.append('file', file);
  return workerRequest('/api/v1/media/upload', { body: form });
}

export function suggestImageText(mediaId) {
  return workerRequest('/api/v1/media/suggest', { json: { media_id: mediaId } });
}

export function imagePreviewUrl(mediaId) {
  return workerRequest('/api/v1/media/preview-url', { json: { media_id: mediaId } });
}

// Public image address returned by get_public_story_chapters (a relative path).
export function publicImageUrl(path) {
  return path ? `${API_BASE_URL}${path}` : null;
}
