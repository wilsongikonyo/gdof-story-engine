import { Fragment, useEffect, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Send, Sparkles } from 'lucide-react';
import { adminRequest } from '../lib/admin';
import { API_BASE_URL } from '../lib/media';
import { navigate } from '../lib/router';
import PartnerKeys from './PartnerKeys';
import { Button, Card, Field, Message, Notice, inputClass } from './ui';

// Administrators: AI story generation, partner websites, partner API keys.
// Every request goes to /api/v1/manage with the admin's own session; the
// Worker asks PostgreSQL whether the caller is an admin and audits changes.
export default function AdminPanel({ user }) {
  const [copied, setCopied] = useState(false);
  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* the value stays visible for manual copying */ }
  }
  const apiSample = `curl -H "x-api-key: YOUR_API_KEY" "${API_BASE_URL || window.location.origin}/api/v1/stories?limit=5&include=chapters"`;

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Administration</h2>
        <p className="text-sm text-slate-600">Signed in as {user?.email}. Key, integration, role and generation actions are recorded in the admin audit log.</p>
      </div>
      <div className="grid lg:grid-cols-2 gap-6 items-start">
        <GenerationStudio />
        <div className="space-y-6">
          <Websites onCopy={copyText} />
          <Card>
            <h3 className="font-bold">Partner API</h3>
            <p className="text-xs text-slate-500 mt-1 mb-3">Read-only access to published stories. Options: limit, offset, category, featured=true, q (search), include=chapters.</p>
            <pre className="bg-slate-950 text-slate-100 p-3 rounded-lg text-xs whitespace-pre-wrap break-all">{apiSample}</pre>
            <Button variant="dark" className="mt-3" onClick={() => copyText(apiSample)}>
              {copied ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />} {copied ? 'Copied' : 'Copy example'}
            </Button>
            <PartnerKeys onCopy={copyText} />
          </Card>
        </div>
      </div>
    </div>
  );
}

