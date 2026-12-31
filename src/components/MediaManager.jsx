import { useEffect, useRef, useState } from 'react';
import { Check, Eye, Film, Image as ImageIcon, RefreshCcw, Sparkles, Trash2, Upload, X } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { errorText, formatSize } from '../lib/format';
import {
  MEDIA_ACCEPT, checkMediaFile, mediaPreviewUrl, refineStoryWithMedia, removeStoryMedia, suggestImageText, uploadStoryMedia,
} from '../lib/media';
import { Button, Message, StatusBadge, inputClass } from './ui';

const EDITABLE = ['DRAFT', 'PENDING_APPROVAL', 'REJECTED'];

// Photos and videos for one story. The database enforces every rule (editor
// role, editable story, caption + description before approval, comment to
// reject); the Worker checks file types and sizes from the file contents.
export default function MediaManager({ story, onChange }) {
  const [items, setItems] = useState([]);
  const [texts, setTexts] = useState({});
  const [previews, setPreviews] = useState({});
  const [comments, setComments] = useState({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');
  const [progress, setProgress] = useState('');
  const [roughDraft, setRoughDraft] = useState('');
  const [evidence, setEvidence] = useState('');
  const [intention, setIntention] = useState('');
  const [refinementVersions, setRefinementVersions] = useState([]);
  const replaceInput = useRef(null);
  const [replacing, setReplacing] = useState(null);
  const editable = EDITABLE.includes(story.status);

  async function load() {
    const { data, error } = await supabase.rpc('get_story_media', { p_story_id: story.id });
    if (error) { setMessage('Error: ' + errorText(error)); return; }
    setItems(data || []);
    const versions = await supabase.from('story_refinement_versions').select('id, original_brief, source_material, writing_intention, ai_result, created_at').eq('story_id', story.id).order('created_at', { ascending: false }).limit(10);
    if (!versions.error) setRefinementVersions(versions.data || []);
    setTexts(Object.fromEntries((data || []).map((m) => [m.id, { caption: m.caption || '', alt_text: m.alt_text || '' }])));
  }

  useEffect(() => {
    setPreviews({});
    load();
    // load depends only on story.id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [story.id]);

  async function run(key, task, success) {
    setBusy(key);
    setMessage('');
    try {
      await task();
      setMessage(success);
      await load();
      onChange?.();
    } catch (error) {
      setMessage('Error: ' + errorText(error));
    } finally {
      setBusy('');
    }
  }

  async function uploadFiles(fileList) {
    const files = [...fileList];
    const problems = files.map(checkMediaFile).filter(Boolean);
    if (problems.length) { setMessage('Error: ' + problems.join(' ')); return; }
    setBusy('upload');
    setMessage('');
    const failed = [];
    for (const [index, file] of files.entries()) {
      setProgress(`Uploading ${index + 1} of ${files.length}: ${file.name}`);
      try { await uploadStoryMedia(story.id, file); } catch (error) { failed.push(`${file.name}: ${errorText(error)}`); }
    }
    setProgress('');
    setBusy('');
    setMessage(failed.length ? 'Error: ' + failed.join(' ') : `${files.length} file(s) uploaded. Add a caption and description, then approve each one.`);
    await load();
    onChange?.();
  }

  async function replaceWith(file) {
    const problem = checkMediaFile(file);
    if (problem) { setMessage('Error: ' + problem); return; }
    const id = replacing;
    setReplacing(null);
    await run('replace-' + id, () => uploadStoryMedia(story.id, file, id), 'Replaced. The new file keeps the old caption and needs approval again.');
  }

  async function showPreview(id) {
    try {
      const data = await mediaPreviewUrl(id);
      setPreviews((p) => ({ ...p, [id]: data }));
    } catch (error) {
      setMessage('Error: ' + errorText(error));
    }
  }

  return (
    <section className="border-t border-slate-200 pt-5 space-y-3" aria-labelledby={`media-${story.id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={`media-${story.id}`} className="font-semibold text-sm">Photos and videos</h4>
        {editable && (
          <label className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold border border-slate-300 bg-white cursor-pointer hover:border-emerald-700 focus-within:ring-2 focus-within:ring-emerald-600 ${busy ? 'opacity-50 pointer-events-none' : ''}`}>
            <Upload size={15} aria-hidden="true" /> Upload files
            <input type="file" multiple accept={MEDIA_ACCEPT} className="sr-only" disabled={Boolean(busy)}
              onChange={(e) => { const files = e.target.files; if (files?.length) uploadFiles(files); e.target.value = ''; }} />
          </label>
        )}
      </div>
      <p className="text-xs text-slate-500">
        {editable ? 'JPEG, PNG or WebP images up to 5 MB, MP4 or WebM videos up to 25 MB. Files are private until the story is published and the file is approved.'
          : 'Media can only change while the story is a draft, pending or rejected.'}
      </p>
      {progress && <p className="text-xs text-slate-600" role="status">{progress}</p>}
      <Message text={message} />

      <input ref={replaceInput} type="file" accept={MEDIA_ACCEPT} className="sr-only" tabIndex={-1} aria-hidden="true"
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) replaceWith(file); }} />

      {editable && (
        <section className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-3">
          <div><h5 className="font-semibold text-sm">AI story refinement</h5>
            <p className="text-xs text-slate-600 mt-1">Upload photos and videos above, add rough notes and verification evidence, then ask AI to develop a complete blog. Your original notes and each refinement are preserved for editorial review.</p></div>
          <label className="block text-xs font-semibold">Your rough story / a few sentences
            <textarea value={roughDraft} onChange={(e) => setRoughDraft(e.target.value)} rows={3} maxLength={20000} className={inputClass} placeholder="Write what actually happened, even if it is only a few sentences." />
          </label>
          <label className="block text-xs font-semibold">Source material / verification evidence
            <textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} rows={3} maxLength={30000} className={inputClass} placeholder="Add records, dates, programme details and who can verify them. Do not include private personal details." />
          </label>
          <label className="block text-xs font-semibold">How should AI write it?
            <textarea value={intention} onChange={(e) => setIntention(e.target.value)} rows={2} maxLength={3000} className={inputClass} placeholder="Example: Turn this into a warm, professional donor-facing blog. Keep it factual." />
          </label>
          <p className="text-xs text-slate-600">{items.length} uploaded file(s) will be considered. AI analyses up to eight attached files; photographs are analysed visually, while videos remain attached for an editor to review and describe.</p>
          <Button disabled={!roughDraft.trim() || roughDraft.trim().length < 10 || evidence.trim().length < 20 || items.length === 0}
            busy={busy === 'refine'} onClick={() => run('refine', async () => {
              const result = await refineStoryWithMedia({ story_id: story.id, brief: roughDraft, source_material: evidence, writing_intention: intention, media_ids: items.map((item) => item.id), category_slug: story.category_slug, external_reference_url: story.external_reference_url || "" });
              setMessage(result.message + ' ' + result.image_count + ' photo(s) analysed; ' + result.video_count + ' video(s) retained.');
            }, 'Refined draft saved for editorial review.')}>
            <Sparkles size={14} aria-hidden="true" /> Refine story with AI
          </Button>
        </section>
      )}
      {refinementVersions.length > 0 && (
        <section className="border border-slate-200 rounded-xl p-3 space-y-2">
          <h5 className="font-semibold text-sm">Original notes and refinement history</h5>
          <p className="text-xs text-slate-500">The last 10 AI refinements are retained for comparison. Your original notes and evidence are not overwritten.</p>
          {refinementVersions.map((version, index) => (
            <details key={version.id} className="border-t border-slate-200 pt-2 text-xs">
              <summary className="cursor-pointer font-semibold">Refinement {refinementVersions.length - index} · {new Date(version.created_at).toLocaleString()}</summary>
              <p className="font-semibold mt-2">Original notes</p><p className="whitespace-pre-wrap">{version.original_brief}</p>
              <p className="font-semibold mt-2">Verification evidence</p><p className="whitespace-pre-wrap">{version.source_material}</p>
              <p className="font-semibold mt-2">Writing intention</p><p className="whitespace-pre-wrap">{version.writing_intention || 'Default professional tone'}</p>
              <p className="font-semibold mt-2">AI-produced version at that time</p>
              <p className="font-semibold">{version.ai_result?.title}</p>
              <p className="whitespace-pre-wrap">{version.ai_result?.full_story}</p>
              <p className="font-semibold mt-2">Verification notes</p><p className="whitespace-pre-wrap">{version.ai_result?.verification_notes}</p>
            </details>
          ))}
        </section>
      )}
      {items.length === 0 && <p className="text-xs text-slate-500">No media yet.</p>}

      <div className="grid md:grid-cols-2 gap-3">
        {items.map((item) => {
          const text = texts[item.id] || { caption: '', alt_text: '' };
          const setText = (patch) => setTexts((t) => ({ ...t, [item.id]: { ...text, ...patch } }));
          const isVideo = item.mime_type.startsWith('video/');
          const preview = previews[item.id];
          return (
            <div key={item.id} className="border border-slate-200 rounded-xl p-3 space-y-2 text-xs bg-white">
              <div className="flex justify-between items-start gap-2">
                <span className="font-semibold inline-flex items-center gap-1 break-all">
                  {isVideo ? <Film size={14} aria-hidden="true" /> : <ImageIcon size={14} aria-hidden="true" />}
                  {item.original_filename || item.mime_type} · {formatSize(item.size_bytes)}
                </span>
                <StatusBadge status={item.status} />
              </div>
              {item.used_in_chapters > 0 && <p className="text-slate-500">Used in {item.used_in_chapters} chapter(s)</p>}

              {preview ? (
                isVideo
                  ? <video src={preview.url} controls preload="metadata" className="w-full max-h-56 rounded bg-black" aria-label="Preview of uploaded video" />
                  : <img src={preview.url} alt={item.alt_text || 'Preview of uploaded image'} className="max-h-56 rounded mx-auto" />
              ) : (
                <button type="button" onClick={() => showPreview(item.id)} className="text-emerald-800 hover:underline inline-flex items-center gap-1"><Eye size={13} aria-hidden="true" /> Preview</button>
              )}

              {item.ai_caption_suggestion && (
                <div className="bg-amber-50 border border-amber-200 rounded p-2 space-y-1">
                  <p className="font-semibold">AI suggestion (not used until an editor accepts it)</p>
                  <p>Caption: {item.ai_caption_suggestion}</p>
                  <p>Alt text: {item.ai_alt_text_suggestion}</p>
                  {editable && (
                    <button type="button" className="text-emerald-800 hover:underline" onClick={() => setText({ caption: item.ai_caption_suggestion, alt_text: item.ai_alt_text_suggestion })}>
                      Copy into the fields below to review
                    </button>
                  )}
                </div>
              )}

              <label className="block">
                <span className="font-semibold">Caption</span>
                <input value={text.caption} disabled={!editable} maxLength={1000} onChange={(e) => setText({ caption: e.target.value })} className={inputClass} />
              </label>
              <label className="block">
                <span className="font-semibold">{isVideo ? 'Description (for people who cannot see the video)' : 'Alt text (for screen readers)'}</span>
                <input value={text.alt_text} disabled={!editable} maxLength={1000} onChange={(e) => setText({ alt_text: e.target.value })} className={inputClass} />
              </label>

              {editable && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button variant="outline" className="!px-3 !py-1 text-xs" busy={busy === 'text-' + item.id}
                    onClick={() => run('text-' + item.id, async () => { const { error } = await supabase.rpc('update_media_text', { p_media_id: item.id, p_caption: text.caption, p_alt_text: text.alt_text }); if (error) throw error; }, 'Caption and description saved.')}>
                    Save text
                  </Button>
                  {!isVideo && (
                    <Button variant="outline" className="!px-3 !py-1 text-xs" busy={busy === 'ai-' + item.id}
                      onClick={() => run('ai-' + item.id, () => suggestImageText(item.id), 'AI suggestion ready. Review it before using it.')}>
                      <Sparkles size={13} aria-hidden="true" /> Suggest caption
                    </Button>
                  )}
                  {item.status === 'PENDING' && (
                    <Button className="!px-3 !py-1 text-xs" busy={busy === 'approve-' + item.id}
                      onClick={() => run('approve-' + item.id, async () => { const { error } = await supabase.rpc('review_media', { p_media_id: item.id, p_action: 'approve' }); if (error) throw error; }, 'Approved.')}>
                      <Check size={13} aria-hidden="true" /> Approve
                    </Button>
                  )}
                  <Button variant="outline" className="!px-3 !py-1 text-xs" busy={busy === 'replace-' + item.id}
                    onClick={() => { setReplacing(item.id); replaceInput.current?.click(); }}>
                    <RefreshCcw size={13} aria-hidden="true" /> Replace
                  </Button>
                  <Button variant="outline" className="!px-3 !py-1 text-xs text-red-700" busy={busy === 'remove-' + item.id}
                    onClick={() => { if (window.confirm('Remove this file? It will be taken out of any chapter.')) run('remove-' + item.id, () => removeStoryMedia(item.id), 'Removed.'); }}>
                    <Trash2 size={13} aria-hidden="true" /> Remove
                  </Button>
                  {['PENDING', 'APPROVED'].includes(item.status) && (
                    <span className="flex gap-1 w-full">
                      <input value={comments[item.id] || ''} onChange={(e) => setComments((c) => ({ ...c, [item.id]: e.target.value }))}
                        placeholder="Reason (required to reject)" className={`${inputClass} !py-1`} aria-label="Rejection reason" />
                      <Button variant="danger" className="!px-3 !py-1 text-xs" disabled={(comments[item.id] || '').trim().length < 5} busy={busy === 'reject-' + item.id}
                        onClick={() => run('reject-' + item.id, async () => { const { error } = await supabase.rpc('review_media', { p_media_id: item.id, p_action: 'reject', p_comment: comments[item.id] }); if (error) throw error; }, 'Rejected.')}>
                        <X size={13} aria-hidden="true" /> Reject
                      </Button>
                    </span>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}
