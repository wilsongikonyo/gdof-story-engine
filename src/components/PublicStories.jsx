import { useEffect, useState } from 'react';
import {
  BookOpen, Briefcase, Globe, GraduationCap, Heart, PawPrint, Search, ShieldCheck, Users, X,
} from 'lucide-react';
import { CATEGORIES } from '../../shared/categories.js';
import { supabase } from '../lib/supabase';
import { PUBLIC_LOAD_ERROR } from '../lib/format';
import StoryCard from './StoryCard';
import { Button, Notice, Spinner, inputClass } from './ui';

const ICONS = {
  'food-security-family-support': Heart,
  'education-bursaries': GraduationCap,
  'youth-entrepreneurship': Users,
  'employment-livelihoods': Briefcase,
  'community-development': Globe,
  'emergency-relief': ShieldCheck,
  'animal-rescue-welfare': PawPrint,
};
const PAGE_SIZE = 12;

// Public story list. search_public_stories() only ever returns PUBLISHED
// stories and public columns.
export default function PublicStories() {
  const [category, setCategory] = useState('');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [stories, setStories] = useState([]);
  const [featured, setFeatured] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  async function fetchPage(offset) {
    const { data, error: err } = await supabase.rpc('search_public_stories', {
      p_query: query || null, p_category: category || null, p_featured_only: false, p_limit: PAGE_SIZE, p_offset: offset,
    });
    if (err) throw err;
    return data || [];
  }

  useEffect(() => {
    if (!supabase) { setLoading(false); setError('The story service is not configured.'); return undefined; }
    let active = true;
    setLoading(true);
    setError('');
    fetchPage(0)
      .then((rows) => { if (active) { setStories(rows); setTotal(rows[0]?.total_count || 0); } })
      .catch(() => { if (active) setError(PUBLIC_LOAD_ERROR); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // fetchPage only reads query and category, listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, category]);

  useEffect(() => {
    if (!supabase) return;
    supabase.rpc('search_public_stories', { p_featured_only: true, p_limit: 3 })
      .then(({ data }) => setFeatured(data || []));
  }, []);

  async function loadMore() {
    setLoadingMore(true);
    try {
      const rows = await fetchPage(stories.length);
      setStories((list) => [...list, ...rows]);
    } catch {
      setError(PUBLIC_LOAD_ERROR);
    } finally {
      setLoadingMore(false);
    }
  }

  const filtering = Boolean(query || category);

  return (
    <div className="space-y-10">
      <section>
        <h2 className="text-2xl sm:text-3xl font-bold">Our Impact Stories</h2>
        <p className="text-slate-600 mt-2 max-w-2xl">Discover the programmes and people transforming communities across GDOF&apos;s seven pillars.</p>
      </section>

      {!filtering && featured.length > 0 && (
        <section aria-labelledby="featured-heading" className="space-y-4">
          <h3 id="featured-heading" className="text-lg font-bold">Featured</h3>
          <StoryCard story={featured[0]} large />
          {featured.length > 1 && (
            <div className="grid sm:grid-cols-2 gap-5">
              {featured.slice(1).map((story) => <StoryCard key={story.id} story={story} />)}
            </div>
          )}
        </section>
      )}

      <section aria-labelledby="browse-heading" className="space-y-5">
        <h3 id="browse-heading" className="sr-only">Browse stories</h3>
        <form role="search" onSubmit={(e) => { e.preventDefault(); setQuery(queryInput.trim()); }} className="flex gap-2 max-w-xl">
          <label htmlFor="story-search" className="sr-only">Search stories</label>
          <div className="relative flex-1">
            <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true" />
            <input id="story-search" type="search" value={queryInput} onChange={(e) => setQueryInput(e.target.value)}
              placeholder="Search stories" maxLength={200} className={`${inputClass} pl-9`} />
          </div>
          <Button type="submit">Search</Button>
        </form>

        <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 sm:mx-0 sm:px-0 sm:flex-wrap sm:overflow-visible" role="group" aria-label="Filter by programme">
          <button type="button" onClick={() => setCategory('')} aria-pressed={!category}
            className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium border transition ${!category ? 'bg-emerald-900 text-white border-emerald-900' : 'bg-white border-slate-300 hover:border-emerald-700'}`}>
            All programmes
          </button>
          {CATEGORIES.map((item) => {
            const Icon = ICONS[item.slug];
            const active = category === item.slug;
            return (
              <button key={item.slug} type="button" onClick={() => setCategory(active ? '' : item.slug)} aria-pressed={active}
                className={`shrink-0 whitespace-nowrap rounded-full px-4 py-2 text-sm font-medium border transition inline-flex items-center gap-2 ${active ? 'bg-emerald-900 text-white border-emerald-900' : 'bg-white border-slate-300 hover:border-emerald-700'}`}>
                <Icon size={15} aria-hidden="true" /> {item.name}
              </button>
            );
          })}
        </div>

        {filtering && (
          <p className="text-sm text-slate-600 flex items-center gap-2" role="status">
            {loading ? 'Searching…' : `${total} stor${total === 1 ? 'y' : 'ies'} found`}
            <button type="button" className="inline-flex items-center gap-1 text-emerald-800 hover:underline"
              onClick={() => { setQuery(''); setQueryInput(''); setCategory(''); }}>
              <X size={14} aria-hidden="true" /> Clear filters
            </button>
          </p>
        )}

        {error && <Notice kind="error">{error}</Notice>}

        {loading ? <Spinner label="Loading stories…" /> : stories.length === 0 ? (
          <div className="bg-white border border-slate-200 rounded-2xl p-12 text-center">
            <BookOpen size={42} className="mx-auto text-emerald-700 mb-4" aria-hidden="true" />
            <h3 className="text-xl font-bold">{filtering ? 'No stories match your search' : 'Stories are coming soon'}</h3>
            <p className="text-slate-500 mt-2">
              {filtering ? 'Try another word or programme.' : 'GDOF impact stories appear here once they have been reviewed and approved for publication.'}
            </p>
          </div>
        ) : (
          <>
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
              {stories.map((story) => <StoryCard key={story.id} story={story} />)}
            </div>
            {stories.length < total && (
              <div className="text-center">
                <Button variant="outline" busy={loadingMore} onClick={loadMore}>Load more stories</Button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}
