import React, { useEffect, useState } from 'react';
import { supabase } from '../lib/supabase';
import { publicImageUrl } from '../lib/media';

// Public view. get_public_story_chapters() returns rows only for PUBLISHED
// stories, and image fields only for APPROVED images. Falls back to the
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

  if (!chapters || chapters.length === 0) {
    return (
      <p className="text-slate-700 text-sm leading-7 whitespace-pre-line">
        {story.full_story}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {chapters.map((chapter) => (
        <section key={chapter.chapter_number}>
          {chapter.heading && <h4 className="font-semibold mb-2">{chapter.heading}</h4>}
          {chapter.image_url && (
            <figure className="mb-3">
              <img src={publicImageUrl(chapter.image_url)} alt={chapter.alt_text || ''} loading="lazy" className="rounded-lg w-full" />
              {chapter.caption && <figcaption className="text-xs text-slate-500 mt-1">{chapter.caption}</figcaption>}
            </figure>
          )}
          <p className="text-slate-700 text-sm leading-7 whitespace-pre-line">{chapter.body}</p>
        </section>
      ))}
    </div>
  );
}
