import { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { publicMediaUrl } from '../lib/media';

// Public view. get_public_story_chapters() returns rows only for PUBLISHED
// stories, and media fields only for APPROVED media. Falls back to the
// story's full text when it has no chapters.
export default function StoryChapters({ story }) {
  const [chapters, setChapters] = useState(null);

  useEffect(() => {
    let active = true;
    supabase.rpc('get_public_story_chapters', { p_story_id: story.id }).then(({ data, error }) => {
      if (active) setChapters(error ? [] : data || []);
    });
    return () => { active = false; };
  }, [story.id]);

  if (chapters === null) return <div className="h-40 bg-slate-100 rounded-xl animate-pulse" aria-hidden="true" />;

  if (chapters.length === 0) {
    return <div className="prose-story">{paragraphs(story.full_story)}</div>;
  }

  return (
    <div className="space-y-10">
      {chapters.map((chapter) => {
        const url = publicMediaUrl(chapter.image_url);
        const isVideo = (chapter.media_type || '').startsWith('video/');
        return (
          <section key={chapter.chapter_number} aria-labelledby={chapter.heading ? `chapter-${chapter.chapter_number}` : undefined}>
            {chapter.heading && <h2 id={`chapter-${chapter.chapter_number}`} className="text-xl font-bold mb-3">{chapter.heading}</h2>}
            {url && (
              <figure className="mb-5">
                {isVideo ? (
                  <video controls preload="metadata" className="rounded-xl w-full bg-black" aria-label={chapter.alt_text || chapter.caption || 'Story video'}>
                    <source src={url} type={chapter.media_type} />
                    {chapter.alt_text}
                  </video>
                ) : (
                  <img src={url} alt={chapter.alt_text || ''} loading="lazy" className="rounded-xl w-full h-auto bg-slate-100" />
                )}
                {chapter.caption && <figcaption className="text-sm text-slate-500 mt-2">{chapter.caption}</figcaption>}
              </figure>
            )}
            <div className="prose-story">{paragraphs(chapter.body)}</div>
          </section>
        );
      })}
    </div>
  );
}

// Plain text with blank-line paragraphs. Rendered as text nodes only (no HTML).
function paragraphs(text) {
  return String(text || '').split(/\n\s*\n/).filter((p) => p.trim()).map((p, index) => (
    <p key={index} className="text-slate-700 leading-8 mb-5 whitespace-pre-line">{p.trim()}</p>
  ));
}
