import { supabase } from './supabase';
import { API_BASE_URL } from './media';

// Admin actions (/api/v1/manage) with the signed-in admin's Supabase token.
// The Worker asks PostgreSQL whether the caller is an admin.
export async function adminRequest(action, payload = {}) {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error('Sign in as an admin first.');

  let response;
  try {
    response = await fetch(`${API_BASE_URL}/api/v1/manage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ...payload }),
    });
  } catch {
    throw new Error('The Story Engine API could not be reached. Check your connection and try again.');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
  return result;
}
