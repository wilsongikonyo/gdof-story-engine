import React, { useEffect, useState } from 'react';
import {
  BookOpen, Key, Sparkles, Webhook,
  Copy, Check, Plus, RefreshCw,
  Heart, GraduationCap, Users, Briefcase,
  Globe, ShieldCheck, PawPrint, ClipboardCheck, UserCog, LogIn, LogOut
} from 'lucide-react';
import { supabase } from './lib/supabase';
import { useSession, signOut } from './lib/auth';
import SignIn from './components/SignIn';
import ReviewQueue from './components/ReviewQueue';
import UserRoles from './components/UserRoles';

// Worker base URL. Empty means same origin (the Vite dev server proxies /api).
const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

// Only these columns are readable by the public (see the Stage 1 migration).
const PUBLIC_STORY_COLUMNS = 'id,category_slug,title,summary,full_story,media,external_reference_url,status,created_at,updated_at';

const PILLARS = [
  { id: 0, name: 'All Pillars', icon: Globe },
  { id: 1, name: 'Food Security & Family Support', icon: Heart },
  { id: 2, name: 'Education & Bursaries', icon: GraduationCap },
  { id: 3, name: 'Youth Empowerment & Entrepreneurship', icon: Users },
  { id: 4, name: 'Employment & Sustainable Livelihoods', icon: Briefcase },
  { id: 5, name: 'Community Development', icon: Globe },
  { id: 6, name: 'Humanitarian & Emergency Relief', icon: ShieldCheck },
  { id: 7, name: 'Animal Welfare & Rescue', icon: PawPrint },
];

