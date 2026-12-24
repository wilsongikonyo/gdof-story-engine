import { CATEGORIES } from '../../shared/categories.js';
import { Field, inputClass } from './ui';

export const EMPTY_STORY = { title: '', summary: '', full_story: '', category_slug: CATEGORIES[0].slug, external_reference_url: '' };

// Title, category, summary, body and reference URL. Limits mirror the
// database checks (check_story_text), which remain the authority.
export default function StoryForm({ value, onChange, idPrefix = 'story', disabled = false }) {
  const set = (patch) => onChange({ ...value, ...patch });
  return (
    <div className="space-y-4">
      <Field label="Headline" htmlFor={`${idPrefix}-title`} hint={`${value.title.length}/300 characters`}>
        <input id={`${idPrefix}-title`} value={value.title} maxLength={300} required disabled={disabled}
          onChange={(e) => set({ title: e.target.value })} className={`${inputClass} font-semibold`} />
      </Field>
      <Field label="Programme" htmlFor={`${idPrefix}-category`}>
        <select id={`${idPrefix}-category`} value={value.category_slug} disabled={disabled}
          onChange={(e) => set({ category_slug: e.target.value })} className={inputClass}>
          {CATEGORIES.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}
        </select>
      </Field>
      <Field label="Summary" htmlFor={`${idPrefix}-summary`} hint="Two or three sentences shown on story cards.">
        <textarea id={`${idPrefix}-summary`} value={value.summary || ''} maxLength={2000} rows={3} disabled={disabled}
          onChange={(e) => set({ summary: e.target.value })} className={inputClass} />
      </Field>
      <Field label="Full story" htmlFor={`${idPrefix}-body`} hint="Separate paragraphs with a blank line. Do not include personal details without recorded consent.">
        <textarea id={`${idPrefix}-body`} value={value.full_story} maxLength={100000} rows={12} required disabled={disabled}
          onChange={(e) => set({ full_story: e.target.value })} className={`${inputClass} leading-6`} />
      </Field>
      <Field label="Reference URL (optional)" htmlFor={`${idPrefix}-url`}>
        <input id={`${idPrefix}-url`} type="url" value={value.external_reference_url || ''} maxLength={2000} disabled={disabled}
          placeholder="https://" onChange={(e) => set({ external_reference_url: e.target.value })} className={inputClass} />
      </Field>
    </div>
  );
}
