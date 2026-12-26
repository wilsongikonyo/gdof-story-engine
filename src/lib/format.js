import { categoryName } from '../../shared/categories.js';

export { categoryName };

export function formatDate(value) {
  if (!value) return '';
  return new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '';
  return new Date(value).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function formatSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  return bytes >= 1024 * 1024 ? (bytes / (1024 * 1024)).toFixed(1) + ' MB' : Math.round(bytes / 1024) + ' KB';
}

// Value for <input type="datetime-local"> in the browser's time zone.
export function toLocalInput(date) {
  const d = new Date(date);
  const pad = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

// Public pages show this instead of technical database messages.
export const PUBLIC_LOAD_ERROR = 'Stories could not be loaded right now. Please try again in a few minutes.';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isStoryId(value) {
  return UUID_PATTERN.test(String(value || ''));
}

// Supabase / PostgREST errors carry a message; never show raw objects.
export function errorText(error) {
  if (!error) return '';
  return error.message || String(error);
}

export const STATUS_LABELS = {
  DRAFT: 'Draft',
  PENDING_APPROVAL: 'Pending review',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  PUBLISHED: 'Published',
};
