import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { errorText } from '../lib/format';
import { Button, Message, inputClass } from './ui';

const EDITABLE = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];

// Optional chapters for one story: each has text and at most one photo or
// video placed above it. save_story_chapters() enforces the rules (editor
// role, editable story, text required, media from this story, not rejected).
export default function ChapterEditor({ story, refreshKey, onChange }) {
  const [chapters, setChapters] = useState([]);
  const [media, setMedia] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const editable = EDITABLE.includes(story.status);

  useEffect(() => {
    let active = true;
    Promise.all([
      supabase.rpc('get_story_chapters', { p_story_id: story.id }),
      supabase.rpc('get_story_media', { p_story_id: story.id }),
    ]).then(([c, m]) => {
      if (!active) return;
      if (c.error || m.error) { setMessage('Error: ' + errorText(c.error || m.error)); return; }
      setChapters((c.data || []).map((ch) => ({ heading: ch.heading || '', body: ch.body, media_id: ch.media_id || '' })));
      setMedia((m.data || []).filter((item) => item.status !== 'REJECTED'));
      setDirty(false);
    });
    return () => { active = false; };
  }, [story.id, refreshKey]);

  const edit = (fn) => { setChapters(fn); setDirty(true); };
  const update = (index, patch) => edit((list) => list.map((ch, i) => (i === index ? { ...ch, ...patch } : ch)));
  const move = (index, delta) => edit((list) => {
    const next = [...list];
    const target = index + delta;
    if (target < 0 || target >= next.length) return list;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  });

  async function save() {
    setBusy(true);
    setMessage('');
    const { error } = await supabase.rpc('save_story_chapters', {
      p_story_id: story.id,
      p_chapters: chapters.map((ch) => ({ heading: ch.heading, body: ch.body, media_id: ch.media_id || null })),
    });
    setBusy(false);
    if (error) { setMessage('Error: ' + errorText(error)); return; }
    setMessage('Chapters saved.');
    setDirty(false);
    onChange?.();
  }

  function startFromStory() {
    const parts = String(story.full_story || '').split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
    edit(() => parts.slice(0, 50).map((body) => ({ heading: '', body, media_id: '' })));
  }

  return (
    <section className="border-t border-slate-200 pt-5 space-y-3" aria-labelledby={`chapters-${story.id}`}>
      <h4 id={`chapters-${story.id}`} className="font-semibold text-sm">Chapters and media placement (optional)</h4>
      <p className="text-xs text-slate-500">
        With chapters, the public page shows them in order, each with its photo or video, instead of the plain story text.
        Only approved media appears publicly, and the story cannot be approved while a chapter uses unapproved media.
      </p>
      <Message text={message} />

      {chapters.map((ch, index) => (
        <div key={index} className="border border-slate-200 rounded-xl p-3 space-y-2 text-xs bg-white">
          <div className="flex justify-between items-center">
            <strong>Chapter {index + 1}</strong>
            {editable && (
              <span className="flex gap-1">
                <button type="button" className="p-1 rounded hover:bg-slate-100" onClick={() => move(index, -1)} aria-label={`Move chapter ${index + 1} up`}><ArrowUp size={14} /></button>
                <button type="button" className="p-1 rounded hover:bg-slate-100" onClick={() => move(index, 1)} aria-label={`Move chapter ${index + 1} down`}><ArrowDown size={14} /></button>
                <button type="button" className="p-1 rounded hover:bg-red-50 text-red-700" onClick={() => edit((list) => list.filter((_, i) => i !== index))} aria-label={`Remove chapter ${index + 1}`}><Trash2 size={14} /></button>
              </span>
            )}
          </div>
          <input value={ch.heading} disabled={!editable} maxLength={300} onChange={(e) => update(index, { heading: e.target.value })}
            placeholder="Heading (optional)" className={inputClass} aria-label={`Chapter ${index + 1} heading`} />
          <textarea value={ch.body} disabled={!editable} rows={4} onChange={(e) => update(index, { body: e.target.value })}
            placeholder="Chapter text" className={inputClass} aria-label={`Chapter ${index + 1} text`} />
          <select value={ch.media_id} disabled={!editable} onChange={(e) => update(index, { media_id: e.target.value })}
            className={inputClass} aria-label={`Chapter ${index + 1} media`}>
            <option value="">No photo or video</option>
            {media.map((m) => (
              <option key={m.id} value={m.id}>
                {m.mime_type.startsWith('video/') ? 'Video: ' : 'Photo: '}{m.caption || m.original_filename || 'untitled'} ({m.status.toLowerCase()})
              </option>
            ))}
          </select>
        </div>
      ))}

      {editable && (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" className="text-xs" onClick={() => edit((list) => [...list, { heading: '', body: '', media_id: '' }])}><Plus size={13} aria-hidden="true" /> Add chapter</Button>
          {chapters.length === 0 && <Button variant="outline" className="text-xs" onClick={startFromStory}>Split story text into chapters</Button>}
          <Button className="text-xs" busy={busy} disabled={!dirty} onClick={save}>Save chapters</Button>
        </div>
      )}
    </section>
  );
}
