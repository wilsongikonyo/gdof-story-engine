import React, { useEffect, useState } from 'react';
import { Check, X, Send, Pencil, RefreshCw } from 'lucide-react';
import { supabase } from '../lib/supabase';
import MediaManager from './MediaManager';
import ChapterEditor from './ChapterEditor';

const STATUSES = [
  { id: 'PENDING_APPROVAL', label: 'Pending' },
  { id: 'APPROVED', label: 'Approved' },
  { id: 'REJECTED', label: 'Rejected' },
  { id: 'PUBLISHED', label: 'Published' },
];

const CATEGORIES = [
  'food-security-family-support', 'education-bursaries', 'youth-entrepreneurship',
  'employment-livelihoods', 'community-development', 'emergency-relief', 'animal-rescue-welfare',
];

// All rules (who may act, which status changes are allowed, required
// comments) are enforced by the database functions. The buttons shown here
// only mirror them for convenience.
export default function ReviewQueue() {
  const [status, setStatus] = useState('PENDING_APPROVAL');
  const [stories, setStories] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [comment, setComment] = useState('');
  const [draft, setDraft] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [mediaVersion, setMediaVersion] = useState(0);

  const selected = stories.find((story) => story.id === selectedId) || null;

  async function load() {
    setBusy(true);
    setMessage('');
    const { data, error } = await supabase.rpc('get_review_queue', { p_status: status });
    if (error) setMessage('Error: ' + error.message);
    setStories(data || []);
    setBusy(false);
  }

  useEffect(() => {
    setSelectedId(null);
    setDraft(null);
    load();
  }, [status]);

  async function act(action) {
    setBusy(true);
    setMessage('');
    const { data, error } = await supabase.rpc('review_story', { p_id: selected.id, p_action: action, p_comment: comment || null });
    setBusy(false);
    if (error) { setMessage('Error: ' + error.message); return; }
    setMessage(`Story moved to ${data}.`);
    setComment('');
    setSelectedId(null);
    load();
  }

  async function saveDraft() {
    setBusy(true);
    setMessage('');
    const { data, error } = await supabase.rpc('update_story_draft', {
      p_id: selected.id,
      p_title: draft.title,
      p_summary: draft.summary,
      p_full_story: draft.full_story,
      p_category_slug: draft.category_slug,
      p_external_reference_url: draft.external_reference_url,
    });
    setBusy(false);
    if (error) { setMessage('Error: ' + error.message); return; }
    setMessage(`Saved. Story is now ${data}.`);
    setDraft(null);
    setSelectedId(null);
    load();
  }

  const canEdit = selected && ['PENDING_APPROVAL', 'REJECTED'].includes(selected.status);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap gap-2 items-center">
        {STATUSES.map((item) => (
          <button key={item.id} onClick={() => setStatus(item.id)}
            className={`px-4 py-2 rounded-full text-sm ${status === item.id ? 'bg-emerald-800 text-white' : 'bg-white border'}`}>
            {item.label}
          </button>
        ))}
        <button onClick={load} className="bg-white border rounded-full px-4 py-2 text-sm flex items-center gap-2">
          <RefreshCw size={14} /> Refresh
        </button>
      </div>

      {message && <div className="bg-slate-100 rounded-lg p-3 text-sm break-words">{message}</div>}

      <div className="grid lg:grid-cols-3 gap-6">
        <ul className="space-y-2 lg:col-span-1">
          {stories.length === 0 && <li className="text-sm text-slate-500">{busy ? 'Loading...' : 'No stories in this status.'}</li>}
          {stories.map((story) => (
            <li key={story.id}>
              <button onClick={() => { setSelectedId(story.id); setDraft(null); setComment(''); }}
                className={`w-full text-left border rounded-lg p-3 text-sm ${selectedId === story.id ? 'border-emerald-700 bg-emerald-50' : 'bg-white'}`}>
                <strong className="block">{story.title}</strong>
                <span className="text-xs text-slate-500">{story.category_slug} · {new Date(story.created_at).toLocaleDateString()}</span>
              </button>
            </li>
          ))}
        </ul>

        {selected && (
          <section className="lg:col-span-2 bg-white border rounded-2xl p-6 space-y-4">
            {draft ? (
              <div className="space-y-3">
                <input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm font-semibold" aria-label="Title" />
                <select value={draft.category_slug} onChange={(e) => setDraft({ ...draft, category_slug: e.target.value })} className="w-full border rounded-lg px-3 py-2 text-sm" aria-label="Category">
                  {CATEGORIES.map((slug) => <option key={slug} value={slug}>{slug}</option>)}
                </select>
                <textarea value={draft.summary || ''} onChange={(e) => setDraft({ ...draft, summary: e.target.value })} rows={3} className="w-full border rounded-lg px-3 py-2 text-sm" aria-label="Summary" />
                <textarea value={draft.full_story} onChange={(e) => setDraft({ ...draft, full_story: e.target.value })} rows={10} className="w-full border rounded-lg px-3 py-2 text-sm" aria-label="Full story" />
                <input value={draft.external_reference_url || ''} onChange={(e) => setDraft({ ...draft, external_reference_url: e.target.value })} placeholder="Reference URL" className="w-full border rounded-lg px-3 py-2 text-sm" aria-label="Reference URL" />
                <div className="flex gap-2">
                  <button disabled={busy} onClick={saveDraft} className="bg-emerald-800 text-white px-4 py-2 rounded-lg text-sm disabled:opacity-50">Save changes</button>
                  <button onClick={() => setDraft(null)} className="border px-4 py-2 rounded-lg text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <>
                <p className="text-xs font-semibold text-emerald-700">{selected.category_slug} · {selected.status} · {selected.generation_mode}</p>
                <h3 className="text-xl font-bold">{selected.title}</h3>
                <p className="text-slate-500 italic text-sm">{selected.summary}</p>
                <p className="text-slate-700 text-sm leading-7 whitespace-pre-line">{selected.full_story}</p>
                {selected.external_reference_url && <p className="text-xs break-all">Reference: {selected.external_reference_url}</p>}
              </>
            )}

            <div className="border-t pt-4 grid md:grid-cols-2 gap-4 text-xs">
              <div>
                <h4 className="font-semibold mb-1">Source notes (internal)</h4>
                <p className="whitespace-pre-line text-slate-600">{selected.source_notes || '—'}</p>
              </div>
              <div>
                <h4 className="font-semibold mb-1">Verification notes (internal)</h4>
                <p className="whitespace-pre-line text-slate-600">{selected.verification_notes || '—'}</p>
              </div>
            </div>

            {!draft && (
              <div className="border-t pt-4 space-y-3">
                <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2}
                  placeholder="Review comment (required to reject)" className="w-full border rounded-lg px-3 py-2 text-sm" aria-label="Review comment" />
                <div className="flex flex-wrap gap-2">
                  {canEdit && (
                    <button disabled={busy} onClick={() => setDraft({ ...selected })} className="border px-4 py-2 rounded-lg text-sm flex items-center gap-2">
                      <Pencil size={15} /> Edit
                    </button>
                  )}
                  {selected.status === 'PENDING_APPROVAL' && (
                    <button disabled={busy} onClick={() => act('approve')} className="bg-emerald-800 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2 disabled:opacity-50">
                      <Check size={15} /> Approve
                    </button>
                  )}
                  {['PENDING_APPROVAL', 'APPROVED'].includes(selected.status) && (
                    <button disabled={busy || comment.trim().length < 5} onClick={() => act('reject')} className="bg-red-700 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2 disabled:opacity-50">
                      <X size={15} /> Reject
                    </button>
                  )}
                  {selected.status === 'APPROVED' && (
                    <button disabled={busy} onClick={() => act('publish')} className="bg-slate-900 text-white px-4 py-2 rounded-lg text-sm flex items-center gap-2 disabled:opacity-50">
                      <Send size={15} /> Publish
                    </button>
                  )}
                </div>
              </div>
            )}

            {!draft && (
              <>
                <MediaManager story={selected} onChange={() => { setMediaVersion((v) => v + 1); load(); }} />
                <ChapterEditor story={selected} refreshKey={mediaVersion} onChange={load} />
              </>
            )}

            <div className="border-t pt-4">
              <h4 className="font-semibold text-sm mb-2">Review history</h4>
              {(selected.history || []).length === 0 ? <p className="text-xs text-slate-500">No review actions yet.</p> : (
                <ol className="space-y-2 text-xs">
                  {selected.history.map((entry) => (
                    <li key={entry.id} className="border rounded-lg p-2">
                      <strong>{entry.action}</strong> · {entry.from_status} → {entry.to_status} · {entry.actor_email || 'system'} · {new Date(entry.created_at).toLocaleString()}
                      {entry.comment && <p className="text-slate-600 mt-1">{entry.comment}</p>}
                    </li>
                  ))}
                </ol>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
