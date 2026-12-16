import React, { useEffect, useState } from 'react';
import { Plus, ArrowUp, ArrowDown, Trash2 } from 'lucide-react';
import { supabase } from '../lib/supabase';

// Optional chapters for one story. save_story_chapters() enforces the rules
// (editor role, editable story, text required, image from this story).
export default function ChapterEditor({ story, refreshKey, onChange }) {
  const [chapters, setChapters] = useState([]);
  const [media, setMedia] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const editable = ['PENDING_APPROVAL', 'REJECTED'].includes(story.status);

  async function load() {
    const [c, m] = await Promise.all([
      supabase.rpc('get_story_chapters', { p_story_id: story.id }),
      supabase.rpc('get_story_media', { p_story_id: story.id }),
    ]);
    if (c.error || m.error) { setMessage('Error: ' + (c.error || m.error).message); return; }
    setChapters((c.data || []).map((ch) => ({ heading: ch.heading || '', body: ch.body, media_id: ch.media_id || '' })));
    setMedia((m.data || []).filter((item) => item.status !== 'REJECTED'));
  }

  useEffect(() => { load(); }, [story.id, refreshKey]);

  const update = (index, patch) => setChapters((list) => list.map((ch, i) => (i === index ? { ...ch, ...patch } : ch)));
  const move = (index, delta) => setChapters((list) => {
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
    if (error) { setMessage('Error: ' + error.message); return; }
    setMessage('Chapters saved.');
    load();
    onChange?.();
  }

  return (
    <div className="border-t pt-4 space-y-3">
      <h4 className="font-semibold text-sm">Chapters (optional)</h4>
      <p className="text-xs text-slate-500">If a story has chapters, the public page shows them instead of the full story text. Only approved images are shown publicly.</p>
      {message && <div className="bg-slate-100 rounded-lg p-2 text-xs break-words">{message}</div>}

      {chapters.map((ch, index) => (
        <div key={index} className="border rounded-lg p-3 space-y-2 text-xs">
          <div className="flex justify-between items-center">
            <strong>Chapter {index + 1}</strong>
            {editable && (
              <span className="flex gap-2">
                <button onClick={() => move(index, -1)} aria-label="Move up"><ArrowUp size={14} /></button>
                <button onClick={() => move(index, 1)} aria-label="Move down"><ArrowDown size={14} /></button>
                <button onClick={() => setChapters((list) => list.filter((_, i) => i !== index))} aria-label="Remove chapter"><Trash2 size={14} /></button>
              </span>
            )}
          </div>
          <input value={ch.heading} disabled={!editable} onChange={(e) => update(index, { heading: e.target.value })}
            placeholder="Heading (optional)" className="w-full border rounded px-2 py-1" aria-label="Chapter heading" />
          <textarea value={ch.body} disabled={!editable} onChange={(e) => update(index, { body: e.target.value })}
            rows={4} placeholder="Chapter text" className="w-full border rounded px-2 py-1" aria-label="Chapter text" />
          <select value={ch.media_id} disabled={!editable} onChange={(e) => update(index, { media_id: e.target.value })}
            className="w-full border rounded px-2 py-1" aria-label="Chapter image">
            <option value="">No image</option>
            {media.map((m) => (
              <option key={m.id} value={m.id}>{(m.caption || 'Untitled image')} ({m.status})</option>
            ))}
          </select>
        </div>
      ))}

      {editable && (
        <div className="flex gap-2">
          <button onClick={() => setChapters((list) => [...list, { heading: '', body: '', media_id: '' }])}
            className="border px-3 py-1 rounded text-xs flex items-center gap-1"><Plus size={13} /> Add chapter</button>
          <button disabled={busy} onClick={save} className="bg-emerald-800 text-white px-3 py-1 rounded text-xs disabled:opacity-50">Save chapters</button>
        </div>
      )}
    </div>
  );
}
