import React, { useEffect, useState } from 'react';
import { Upload, Sparkles, Check, X, Eye } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { uploadStoryImage, suggestImageText, imagePreviewUrl } from '../lib/media';

// Images for one story. The database enforces every rule (editor role,
// editable story status, caption + alt text before approval, comment to reject).
export default function MediaManager({ story, onChange }) {
  const [items, setItems] = useState([]);
  const [texts, setTexts] = useState({});
  const [previews, setPreviews] = useState({});
  const [comments, setComments] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  const editable = ['PENDING_APPROVAL', 'REJECTED'].includes(story.status);

  async function load() {
    const { data, error } = await supabase.rpc('get_story_media', { p_story_id: story.id });
    if (error) { setMessage('Error: ' + error.message); return; }
    setItems(data || []);
    setTexts(Object.fromEntries((data || []).map((m) => [m.id, { caption: m.caption || '', alt_text: m.alt_text || '' }])));
  }

  useEffect(() => { setPreviews({}); load(); }, [story.id]);

  async function run(task, success) {
    setBusy(true);
    setMessage('');
    try {
      await task();
      setMessage(success);
      await load();
      onChange?.();
    } catch (error) {
      setMessage('Error: ' + error.message);
    } finally {
      setBusy(false);
    }
  }

  const rpc = async (fn, args) => {
    const { error } = await supabase.rpc(fn, args);
    if (error) throw error;
  };

  async function showPreview(id) {
    try {
      const { url } = await imagePreviewUrl(id);
      setPreviews((p) => ({ ...p, [id]: url }));
    } catch (error) {
      setMessage('Error: ' + error.message);
    }
  }

  return (
    <div className="border-t pt-4 space-y-3">
      <h4 className="font-semibold text-sm">Images</h4>
      {message && <div className="bg-slate-100 rounded-lg p-2 text-xs break-words">{message}</div>}

      {editable ? (
        <label className="border rounded-lg px-3 py-2 text-sm inline-flex items-center gap-2 cursor-pointer">
          <Upload size={15} /> Upload image (JPEG, PNG or WebP, up to 5 MB)
          <input type="file" accept="image/jpeg,image/png,image/webp" className="hidden" disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) run(() => uploadStoryImage(story.id, file), 'Image uploaded.');
            }} />
        </label>
      ) : (
        <p className="text-xs text-slate-500">Images can only change while the story is pending or rejected.</p>
      )}

      {items.length === 0 && <p className="text-xs text-slate-500">No images yet.</p>}

      {items.map((item) => {
        const text = texts[item.id] || { caption: '', alt_text: '' };
        const setText = (patch) => setTexts((t) => ({ ...t, [item.id]: { ...text, ...patch } }));
        return (
          <div key={item.id} className="border rounded-lg p-3 space-y-2 text-xs">
            <div className="flex justify-between gap-2">
              <span className="font-semibold">{item.mime_type} · {Math.round(item.size_bytes / 1024)} KB</span>
              <span className={item.status === 'APPROVED' ? 'text-emerald-700' : item.status === 'REJECTED' ? 'text-red-700' : 'text-amber-700'}>{item.status}</span>
            </div>

            {previews[item.id] ? (
              <img src={previews[item.id]} alt={item.alt_text || 'Preview of uploaded image'} className="max-h-48 rounded" />
            ) : (
              <button onClick={() => showPreview(item.id)} className="underline flex items-center gap-1"><Eye size={13} /> Preview</button>
            )}

            {item.ai_caption_suggestion && (
              <div className="bg-amber-50 border border-amber-200 rounded p-2">
                <p className="font-semibold">AI suggestion (not used until an editor accepts it)</p>
                <p>Caption: {item.ai_caption_suggestion}</p>
                <p>Alt text: {item.ai_alt_text_suggestion}</p>
                {editable && (
                  <button className="underline mt-1" onClick={() => setText({ caption: item.ai_caption_suggestion, alt_text: item.ai_alt_text_suggestion })}>
                    Copy suggestion into the fields below
                  </button>
                )}
              </div>
            )}

            <input value={text.caption} disabled={!editable} onChange={(e) => setText({ caption: e.target.value })}
              placeholder="Caption" className="w-full border rounded px-2 py-1" aria-label="Caption" />
            <input value={text.alt_text} disabled={!editable} onChange={(e) => setText({ alt_text: e.target.value })}
              placeholder="Alt text (describe the image for screen readers)" className="w-full border rounded px-2 py-1" aria-label="Alt text" />

            {editable && (
              <div className="flex flex-wrap gap-2">
                <button disabled={busy} onClick={() => run(() => rpc('update_media_text', { p_media_id: item.id, p_caption: text.caption, p_alt_text: text.alt_text }), 'Caption and alt text saved.')}
                  className="border px-3 py-1 rounded">Save text</button>
                <button disabled={busy} onClick={() => run(() => suggestImageText(item.id), 'AI suggestion saved.')}
                  className="border px-3 py-1 rounded flex items-center gap-1"><Sparkles size={13} /> Suggest caption</button>
                {item.status === 'PENDING' && (
                  <button disabled={busy} onClick={() => run(() => rpc('review_media', { p_media_id: item.id, p_action: 'approve' }), 'Image approved.')}
                    className="bg-emerald-800 text-white px-3 py-1 rounded flex items-center gap-1"><Check size={13} /> Approve</button>
                )}
                {['PENDING', 'APPROVED'].includes(item.status) && (
                  <>
                    <input value={comments[item.id] || ''} onChange={(e) => setComments((c) => ({ ...c, [item.id]: e.target.value }))}
                      placeholder="Reason (required to reject)" className="border rounded px-2 py-1" aria-label="Rejection reason" />
                    <button disabled={busy || (comments[item.id] || '').trim().length < 5}
                      onClick={() => run(() => rpc('review_media', { p_media_id: item.id, p_action: 'reject', p_comment: comments[item.id] }), 'Image rejected.')}
                      className="bg-red-700 text-white px-3 py-1 rounded flex items-center gap-1 disabled:opacity-50"><X size={13} /> Reject</button>
                  </>
                )}
              </div>
            )}
            <p className="text-slate-500">Approving needs a saved caption and alt text.</p>
          </div>
        );
      })}
    </div>
  );
}
