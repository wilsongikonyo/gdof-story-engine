import { useEffect, useState } from 'react';
import { Film, Image as ImageIcon, Search } from 'lucide-react';
import { supabase } from '../lib/supabase';
import { STATUS_LABELS, errorText, formatDateTime, formatSize } from '../lib/format';
import { Button, Card, Notice, Spinner, StatusBadge, inputClass } from './ui';

const PAGE = 48;

// Every photo and video across stories (editors only; list_media_library()
// checks the role). Files are managed from each story's review screen.
export default function MediaLibrary() {
  const [status, setStatus] = useState('');
  const [kind, setKind] = useState('');
  const [queryInput, setQueryInput] = useState('');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function fetchPage(offset) {
    const { data, error: err } = await supabase.rpc('list_media_library', {
      p_status: status || null, p_kind: kind || null, p_query: query || null, p_limit: PAGE, p_offset: offset,
    });
    if (err) throw err;
    return data || [];
  }

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    fetchPage(0)
      .then((rows) => { if (active) { setItems(rows); setTotal(rows[0]?.total_count || 0); } })
      .catch((err) => { if (active) setError(errorText(err)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
    // fetchPage reads only the filters listed here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, kind, query]);

  async function more() {
    try {
      const rows = await fetchPage(items.length);
      setItems((list) => [...list, ...rows]);
    } catch (err) { setError(errorText(err)); }
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-bold">Media library</h2>
        <p className="text-sm text-slate-600">All photos and videos across stories. Open a story to caption, approve, replace, remove or place its media.</p>
      </div>
      <Card className="flex flex-col md:flex-row gap-3 md:items-end">
        <form role="search" className="flex gap-2 flex-1" onSubmit={(e) => { e.preventDefault(); setQuery(queryInput.trim()); }}>
          <label htmlFor="media-search" className="sr-only">Search media</label>
          <input id="media-search" type="search" value={queryInput} onChange={(e) => setQueryInput(e.target.value)} placeholder="Search by story, caption or file name" className={inputClass} />
          <Button type="submit" variant="outline" aria-label="Search"><Search size={15} aria-hidden="true" /></Button>
        </form>
        <label className="text-sm">
          <span className="sr-only">Status</span>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={inputClass}>
            <option value="">All statuses</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option><option value="REJECTED">Rejected</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="sr-only">Type</span>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={inputClass}>
            <option value="">Photos and videos</option><option value="image">Photos</option><option value="video">Videos</option>
          </select>
        </label>
      </Card>

      {error && <Notice kind="error">{error}</Notice>}
      {loading ? <Spinner /> : items.length === 0 ? <p className="text-sm text-slate-500">No media found.</p> : (
        <>
          <p className="text-sm text-slate-600" role="status">{total} file(s)</p>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {items.map((item) => (
              <Card key={item.id} as="article" className="!p-4 text-sm space-y-2">
                <div className="flex justify-between gap-2">
                  <span className="font-semibold inline-flex items-center gap-1 break-all">
                    {item.mime_type.startsWith('video/') ? <Film size={14} aria-hidden="true" /> : <ImageIcon size={14} aria-hidden="true" />}
                    {item.original_filename || item.mime_type}
                  </span>
                  <StatusBadge status={item.status} />
                </div>
                <p className="text-slate-700">{item.caption || <span className="text-slate-400">No caption yet</span>}</p>
                <p className="text-xs text-slate-500">{formatSize(item.size_bytes)} · {formatDateTime(item.created_at)}</p>
                <a href={`#/review?status=${item.story_status}`} className="text-xs text-emerald-800 hover:underline block">
                  Story: {item.story_title} ({STATUS_LABELS[item.story_status] || item.story_status})
                </a>
              </Card>
            ))}
          </div>
          {items.length < total && <div className="text-center"><Button variant="outline" onClick={more}>Load more</Button></div>}
        </>
      )}
    </div>
  );
}
