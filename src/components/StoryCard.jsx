import { Star } from 'lucide-react';
import { categoryName, formatDate } from '../lib/format';
import { publicMediaUrl } from '../lib/media';
import { storyHref } from '../lib/router';

export default function StoryCard({ story, large = false }) {
  const cover = publicMediaUrl(story.cover_image_path);
  return (
    <article className={`relative group bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition flex flex-col ${large ? 'md:flex-row' : ''}`}>
      {cover ? (
        <img src={cover} alt="" loading="lazy"
          className={`object-cover bg-slate-100 ${large ? 'md:w-1/2 h-56 md:h-auto' : 'h-48 w-full'}`} />
      ) : (
        <div aria-hidden="true" className={`bg-gradient-to-br from-emerald-800 to-emerald-950 ${large ? 'md:w-1/2 h-40 md:h-auto' : 'h-24'}`} />
      )}
      <div className="p-5 flex flex-col flex-1">
        <p className="text-xs font-semibold tracking-wide text-emerald-700 uppercase flex items-center gap-2">
          {story.is_featured && <span className="inline-flex items-center gap-1 text-amber-700"><Star size={13} aria-hidden="true" /> Featured ·</span>}
          {categoryName(story.category_slug)}
        </p>
        <h3 className={`font-bold mt-2 leading-snug ${large ? 'text-2xl' : 'text-lg'}`}>
          <a href={storyHref(story.id)} className="hover:text-emerald-800 focus:outline-none focus-visible:underline after:absolute after:inset-0">
            {story.title}
          </a>
        </h3>
        {story.summary && <p className="text-slate-600 text-sm mt-2 line-clamp-3">{story.summary}</p>}
        <p className="text-xs text-slate-400 mt-auto pt-4">{formatDate(story.published_at || story.created_at)}</p>
      </div>
    </article>
  );
}