function GenerationStudio() {
  const [mode, setMode] = useState('manual');
  const [researchQuery, setResearchQuery] = useState('');
  const [brief, setBrief] = useState('');
  const [writingIntention, setWritingIntention] = useState('');
  const [sources, setSources] = useState('');
  const [testimonies, setTestimonies] = useState('');
  const [testimonyConsent, setTestimonyConsent] = useState(false);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [result, setResult] = useState(null);

  const manualReady = brief.trim().length >= 30 && sources.trim().length >= 20;

  async function generate() {
    setBusy(true);
    setMessage('');
    setResult(null);
    try {
      const payload = mode === 'manual'
        ? { generation_mode: 'manual', brief, writing_intention: writingIntention, source_material: sources, testimonies, testimony_consent: testimonyConsent, external_reference_url: referenceUrl }
        : { generation_mode: 'ai', research_query: researchQuery };
      const data = await adminRequest('generate_now', payload);
      setResult(data.story);
      setMessage('Draft created and waiting for editorial review. Nothing is public until an editor approves and publishes it.');
    } catch (error) {
      setMessage('Error: ' + error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4">
      <div>
        <h3 className="font-bold flex items-center gap-2"><Sparkles size={18} aria-hidden="true" /> Story Generation Studio</h3>
        <p className="text-xs text-slate-500 mt-1">
          The AI writes only from what you supply. It is told never to invent people, quotes, figures or outcomes. Every draft goes to editorial review. You can start with a few words or rough sentences and tell the AI how you want the full story written.
        </p>
      </div>
      <ServiceCheck />
      <Field label="Method" htmlFor="gen-mode">
        <select id="gen-mode" value={mode} onChange={(e) => setMode(e.target.value)} className={inputClass}>
          <option value="manual">From my information and testimonies</option>
          <option value="ai">From ReliefWeb research (context brief)</option>
        </select>
      </Field>
      {mode === 'ai' ? (
        <Field label="Research topic" htmlFor="gen-research" hint="Leave blank for the default humanitarian query.">
          <textarea id="gen-research" value={researchQuery} onChange={(e) => setResearchQuery(e.target.value)} rows={3} maxLength={300}
            placeholder="e.g. food security and drought response in Kenya" className={inputClass} />
        </Field>
      ) : (
        <>
          <Field label="Factual brief" htmlFor="gen-brief" hint="A few words or rough sentences are enough. Describe the real GDOF activity; no private details.">
            <textarea id="gen-brief" value={brief} onChange={(e) => setBrief(e.target.value)} rows={5} className={inputClass} />
          </Field>
          <Field label="How should the AI write this story?" htmlFor="gen-intention" hint="Tell it your intention: turn notes into a full blog, make it inspiring but factual, focus on a programme, write for donors, keep it concise, etc.">
            <textarea id="gen-intention" value={writingIntention} onChange={(e) => setWritingIntention(e.target.value)} rows={3} maxLength={3000}
              placeholder="Example: Turn my few sentences into a complete, engaging GDOF blog. Keep a warm, professional tone and focus on the community impact. Do not invent details." className={inputClass} />
          </Field>
          <Field label="Source material / verification evidence" htmlFor="gen-sources" hint="At least 20 characters: reports, records, dates and who holds them.">
            <textarea id="gen-sources" value={sources} onChange={(e) => setSources(e.target.value)} rows={4} className={inputClass} />
          </Field>
          <Field label="Testimonies (optional)" htmlFor="gen-testimonies" hint="Paste exact words from interviews. Without consent, the AI only summarises them anonymously.">
            <textarea id="gen-testimonies" value={testimonies} onChange={(e) => setTestimonies(e.target.value)} rows={4} className={inputClass} />
          </Field>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" checked={testimonyConsent} onChange={(e) => setTestimonyConsent(e.target.checked)} className="mt-1" />
            <span>The people quoted gave recorded consent to be quoted publicly.</span>
          </label>
          <Field label="Reference URL (optional)" htmlFor="gen-url">
            <input id="gen-url" type="url" value={referenceUrl} onChange={(e) => setReferenceUrl(e.target.value)} placeholder="https://" className={inputClass} />
          </Field>
        </>
      )}
      <Button className="w-full" busy={busy} disabled={mode === 'manual' && !manualReady} onClick={generate}>
        <Sparkles size={16} aria-hidden="true" /> {busy ? 'Generating… (up to a minute)' : 'Generate draft'}
      </Button>
      <Message text={message} />
      {result && (
        <Notice kind="info">
          <strong className="block">{result.title}</strong>
          <span className="block text-xs mt-1">{result.summary}</span>
          <button type="button" className="text-emerald-800 hover:underline text-xs mt-2" onClick={() => navigate('/review?status=PENDING_APPROVAL')}>Open the review queue to edit it</button>
        </Notice>
      )}
    </Card>
  );
}

function ServiceCheck() {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  async function check() {
    setBusy(true); setError(''); setResult(null);
    try { setResult(await adminRequest('check_ai_services')); } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const line = (label, item) => (
    <li className={item.ok ? 'text-emerald-800' : 'text-red-700'}>{item.ok ? '✓' : '✗'} {label}: {item.message}</li>
  );
  return (
    <div className="text-xs space-y-2">
      <Button variant="outline" className="text-xs" busy={busy} onClick={check}>Check AI services</Button>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {result && <ul role="status" className="space-y-1">{line('OpenAI', result.openai)}{line('ReliefWeb research', result.reliefweb)}</ul>}
      {result?.providers && (
        <ul className="space-y-1" aria-label="AI providers by task">
          {Object.entries(result.providers).filter(([, p]) => p.configured || Object.keys(p.tasks).length).map(([id, p]) => (
            <li key={id}>
              <span className="font-medium">{p.label}</span>
              {' · '}{p.configured ? 'configured' : 'not configured'}
              {' · approved for: '}{Object.keys(p.tasks).join(', ') || 'no task'}
              <ul className="ml-4">
                {p.models.map((m) => <Fragment key={m.model}>{line(m.model, m)}</Fragment>)}
              </ul>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Websites({ onCopy }) {
  const [sites, setSites] = useState([]);
  const [checks, setChecks] = useState({});
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [newKey, setNewKey] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState('');

  async function run(key, task, success) {
    setBusy(key);
    setMessage('');
    try {
      const data = await task();
      if (success) setMessage(typeof success === 'function' ? success(data) : success);
      return data;
    } catch (error) {
      setMessage('Error: ' + error.message);
      return null;
    } finally {
      setBusy('');
    }
  }

  const load = () => run('load', async () => setSites((await adminRequest('list_integrations')).integrations || []));
  // Load once on open; load() only uses state setters.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, []);

  async function create() {
    const data = await run('create', () => adminRequest('create_integration', { site_name: name, endpoint_url: url }),
      'Website registered. Copy its API key now; it is shown only once.');
    if (data) { setNewKey(data.api_key); setName(''); setUrl(''); load(); }
  }

  async function check() {
    const data = await run('check', () => adminRequest('check_integrations'), (d) => {
      const problems = (d.integrations || []).filter((row) => !row.url_ok || row.failed || row.dead).length;
      return problems ? `${problems} website(s) need attention.` : 'All active websites passed the URL check.';
    });
    if (data) setChecks(Object.fromEntries((data.integrations || []).map((row) => [row.id, row])));
  }

  return (
    <Card className="space-y-4">
      <div className="flex justify-between items-center gap-2">
        <h3 className="font-bold">Partner websites</h3>
        <div className="flex gap-3">
          <Button variant="ghost" className="!px-0 text-xs" busy={busy === 'check'} onClick={check}>Check URLs</Button>
          <Button variant="ghost" className="!px-0 text-xs" busy={busy === 'load'} onClick={load}><RefreshCw size={12} aria-hidden="true" /> Refresh</Button>
        </div>
      </div>
      <p className="text-xs text-slate-500">
        Each website gets its own key. Stories are sent when they are published (story.published) and when they are unpublished (story.unpublished), with retries for up to about a day.
      </p>
      <div className="space-y-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Website name" aria-label="Website name" className={inputClass} />
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.org/api/story-ingest" aria-label="Endpoint URL" className={inputClass} />
        <Button busy={busy === 'create'} disabled={!name.trim() || !url.trim()} onClick={create}><Plus size={15} aria-hidden="true" /> Register website</Button>
      </div>
      {newKey && (
        <Notice kind="success">
          <p className="font-semibold text-xs">New website key. Copy it now; it is shown only once.</p>
          <p className="font-mono text-xs break-all mt-1">{newKey}</p>
          <button type="button" onClick={() => onCopy(newKey)} className="text-xs underline mt-1">Copy key</button>
        </Notice>
      )}
      <Message text={message} />
      {sites.length === 0 ? <p className="text-xs text-slate-500">No websites registered.</p> : sites.map((site) => {
        const active = site.is_active && !site.revoked_at;
        const status = checks[site.id];
        return (
          <div key={site.id} className="border border-slate-200 rounded-lg p-3 text-xs space-y-1">
            <div className="flex justify-between gap-2"><strong>{site.site_name}</strong><span className={active ? 'text-emerald-700' : 'text-red-600'}>{active ? 'Active' : 'Revoked'}</span></div>
            <p className="text-slate-500 break-all">{site.endpoint_url}</p>
            <p className="text-slate-400">Key prefix: {site.api_key_prefix}</p>
            <p className="text-slate-600">
              Event format: {site.event_format === 'legacy'
                ? <><strong>legacy</strong> (published stories arrive as story.created; unpublish notices are not sent)</>
                : <><strong>v2</strong> (story.published and story.unpublished)</>}
            </p>
            {status && (
              <p className={status.url_ok && !status.failed && !status.dead ? 'text-emerald-800' : 'text-red-700'}>
                {status.url_ok ? 'URL check passed.' : `URL refused: ${status.problem}`} {status.pending} waiting, {status.failed} retrying, {status.dead} stopped.
                {status.last_error ? ` Last error: ${status.last_error}` : ''}
              </p>
            )}
            {active && (
              <div className="flex flex-wrap gap-3 pt-1">
                <Button variant="ghost" className="!px-0 text-xs" busy={busy === 'queue-' + site.id}
                  onClick={() => run('queue-' + site.id, () => adminRequest('queue_published', { integration_id: site.id }), (d) => d.message)}>
                  <Send size={12} aria-hidden="true" /> Send all published stories
                </Button>
                <Button variant="ghost" className="!px-0 text-xs" busy={busy === 'format-' + site.id}
                  onClick={() => {
                    const next = site.event_format === 'legacy' ? 'v2' : 'legacy';
                    const prompt = next === 'v2'
                      ? `Switch ${site.site_name} to v2 events? Only do this once the website handles story.published and story.unpublished.`
                      : `Switch ${site.site_name} back to the legacy story.created event?`;
                    if (window.confirm(prompt)) run('format-' + site.id, () => adminRequest('set_integration_format', { integration_id: site.id, event_format: next }), `Switched to ${next}.`).then(load);
                  }}>
                  {site.event_format === 'legacy' ? 'Switch to v2 events' : 'Switch to legacy events'}
                </Button>
                <Button variant="ghost" className="!px-0 text-xs text-red-700" busy={busy === 'revoke-' + site.id}
                  onClick={() => { if (window.confirm(`Revoke ${site.site_name}? Deliveries stop immediately.`)) run('revoke-' + site.id, () => adminRequest('revoke_integration', { integration_id: site.id }), 'Website revoked.').then(load); }}>
                  Revoke
                </Button>
              </div>
            )}
          </div>
        );
      })}
    </Card>
  );
}
