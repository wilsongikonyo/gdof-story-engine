import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw } from 'lucide-react';
import { adminRequest } from '../lib/admin';

// Read-only partner API keys (GET /api/v1/stories). Admins create, list and
// revoke them; every change is written to the admin audit log by the Worker.
export default function PartnerKeys({ onCopy }) {
  const [keys, setKeys] = useState([]);
  const [clientName, setClientName] = useState('');
  const [newKey, setNewKey] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function run(task, success) {
    setBusy(true);
    setMessage('');
    try {
      const result = await task();
      if (success) setMessage(success);
      return result;
    } catch (error) {
      setMessage('Error: ' + error.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  // Reloading the list never clears the last success or error message.
  async function load() {
    try {
      const result = await adminRequest('list_keys');
      setKeys(result.keys || []);
    } catch (error) {
      setMessage('Error: ' + error.message);
    }
  }

  useEffect(() => { load(); }, []);

  async function create() {
    const result = await run(() => adminRequest('create_key', { client_name: clientName }), 'Partner key created. Copy it now; it is shown only once.');
    if (result) {
      setNewKey(result.api_key);
      setClientName('');
      load();
    }
  }

  async function revoke(id) {
    const result = await run(() => adminRequest('revoke_key', { key_id: id }), 'Partner key revoked. It stops working immediately.');
    if (result) load();
  }

  return (
    <div className="border-t pt-5 space-y-3">
      <div className="flex justify-between items-center">
        <h3 className="font-semibold text-sm">Partner API Keys</h3>
        <button onClick={load} disabled={busy} className="text-xs underline text-emerald-800 flex items-center gap-1"><RefreshCw size={12} /> Refresh</button>
      </div>
      <p className="text-xs text-slate-500">Read-only keys for GET /api/v1/stories (published stories only).</p>
      <div className="flex gap-2">
        <input value={clientName} onChange={(e) => setClientName(e.target.value)} placeholder="Partner name"
          className="flex-1 min-w-0 border rounded-lg px-3 py-2 text-sm" aria-label="Partner name" />
        <button disabled={busy || !clientName.trim()} onClick={create}
          className="bg-emerald-800 text-white px-3 rounded-lg text-sm disabled:opacity-50 flex items-center gap-1"><Plus size={15} /> Create</button>
      </div>
      {newKey && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-3">
          <p className="text-xs font-semibold mb-2">New partner key — copy it now; it is shown only once.</p>
          <p className="text-xs font-mono break-all">{newKey}</p>
          <button onClick={() => onCopy?.(newKey)} className="text-xs text-emerald-800 underline mt-2">Copy key</button>
        </div>
      )}
      {message && <div className="bg-slate-100 rounded-lg p-2 text-xs break-words">{message}</div>}
      {keys.length === 0 ? <p className="text-xs text-slate-500">No partner keys.</p> : keys.map((key) => (
        <div key={key.id} className="border rounded-lg p-3 text-xs">
          <div className="flex justify-between gap-3">
            <strong>{key.client_name}</strong>
            <span className={key.revoked_at ? 'text-red-600' : 'text-emerald-700'}>{key.revoked_at ? 'Revoked' : 'Active'}</span>
          </div>
          <p className="text-slate-400 mt-1">Prefix: {key.key_prefix} · Created {new Date(key.created_at).toLocaleDateString()}</p>
          {!key.revoked_at && <button disabled={busy} onClick={() => revoke(key.id)} className="text-red-600 underline mt-2">Revoke key</button>}
        </div>
      ))}
    </div>
  );
}
