import { useEffect, useState } from 'react';
import {
  CalendarClock, Check, EyeOff, Pencil, RefreshCw, Search, Send, ShieldCheck, Star, Undo2, X,
} from 'lucide-react';
import { supabase } from '../lib/supabase';
import { STATUS_LABELS, categoryName, errorText, formatDateTime, toLocalInput } from '../lib/format';
import { storyHref } from '../lib/router';
import MediaManager from './MediaManager';
import ChapterEditor from './ChapterEditor';
import StoryForm from './StoryForm';
import { Button, Card, Field, Message, Notice, StatusBadge, inputClass } from './ui';

const STATUSES = ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'REJECTED', 'PUBLISHED'];
const EDITABLE = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];

// Every rule (who may act, allowed status changes, consent, required
// comments, approved media) is enforced by the database functions. The
// buttons shown here only mirror those rules.
export default function ReviewQueue({ initialStatus }) {
  const [status, setStatus] = useState(STATUSES.includes(initialStatus) ? initialStatus : 'PENDING_APPROVAL');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [stories, setStories] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [message, setMessage] = useState('');
  const [loading, setLoading] = useState(false);

  async function load(keepSelection = true) {
    setLoading(true);
    const { data, error } = await supabase.rpc('get_review_queue', { p_status: status, p_query: query || null });
    setLoading(false);
    if (error) { setMessage('Error: ' + errorText(error)); return; }
    setStories(data || []);
    if (!keepSelection) setSelectedId(null);
  }

  useEffect(() => {
    setSelectedId(null);
    setMessage('');
    load(false);
    // load reads status and query, listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, query]);

  const selected = stories.find((story) => story.id === selectedId) || null;

  async function afterChange(text, newStatus) {
    setMessage(text);
    if (newStatus && newStatus !== status) {
      setSelectedId(null);
      await load();
    } else {
      await load();
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h2 className="text-2xl font-bold">Editorial review</h2>
          <p className="text-sm text-slate-600">Stories are only public after approval and publication.</p>
        </div>
        <div className="flex gap-2">
          <a href="#/new" className="inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold bg-emerald-800 text-white hover:bg-emerald-900"><Pencil size={15} aria-hidden="true" /> Write a story</a>
          <Button variant="outline" onClick={() => load()} busy={loading}><RefreshCw size={15} aria-hidden="true" /> Refresh</Button>
        </div>
      </div>

      <div className="flex flex-col md:flex-row md:items-center gap-3 justify-between">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="Story status">
          {STATUSES.map((item) => (
            <button key={item} role="tab" aria-selected={status === item} onClick={() => setStatus(item)}
              className={`px-4 py-2 rounded-full text-sm font-medium border ${status === item ? 'bg-emerald-800 text-white border-emerald-800' : 'bg-white border-slate-300 hover:border-emerald-700'}`}>
              {STATUS_LABELS[item]}
            </button>
          ))}
        </div>
        <form role="search" onSubmit={(e) => { e.preventDefault(); setQuery(queryInput.trim()); }} className="flex gap-2 md:w-80">
          <label htmlFor="review-search" className="sr-only">Search this list</label>
          <input id="review-search" type="search" value={queryInput} onChange={(e) => setQueryInput(e.target.value)} placeholder="Search titles and text" className={inputClass} />
          <Button type="submit" variant="outline" aria-label="Search"><Search size={15} aria-hidden="true" /></Button>
        </form>
      </div>

      <Message text={message} />

      <div className="grid lg:grid-cols-3 gap-6 items-start">
        <ul className="space-y-2 lg:col-span-1" aria-label="Stories">
          {stories.length === 0 && <li className="text-sm text-slate-500 p-3">{loading ? 'Loading…' : 'No stories here.'}</li>}
          {stories.map((story) => (
            <li key={story.id}>
              <button onClick={() => setSelectedId(story.id)} aria-current={selectedId === story.id}
                className={`w-full text-left border rounded-xl p-3 text-sm transition ${selectedId === story.id ? 'border-emerald-700 bg-emerald-50' : 'bg-white border-slate-200 hover:border-emerald-600'}`}>
                <strong className="block leading-snug">{story.title}</strong>
                <span className="text-xs text-slate-500 block mt-1">{categoryName(story.category_slug)} · updated {formatDateTime(story.updated_at)}</span>
                <span className="flex flex-wrap gap-1 mt-2">
                  {story.is_featured && <span className="text-xs text-amber-700 inline-flex items-center gap-1"><Star size={12} aria-hidden="true" /> Featured</span>}
                  {story.publish_at && <span className="text-xs text-sky-800 inline-flex items-center gap-1"><CalendarClock size={12} aria-hidden="true" /> {formatDateTime(story.publish_at)}</span>}
                  {!story.consent_confirmed && story.status !== 'PUBLISHED' && <span className="text-xs text-red-700">Consent not recorded</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>

        {selected ? (
          <StoryPanel key={selected.id} story={selected} onChanged={afterChange} />
        ) : (
          <Card className="lg:col-span-2 text-sm text-slate-500">Select a story to review it.</Card>
        )}
      </div>
    </div>
  );
}

function StoryPanel({ story, onChanged }) {
  const [draft, setDraft] = useState(null);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [mediaVersion, setMediaVersion] = useState(0);
  const editable = EDITABLE.includes(story.status);

  async function rpc(name, fn, args, success) {
    setBusy(name);
    setError('');
    const { data, error: err } = await supabase.rpc(fn, args);
    setBusy('');
    if (err) { setError(errorText(err)); return false; }
    await onChanged(typeof success === 'function' ? success(data) : success, typeof data === 'string' ? data : null);
    return true;
  }

  const act = (action) => rpc(action, 'review_story', { p_id: story.id, p_action: action, p_comment: comment || null },
    (s) => `Story moved to ${STATUS_LABELS[s] || s}.`);

  async function saveDraft() {
    const ok = await rpc('save', 'update_story_draft', {
      p_id: story.id, p_title: draft.title, p_summary: draft.summary, p_full_story: draft.full_story,
      p_category_slug: draft.category_slug, p_external_reference_url: draft.external_reference_url || null,
    }, (s) => `Saved. The story is ${STATUS_LABELS[s] || s}.`);
    if (ok) setDraft(null);
  }

  return (
    <Card className="lg:col-span-2 space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <StatusBadge status={story.status} />
        <span className="text-slate-500">{categoryName(story.category_slug)} · {story.generation_mode === 'editor' ? 'written by an editor' : `AI draft (${story.generation_mode})`}</span>
        {story.status === 'PUBLISHED' && <a href={storyHref(story.id)} className="text-emerald-800 hover:underline ml-auto">View public page</a>}
      </div>

      {draft ? (
        <form onSubmit={(e) => { e.preventDefault(); saveDraft(); }} className="space-y-4">
          <StoryForm value={draft} onChange={setDraft} idPrefix={'edit-' + story.id} />
          <div className="flex gap-2">
            <Button type="submit" busy={busy === 'save'}>Save changes</Button>
            <Button variant="outline" onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      ) : (
        <div>
          <h3 className="text-2xl font-bold leading-snug">{story.title}</h3>
          {story.summary && <p className="text-slate-600 italic mt-2">{story.summary}</p>}
          <div className="text-slate-700 text-sm leading-7 whitespace-pre-line mt-4 max-h-[32rem] overflow-y-auto">{story.full_story}</div>
          {story.external_reference_url && <p className="text-xs break-all mt-3 text-slate-500">Reference: {story.external_reference_url}</p>}
          {Array.isArray(story.media) && story.media.some((item) => item.type === 'source_image') && (
            <section className="mt-6 border-t border-slate-200 pt-4 space-y-3" aria-label="Research source images">
              <h4 className="font-semibold text-sm">Images from research sources</h4>
              <p className="text-xs text-slate-500">These images are supplied by the original publishers. Review copyright and usage permissions before publication; images are not copied into GDOF ownership.</p>
              <div className="grid sm:grid-cols-2 gap-3">
                {story.media.filter((item) => item.type === 'source_image').map((item, index) => (
                  <figure key={item.url + index} className="border border-slate-200 rounded-lg p-2 space-y-2">
                    <a href={item.url} target="_blank" rel="noopener noreferrer nofollow">
                      <img src={item.url} alt={item.caption || 'Image supplied by research publisher'} loading="lazy" className="w-full max-h-64 object-contain rounded bg-slate-50" />
                    </a>
                    {item.caption && <figcaption className="text-xs text-slate-700">{item.caption}</figcaption>}
                    <p className="text-xs text-slate-500">Copyright: {item.copyright || 'Not specified by source'}</p>
                    <a href={item.source_url} target="_blank" rel="noopener noreferrer nofollow" className="text-xs text-emerald-800 hover:underline">Original report: {item.source_title}</a>
                  </figure>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {error && <Notice kind="error">{error}</Notice>}

      {!draft && (
        <section aria-labelledby={`actions-${story.id}`} className="border-t border-slate-200 pt-5 space-y-3">
          <h4 id={`actions-${story.id}`} className="font-semibold text-sm">Decision</h4>
          <textarea value={comment} onChange={(e) => setComment(e.target.value)} rows={2} className={inputClass}
            placeholder="Comment (required to reject or unpublish)" aria-label="Review comment" />
          <div className="flex flex-wrap gap-2">
            {editable && <Button variant="outline" onClick={() => setDraft({ ...story })}><Pencil size={15} aria-hidden="true" /> Edit text</Button>}
            {story.status === 'DRAFT' && (
              <Button busy={busy === 'submit'} onClick={() => rpc('submit', 'submit_story', { p_id: story.id }, 'Submitted for review.')}>
                <Send size={15} aria-hidden="true" /> Submit for review
              </Button>
            )}
            {story.status === 'PENDING_APPROVAL' && (
              <Button busy={busy === 'approve'} disabled={!story.consent_confirmed} onClick={() => act('approve')}
                title={story.consent_confirmed ? undefined : 'Record consent first'}>
                <Check size={15} aria-hidden="true" /> Approve
              </Button>
            )}
            {['PENDING_APPROVAL', 'APPROVED'].includes(story.status) && (
              <Button variant="danger" busy={busy === 'reject'} disabled={comment.trim().length < 5} onClick={() => act('reject')}>
                <X size={15} aria-hidden="true" /> Reject
              </Button>
            )}
            {story.status === 'APPROVED' && (
              <Button variant="dark" busy={busy === 'publish'} disabled={!story.consent_confirmed} onClick={() => act('publish')}>
                <Send size={15} aria-hidden="true" /> Publish now
              </Button>
            )}
            {story.status === 'PUBLISHED' && (
              <>
                <Button variant="outline" busy={busy === 'feature'}
                  onClick={() => rpc('feature', 'set_story_featured', { p_id: story.id, p_featured: !story.is_featured }, story.is_featured ? 'Removed from featured stories.' : 'Story featured on the public page.')}>
                  <Star size={15} aria-hidden="true" /> {story.is_featured ? 'Unfeature' : 'Feature'}
                </Button>
                <Button variant="danger" busy={busy === 'unpublish'} disabled={comment.trim().length < 5} onClick={() => act('unpublish')}>
                  <EyeOff size={15} aria-hidden="true" /> Unpublish
                </Button>
              </>
            )}
          </div>
          {story.status === 'APPROVED' && <ScheduleControl story={story} busy={busy} rpc={rpc} />}
        </section>
      )}

      {!draft && <ConsentPanel story={story} busy={busy} rpc={rpc} />}

      {!draft && (
        <>
          <MediaManager story={story} onChange={() => { setMediaVersion((v) => v + 1); onChanged(''); }} />
          <ChapterEditor story={story} refreshKey={mediaVersion} onChange={() => onChanged('')} />
        </>
      )}

      <section className="border-t border-slate-200 pt-5 grid md:grid-cols-2 gap-4 text-xs">
        <div>
          <h4 className="font-semibold mb-1">Source notes (internal)</h4>
          <p className="whitespace-pre-line text-slate-600">{story.source_notes || '—'}</p>
        </div>
        <div>
          <h4 className="font-semibold mb-1">Verification notes (internal)</h4>
          <p className="whitespace-pre-line text-slate-600">{story.verification_notes || '—'}</p>
        </div>
      </section>

      <section className="border-t border-slate-200 pt-5">
        <h4 className="font-semibold text-sm mb-2">History</h4>
        {(story.history || []).length === 0 ? <p className="text-xs text-slate-500">No actions yet.</p> : (
          <ol className="space-y-2 text-xs">
            {story.history.slice().reverse().map((entry) => (
              <li key={entry.id} className="border border-slate-200 rounded-lg p-2">
                <strong>{entry.action.replace('_', ' ')}</strong> · {STATUS_LABELS[entry.from_status] || entry.from_status} → {STATUS_LABELS[entry.to_status] || entry.to_status}
                {' · '}{entry.actor_email || 'system'} · {formatDateTime(entry.created_at)}
                {entry.comment && <p className="text-slate-600 mt-1 whitespace-pre-line">{entry.comment}</p>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </Card>
  );
}

function ScheduleControl({ story, busy, rpc }) {
  const [when, setWhen] = useState(() => toLocalInput(story.publish_at || Date.now() + 24 * 3600 * 1000));
  return (
    <div className="flex flex-wrap items-end gap-2 bg-sky-50 border border-sky-200 rounded-lg p-3">
      <Field label={story.publish_at ? `Scheduled for ${formatDateTime(story.publish_at)}` : 'Schedule publication'} htmlFor={`when-${story.id}`}>
        <input id={`when-${story.id}`} type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} className={inputClass} />
      </Field>
      <Button variant="outline" busy={busy === 'schedule'} disabled={!when || !story.consent_confirmed}
        onClick={() => rpc('schedule', 'schedule_story', { p_id: story.id, p_publish_at: new Date(when).toISOString() }, 'Publication scheduled.')}>
        <CalendarClock size={15} aria-hidden="true" /> {story.publish_at ? 'Reschedule' : 'Schedule'}
      </Button>
      {story.publish_at && (
        <Button variant="ghost" busy={busy === 'unschedule'} onClick={() => rpc('unschedule', 'schedule_story', { p_id: story.id, p_publish_at: null }, 'Schedule cancelled.')}>
          <Undo2 size={15} aria-hidden="true" /> Cancel schedule
        </Button>
      )}
      <p className="text-xs text-slate-600 w-full">Scheduled stories are published by the Worker within five minutes of the chosen time.</p>
    </div>
  );
}

function ConsentPanel({ story, busy, rpc }) {
  const [notes, setNotes] = useState('');
  const confirmed = story.consent_confirmed;
  return (
    <section className={`border rounded-xl p-4 space-y-3 ${confirmed ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'}`} aria-labelledby={`consent-${story.id}`}>
      <h4 id={`consent-${story.id}`} className="font-semibold text-sm flex items-center gap-2"><ShieldCheck size={16} aria-hidden="true" /> Consent and privacy</h4>
      {confirmed ? (
        <p className="text-sm">Recorded {formatDateTime(story.consent_confirmed_at)}: <span className="whitespace-pre-line">{story.consent_notes}</span></p>
      ) : (
        <p className="text-sm">
          Before approval, confirm that everyone identifiable in the text, photos and videos (or their guardian) agreed to publication,
          that quotes are verbatim, and that no sensitive personal details are shown.
          {story.consent_notes ? ` Last note: ${story.consent_notes}` : ''}
        </p>
      )}
      <textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} className={inputClass}
        aria-label={confirmed ? 'Reason for withdrawing consent' : 'How consent was obtained'}
        placeholder={confirmed ? 'Reason for withdrawing consent (takes a published story offline)' : 'How was consent obtained? (e.g. signed forms dated …, kept by …)'} />
      {confirmed ? (
        <Button variant="danger" busy={busy === 'consent'} disabled={notes.trim().length < 5}
          onClick={() => rpc('consent', 'set_story_consent', { p_id: story.id, p_confirmed: false, p_notes: notes }, 'Consent withdrawn.')}>
          Withdraw consent
        </Button>
      ) : story.status !== 'PUBLISHED' && (
        <Button busy={busy === 'consent'} disabled={notes.trim().length < 10}
          onClick={() => rpc('consent', 'set_story_consent', { p_id: story.id, p_confirmed: true, p_notes: notes }, 'Consent recorded.')}>
          <ShieldCheck size={15} aria-hidden="true" /> Record consent
        </Button>
      )}
    </section>
  );
}