export default function App() {
  const [stories, setStories] = useState([]);
  const [selectedPillar, setSelectedPillar] = useState(0);
  const [activeTab, setActiveTab] = useState('stories');
  const [adminSecret, setAdminSecret] = useState('');
  const [clientName, setClientName] = useState('');
  const [siteName, setSiteName] = useState('');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [integrations, setIntegrations] = useState([]);
  const [generatedKey, setGeneratedKey] = useState('');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [statusMsg, setStatusMsg] = useState('');
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);
  const [dbError, setDbError] = useState('');
  const [generationMode, setGenerationMode] = useState('ai');
  const [researchQuery, setResearchQuery] = useState('');
  const [manualBrief, setManualBrief] = useState('');
  const [sourceMaterial, setSourceMaterial] = useState('');
  const [referenceUrl, setReferenceUrl] = useState('');
  const auth = useSession();

  // Leave editor-only tabs when the user signs out or loses the role.
  useEffect(() => {
    if (activeTab === 'review' && !auth.isEditor) setActiveTab(auth.user ? 'stories' : 'signin');
    if (activeTab === 'users' && !auth.isAdmin) setActiveTab('stories');
    if (activeTab === 'signin' && auth.isEditor) setActiveTab('review');
  }, [auth.user?.id, auth.role]);

  async function fetchStories() {
    if (!supabase) {
      setDbError('Connect Supabase to display published stories.');
      return;
    }

    setLoading(true);
    setDbError('');

    try {
      let query = supabase
        .from('stories')
        .select(PUBLIC_STORY_COLUMNS)
        .eq('status', 'PUBLISHED')
        .order('created_at', { ascending: false })
        .limit(30);

      if (selectedPillar !== 0) {
        const category = [null, 'food-security-family-support', 'education-bursaries', 'youth-entrepreneurship', 'employment-livelihoods', 'community-development', 'emergency-relief', 'animal-rescue-welfare'][selectedPillar];
        query = query.eq('category_slug', category);
      }

      const { data, error } = await query;

      if (error) throw error;
      setStories(data || []);
    } catch (error) {
      setDbError(error.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    fetchStories();
  }, [selectedPillar]);

  async function handleAdminAction(action, payload = {}) {
    if (!adminSecret.trim()) {
      setStatusMsg('Enter your admin secret first.');
      return;
    }

    setLoading(true);
    setStatusMsg('');

    try {
      const response = await fetch(`${API_BASE_URL}/api/v1/manage`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-admin-secret': adminSecret,
        },
        body: JSON.stringify({ action, ...payload }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Request failed');
      }

      if (action === 'create_key') {
        setGeneratedKey(data.api_key);
        setClientName('');
        setStatusMsg('API key created successfully.');
      }

      if (action === 'create_integration') {
        setGeneratedKey(data.api_key);
        setSiteName('');
        setEndpointUrl('');
        setStatusMsg('Website integration created. Copy the API key now; it will not be shown again.');
        loadIntegrations();
      }

      if (action === 'list_integrations') {
        setIntegrations(data.integrations || []);
        setStatusMsg('Website integrations refreshed.');
      }

      if (action === 'revoke_integration') {
        setStatusMsg('Website integration revoked.');
        loadIntegrations();
      }

      if (action === 'add_webhook') {
        setWebhookUrl('');
        setStatusMsg('Webhook registered successfully.');
      }

      if (action === 'generate_now') {
        setStatusMsg('Story generated. It will require editorial approval before publication.');
        fetchStories();
      }
    } catch (error) {
      setStatusMsg(`Error: ${error.message}`);
    } finally {
      setLoading(false);
    }
  }

  async function loadIntegrations() {
    if (!adminSecret.trim()) { setStatusMsg('Enter your admin secret first.'); return; }
    try {
      const response = await fetch(`${API_BASE_URL}/api/v1/manage`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-secret': adminSecret }, body: JSON.stringify({ action: 'list_integrations' }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load integrations');
      setIntegrations(data.integrations || []);
    } catch (error) { setStatusMsg('Error: ' + error.message); }
  }

  const apiSample = `curl -H "x-api-key: YOUR_API_KEY" "${API_BASE_URL || window.location.origin}/api/v1/stories?limit=5"`;

  async function copyText(value) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setStatusMsg('Unable to copy. Please select and copy the text manually.');
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">

      <header className="bg-emerald-950 text-white shadow-lg">
        <div className="max-w-7xl mx-auto px-5 py-7 flex flex-col md:flex-row justify-between gap-5">
          <div>
            <p className="text-xs tracking-widest uppercase text-emerald-300 font-semibold">
              Global Development and Opportunity Foundation, Inc.
            </p>
            <h1 className="text-3xl font-bold mt-2">
              GDOF Impact Stories
            </h1>
            <p className="text-emerald-100 mt-1 text-sm">
              Empowering People. Transforming Communities.
            </p>
          </div>

          <nav className="flex flex-wrap gap-2 items-center">
            <button
              onClick={() => setActiveTab('stories')}
              className={`rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center ${
                activeTab === 'stories'
                  ? 'bg-white text-emerald-950'
                  : 'bg-emerald-900 text-white'
              }`}
            >
              <BookOpen size={17} /> Stories
            </button>

            <button
              onClick={() => setActiveTab('integrations')}
              className={`rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center ${
                activeTab === 'integrations'
                  ? 'bg-white text-emerald-950'
                  : 'bg-emerald-900 text-white'
              }`}
            >
              <Key size={17} /> API & Admin
            </button>

            {auth.isEditor && (
              <button
                onClick={() => setActiveTab('review')}
                className={`rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center ${
                  activeTab === 'review' ? 'bg-white text-emerald-950' : 'bg-emerald-900 text-white'
                }`}
              >
                <ClipboardCheck size={17} /> Review
              </button>
            )}

            {auth.isAdmin && (
              <button
                onClick={() => setActiveTab('users')}
                className={`rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center ${
                  activeTab === 'users' ? 'bg-white text-emerald-950' : 'bg-emerald-900 text-white'
                }`}
              >
                <UserCog size={17} /> Users
              </button>
            )}

            {supabase && (auth.user ? (
              <button
                onClick={() => signOut()}
                title={auth.user.email}
                className="rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center bg-emerald-900 text-white"
              >
                <LogOut size={17} /> Sign out
              </button>
            ) : (
              <button
                onClick={() => setActiveTab('signin')}
                className={`rounded-lg px-4 py-3 text-sm font-semibold flex gap-2 items-center ${
                  activeTab === 'signin' ? 'bg-white text-emerald-950' : 'bg-emerald-900 text-white'
                }`}
              >
                <LogIn size={17} /> Sign in
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-5 py-10">

        {activeTab === 'signin' ? (
          <SignIn onSignedIn={() => setActiveTab('stories')} />
        ) : activeTab === 'review' && auth.isEditor ? (
          <ReviewQueue />
        ) : activeTab === 'users' && auth.isAdmin ? (
          <UserRoles currentUserId={auth.user?.id} />
        ) : activeTab === 'stories' ? (
          <>
            <div className="mb-8">
              <h2 className="text-2xl font-bold">Our Impact Stories</h2>
              <p className="text-slate-500 mt-2">
                Discover the programmes and initiatives transforming communities.
              </p>
            </div>

            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-10">
              {PILLARS.slice(1).map((pillar) => {
                const Icon = pillar.icon;

                return (
                  <button
                    key={pillar.id}
                    onClick={() => setSelectedPillar(pillar.id)}
                    className={`text-left rounded-xl p-4 border transition ${
                      selectedPillar === pillar.id
                        ? 'bg-emerald-900 text-white border-emerald-900'
                        : 'bg-white border-slate-200 hover:border-emerald-600'
                    }`}
                  >
                    <Icon size={22} className="mb-3" />
                    <span className="text-sm font-semibold">
                      {pillar.id}. {pillar.name}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap gap-2 mb-7">
              {PILLARS.slice(0, 1).map((pillar) => (
                <button
                  key={pillar.id}
                  onClick={() => setSelectedPillar(0)}
                  className="bg-emerald-700 text-white px-4 py-2 rounded-full text-sm"
                >
                  All Stories
                </button>
              ))}
              <button
                onClick={fetchStories}
                className="bg-white border rounded-full px-4 py-2 text-sm flex items-center gap-2"
              >
                <RefreshCw size={14} /> Refresh
              </button>
            </div>

            {dbError && (
              <div className="bg-amber-50 border border-amber-200 text-amber-900 rounded-xl p-4 mb-6 text-sm">
                {dbError}
              </div>
            )}

            {loading ? (
              <div className="text-center py-16 text-slate-500">
                Loading stories...
              </div>
            ) : stories.length === 0 ? (
              <div className="bg-white border rounded-2xl p-12 text-center">
                <BookOpen size={42} className="mx-auto text-emerald-700 mb-4" />
                <h3 className="text-xl font-bold">Stories are coming soon</h3>
                <p className="text-slate-500 mt-2">
                  GDOF impact stories will appear here once they have been
                  reviewed and approved for publication.
                </p>
              </div>
            ) : (
              <div className="grid md:grid-cols-2 gap-6">
                {stories.map((story) => (
                  <article
                    key={story.id}
                    className="bg-white border rounded-xl p-6 shadow-sm"
                  >
                    <p className="text-xs font-semibold text-emerald-700 mb-3">
                      {story.category_slug?.replaceAll('-', ' ').toUpperCase() || 'GDOF STORY'}
                    </p>

                    <h3 className="text-xl font-bold mb-3">
                      {story.title}
                    </h3>

                    <p className="text-slate-500 italic text-sm mb-4">
                      {story.summary}
                    </p>

                    <p className="text-slate-700 text-sm leading-7 whitespace-pre-line">
                      {story.full_story}
                    </p>

                    <div className="border-t mt-5 pt-4 flex justify-between text-xs text-slate-400">
                      <span>GDOF</span>
                      <span>
                        {story.created_at ? new Date(story.created_at).toLocaleDateString() : ''}
                      </span>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="grid lg:grid-cols-2 gap-7">

            <section className="bg-white border rounded-2xl p-6">
              <h2 className="text-xl font-bold mb-2">
                External Website API
              </h2>
              <p className="text-sm text-slate-500 mb-5">
                Issue website-specific API keys and deliver stories to independent partner websites.
              </p>

              <div className="bg-slate-950 text-white p-4 rounded-xl text-xs overflow-x-auto">
                <pre className="whitespace-pre-wrap">{apiSample}</pre>
              </div>

              <button
                onClick={() => copyText(apiSample)}
                className="mt-4 bg-slate-900 text-white px-4 py-2 rounded-lg text-sm flex gap-2 items-center"
              >
                {copied ? <Check size={16} /> : <Copy size={16} />}
                {copied ? 'Copied' : 'Copy API example'}
              </button>
            </section>

            <section className="bg-white border rounded-2xl p-6 space-y-5">
              <h2 className="text-xl font-bold">Administrator Controls</h2>

              <div>
                <label className="text-sm font-semibold block mb-2">
                  Admin Secret
                </label>
                <input
                  type="password"
                  value={adminSecret}
                  onChange={(e) => setAdminSecret(e.target.value)}
                  placeholder="Enter your ADMIN_SECRET"
                  autoComplete="off"
                  className="w-full border rounded-lg px-4 py-3 text-sm"
                />
              </div>

              <div className="border-t pt-5 space-y-3">
                <h3 className="font-semibold text-sm">Story Generation Studio</h3>
                <p className="text-xs text-slate-500">Choose how to prepare a draft. Every generated story remains pending editorial approval.</p>
                <label className="text-sm font-semibold block">Generation method</label>
                <select value={generationMode} onChange={(e) => setGenerationMode(e.target.value)} className="w-full border rounded-lg px-3 py-2 text-sm">
                  <option value="ai">AI research (ReliefWeb)</option>
                  <option value="manual">Manual factual brief</option>
                </select>
                {generationMode === 'ai' ? (
                  <div>
                    <label className="text-sm font-semibold block mb-1">Research topic</label>
                    <textarea value={researchQuery} onChange={(e) => setResearchQuery(e.target.value)} placeholder="e.g. food security and drought response in Kenya" rows={3} className="w-full border rounded-lg px-3 py-2 text-sm" />
                    <p className="text-xs text-slate-500 mt-1">Leave blank to use the default humanitarian research query.</p>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="text-sm font-semibold block mb-1">Factual story brief</label>
                      <textarea value={manualBrief} onChange={(e) => setManualBrief(e.target.value)} placeholder="Describe the verified event, programme, people served (without sensitive identifying details), location, dates and outcomes." rows={5} className="w-full border rounded-lg px-3 py-2 text-sm" />
                    </div>
                    <div>
                      <label className="text-sm font-semibold block mb-1">Source material / verification evidence</label>
                      <textarea value={sourceMaterial} onChange={(e) => setSourceMaterial(e.target.value)} placeholder="Paste source notes, reports, approved programme information or evidence. Include source names and dates." rows={4} className="w-full border rounded-lg px-3 py-2 text-sm" />
                    </div>
                    <div>
                      <label className="text-sm font-semibold block mb-1">Reference URL (optional)</label>
                      <input type="url" value={referenceUrl} onChange={(e) => setReferenceUrl(e.target.value)} placeholder="https://..." className="w-full border rounded-lg px-3 py-2 text-sm" />
                    </div>
                  </>
                )}
                <button
                  disabled={loading || !adminSecret || (generationMode === 'manual' && (manualBrief.trim().length < 30 || sourceMaterial.trim().length < 20))}
                  onClick={() => handleAdminAction('generate_now', generationMode === 'manual'
                    ? { generation_mode: 'manual', brief: manualBrief, source_material: sourceMaterial, external_reference_url: referenceUrl }
                    : { generation_mode: 'ai', research_query: researchQuery })}
                  className="w-full bg-emerald-800 text-white rounded-lg p-3 font-semibold disabled:opacity-50 flex items-center justify-center gap-2"
                >
                  <Sparkles size={17} />
                  {loading ? 'Generating...' : generationMode === 'manual' ? 'Generate from Manual Brief' : 'Generate Research Story'}
                </button>
              </div>


              <div className="border-t pt-5">
                <h3 className="font-semibold text-sm mb-2">Register a Website Integration</h3>
                <p className="text-xs text-slate-500 mb-3">Each website receives its own API key. Story Engine sends new stories to its HTTPS endpoint.</p>
                <input value={siteName} onChange={(e) => setSiteName(e.target.value)} placeholder="Website name (e.g. GDOF Main Website)" className="w-full border rounded-lg px-3 py-2 text-sm mb-2" />
                <input type="url" value={endpointUrl} onChange={(e) => setEndpointUrl(e.target.value)} placeholder="https://example.org/api/story-ingest" className="w-full border rounded-lg px-3 py-2 text-sm mb-2" />
                <button disabled={loading || !adminSecret || !siteName.trim() || !endpointUrl.trim()} onClick={() => handleAdminAction('create_integration', { site_name: siteName, endpoint_url: endpointUrl })} className="bg-emerald-800 text-white px-4 py-2 rounded-lg text-sm disabled:opacity-50 flex items-center gap-2">
                  <Plus size={16} /> Create website API key
                </button>
                {generatedKey && (
                  <div className="mt-3 bg-emerald-50 border border-emerald-200 rounded-lg p-3">
                    <p className="text-xs font-semibold mb-2">New API Key — copy it now; it is shown only once.</p>
                    <p className="text-xs font-mono break-all">{generatedKey}</p>
                    <button onClick={() => copyText(generatedKey)} className="text-xs text-emerald-800 underline mt-2">Copy key</button>
                  </div>
                )}
                <div className="border-t mt-5 pt-4">
                  <div className="flex justify-between items-center mb-3">
                    <h3 className="font-semibold text-sm">Registered Websites</h3>
                    <button onClick={loadIntegrations} disabled={!adminSecret || loading} className="text-xs underline text-emerald-800">Refresh</button>
                  </div>
                  {integrations.length === 0 ? <p className="text-xs text-slate-500">No integrations loaded. Select Refresh to view registered websites.</p> : integrations.map((site) => (
                    <div key={site.id} className="border rounded-lg p-3 mb-2 text-xs">
                      <div className="flex justify-between gap-3"><strong>{site.site_name}</strong><span className={site.is_active && !site.revoked_at ? 'text-emerald-700' : 'text-red-600'}>{site.is_active && !site.revoked_at ? 'Active' : 'Revoked'}</span></div>
                      <p className="text-slate-500 break-all mt-1">{site.endpoint_url}</p>
                      <p className="text-slate-400 mt-1">Key prefix: {site.api_key_prefix}</p>
                      {site.is_active && !site.revoked_at && <button onClick={() => handleAdminAction('revoke_integration', { integration_id: site.id })} className="text-red-600 underline mt-2">Revoke key</button>}
                    </div>
                  ))}
                </div>
              </div>

              <div className="border-t pt-5">
                <h3 className="font-semibold text-sm mb-3">
                  Register Partner Webhook
                </h3>

                <div className="flex gap-2">
                  <input
                    type="url"
                    value={webhookUrl}
                    onChange={(e) => setWebhookUrl(e.target.value)}
                    placeholder="https://partner.example/webhook"
                    className="flex-1 min-w-0 border rounded-lg px-3 py-2 text-sm"
                  />
                  <button
                    disabled={loading || !adminSecret || !webhookUrl}
                    onClick={() => handleAdminAction('add_webhook', {
                      target_url: webhookUrl
                    })}
                    className="bg-slate-900 text-white px-4 rounded-lg disabled:opacity-50"
                  >
                    <Webhook size={17} />
                  </button>
                </div>
              </div>

              {statusMsg && (
                <div className="bg-slate-100 rounded-lg p-3 text-sm break-words">
                  {statusMsg}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <footer className="bg-emerald-950 text-emerald-100 py-8 text-center">
        <p className="font-semibold">Global Development and Opportunity Foundation, Inc.</p>
        <p className="text-xs mt-2 text-emerald-300">
          Empowering People. Transforming Communities.
        </p>
      </footer>
    </div>
  );
}
