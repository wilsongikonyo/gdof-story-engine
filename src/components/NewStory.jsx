import { useState } from 'react';
import { Save, Send } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { errorText } from '../lib/format';
import { navigate } from '../lib/router';
import StoryForm, { EMPTY_STORY } from './StoryForm';
import { Button, Card, Notice } from './ui';

// Editors write a story by hand. create_story_draft() checks the role and
// the text; the story is never public until it is approved and published.
export default function NewStory() {
  const [story, setStory] = useState(EMPTY_STORY);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  async function save(submit) {
    setBusy(submit ? 'submit' : 'draft');
    setError('');
    const { error: err } = await supabase.rpc('create_story_draft', {
      p_title: story.title,
      p_summary: story.summary,
      p_full_story: story.full_story,
      p_category_slug: story.category_slug,
      p_external_reference_url: story.external_reference_url || null,
      p_submit: submit,
    });
    setBusy('');
    if (err) { setError(errorText(err)); return; }
    navigate('/review?status=' + (submit ? 'PENDING_APPROVAL' : 'DRAFT'));
  }

  const ready = story.title.trim() && story.full_story.trim();

  return (
    <div className="max-w-3xl mx-auto space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Write a story</h2>
        <p className="text-slate-600 mt-1 text-sm">
          Save a draft to keep working on it, or submit it for review. Add photos, videos and chapters from the review screen after saving.
          To draft with AI, use Administration → Story Generation Studio.
        </p>
      </div>
      <Card>
        <form onSubmit={(e) => { e.preventDefault(); save(true); }} className="space-y-5">
          <StoryForm value={story} onChange={setStory} idPrefix="new" />
          {error && <Notice kind="error">{error}</Notice>}
          <div className="flex flex-wrap gap-3">
            <Button variant="outline" busy={busy === 'draft'} disabled={!ready || Boolean(busy)} onClick={() => save(false)}>
              <Save size={16} aria-hidden="true" /> Save draft
            </Button>
            <Button type="submit" busy={busy === 'submit'} disabled={!ready || Boolean(busy)}>
              <Send size={16} aria-hidden="true" /> Submit for review
            </Button>
          </div>
        </form>
      </Card>
    </div>
  );
}
