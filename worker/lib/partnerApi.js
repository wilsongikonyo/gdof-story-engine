import { CATEGORY_SLUGS } from '../../shared/categories.js';
import { HttpError, json } from './http.js';
import { sha256 } from './crypto.js';
import { enforceRateLimit } from './ratelimit.js';
import { serviceRpc, supabaseRequest } from './supabase.js';

const PUBLIC_COLUMNS = 'id,category_slug,title,summary,full_story,media,external_reference_url,is_featured,published_at,created_at,updated_at';

// GET /api/v1/stories (partner x-api-key). PUBLISHED stories only.
// Query: limit (1-50), offset, category, featured=true, q (full-text search),
// include=chapters (limit <= 10; media paths become absolute URLs).
export async function listPublishedStories(request, env) {
  const apiKey = request.headers.get('x-api-key');
  if (!apiKey) return json({ error: 'An x-api-key is required.' }, 401);
  if (apiKey.length > 200) return json({ error: 'Invalid or revoked API key.' }, 401);
  const keyHash = await sha256(apiKey);
  const keys = await supabaseRequest(env, 'api_keys?select=id,client_name&key_hash=eq.' + keyHash + '&revoked_at=is.null&limit=1');
  if (!keys?.length) return json({ error: 'Invalid or revoked API key.' }, 401);
  await enforceRateLimit(env, 'partner_api', keyHash);

  const url = new URL(request.url);
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 5, 1), 50);
  const offset = Math.min(Math.max(Number(url.searchParams.get('offset')) || 0, 0), 10000);
  const category = url.searchParams.get('category');
  const featured = url.searchParams.get('featured') === 'true';
  const query = (url.searchParams.get('q') || '').trim().slice(0, 200);
  const withChapters = url.searchParams.get('include') === 'chapters';

  if (withChapters && limit > 10) throw new HttpError(400, 'include=chapters allows at most limit=10.');
  // An unknown category matches nothing (as before Stage 5); it is never
  // passed to the database.
  if (category && !CATEGORY_SLUGS.includes(category)) {
    return json({ client: keys[0].client_name, count: 0, offset, stories: [] });
  }

  const params = new URLSearchParams({
    select: PUBLIC_COLUMNS,
    status: 'eq.PUBLISHED',
    order: 'published_at.desc.nullslast,created_at.desc',
    limit: String(limit),
    offset: String(offset),
  });
  if (category) params.set('category_slug', 'eq.' + category);
  if (featured) params.set('is_featured', 'eq.true');
  if (query) params.set('search_vector', 'wfts(english).' + query);
  const stories = await supabaseRequest(env, 'stories?' + params.toString());

  if (withChapters) {
    const origin = String(env.PUBLIC_API_BASE_URL || url.origin).replace(/\/$/, '');
    await Promise.all(stories.map(async (story) => {
      const chapters = (await serviceRpc(env, 'get_public_story_chapters', { p_story_id: story.id })) || [];
      story.chapters = chapters.map((chapter) => ({
        ...chapter,
        image_url: chapter.image_url ? origin + chapter.image_url : null,
      }));
    }));
  }
  return json({ client: keys[0].client_name, count: stories.length, offset, stories });
}
