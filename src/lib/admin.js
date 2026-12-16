import { supabase } from './supabase';

// Worker base URL; empty means same origin (Vite dev proxy forwards /api).
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

// Admin actions (/api/v1/manage) with the signed-in admin's Supabase token.
// The Worker asks PostgreSQL whether the caller is an admin.
export async function adminRequest(action, payload = {}) {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in as an admin first.');

  const response = await fetch(`${API_BASE_URL}/api/v1/manage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}
