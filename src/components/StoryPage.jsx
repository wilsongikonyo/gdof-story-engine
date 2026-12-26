import { useEffect, useState } from 'react';
import { ArrowLeft, Check, ExternalLink, Link2, Star } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { PUBLIC_LOAD_ERROR, categoryName, formatDate, isStoryId } from '../lib/format';
import StoryChapters from './StoryChapters';
import StoryCard from './StoryCard';
import { Notice, Spinner } from './ui';

// Public story page. get_public_story() returns nothing unless the story is
// PUBLISHED, so drafts and pending stories cannot be opened by link.
export default function StoryPage({ id }) {
  const [story, setStory] = useState(undefined);
  const [related, setRelated] = useState([]);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let active = true;
    setStory(undefined);
    setError('');
    // A malformed link is simply "not found"; the database is not asked.
    if (!isStoryId(id)) { setStory(null); setRelated([]); return undefined; }
    Promise.all([
      supabase.rpc('get_public_story', { p_id: id }),
      supabase.rpc('get_related_stories', { p_id: id, p_limit: 3 }),
    ]).then(([s, r]) => {
      if (!active) return;
      if (s.error) { setError(PUBLIC_LOAD_ERROR); setStory(null); return; }
      setStory(s.data?.[0] || null);
      setRelated(r.data || []);
    });
    return () => { active = false; };
  }, [id]);

  useEffect(() => {
    if (story?.title) document.title = story.title + ' — GDOF Stories';
    return () => { document.title = 'GDOF Stories — Empowering People. Transforming Communities.'; };
  }, [story?.title]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard blocked: the address bar still has the link */ }
  }

  if (story === undefined) return <Spinner label="Loading story…" />;
  if (error) return <Notice kind="error">{error}</Notice>;
  if (!story) {
    return (
      <div className="max-w-xl mx-auto text-center bg-white border border-slate-200 rounded-2xl p-10">
        <h2 className="text-xl font-bold">Story not found</h2>
        <p className="text-slate-500 mt-2">This story is not published or the link is incorrect.</p>
        <a href="#/" className="inline-block mt-5 text-emerald-800 font-semibold hover:underline">Browse all stories</a>
      </div>
    );
  }

  // Only ordinary web links are rendered (never javascript: or data: URLs).
  const reference = /^https?:\/\//i.test(story.external_reference_url || '') ? story.external_reference_url : null;

  return (
    <article className="max-w-3xl mx-auto">
      <a href="#/" className="inline-flex items-center gap-1 text-sm text-emerald-800 hover:underline mb-6"><ArrowLeft size={15} aria-hidden="true" /> All stories</a>
      <header className="mb-8">
        <p className="text-xs font-semibold tracking-wide uppercase text-emerald-700 flex items-center gap-2">
          {story.is_featured && <span className="inline-flex items-center gap-1 text-amber-700"><Star size={13} aria-hidden="true" /> Featured ·</span>}
          {categoryName(story.category_slug)}
        </p>
        <h1 className="text-3xl sm:text-4xl font-bold mt-3 leading-tight">{story.title}</h1>
        {story.summary && <p className="text-lg text-slate-600 mt-4 leading-relaxed">{story.summary}</p>}
        <div className="flex flex-wrap items-center gap-4 mt-5 text-sm text-slate-500">
          <span>Published {formatDate(story.published_at || story.created_at)}</span>
          <button type="button" onClick={copyLink} className="inline-flex items-center gap-1 text-emerald-800 hover:underline">
            {copied ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />} {copied ? 'Link copied' : 'Copy link'}
          </button>
        </div>
      </header>

      <StoryChapters story={story} />

      {reference && (
        <p className="mt-8 text-sm">
          <a href={reference} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 text-emerald-800 hover:underline">
            Source and further reading <ExternalLink size={13} aria-hidden="true" />
          </a>
        </p>
      )}

      {related.length > 0 && (
        <aside aria-labelledby="related-heading" className="mt-16 border-t border-slate-200 pt-10">
          <h2 id="related-heading" className="text-xl font-bold mb-5">Related stories</h2>
          <div className="grid sm:grid-cols-3 gap-5">
            {related.map((item) => <StoryCard key={item.id} story={item} />)}
          </div>
        </aside>
      )}
    </article>
  );
}
