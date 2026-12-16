import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { supabase } from '../lib/supabase';

const ROLES = ['researcher', 'editor', 'admin'];

// Admin-only. list_story_users() and set_user_role() check the admin role in
// PostgreSQL, and a trigger refuses demoting the last admin.
export default function UserRoles({ currentUserId }) {
  const [users, setUsers] = useState([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    setBusy(true);
    const { data, error } = await supabase.rpc('list_story_users');
    if (error) setMessage('Error: ' + error.message);
    setUsers(data || []);
    setBusy(false);
  }

  useEffect(() => { load(); }, []);

  async function changeRole(userId, role) {
    setBusy(true);
    setMessage('');
    const { error } = await supabase.rpc('set_user_role', { p_user_id: userId, p_role: role });
    setBusy(false);
    setMessage(error ? 'Error: ' + error.message : 'Role updated.');
    load();
  }

  return (
    <section className="bg-white border rounded-2xl p-6 space-y-4">
      <div className="flex justify-between items-center">
        <h2 className="text-xl font-bold">User roles</h2>
        <button onClick={load} className="border rounded-full px-4 py-2 text-sm flex items-center gap-2"><RefreshCw size={14} /> Refresh</button>
      </div>
      <p className="text-sm text-slate-500">Editors and admins review stories. Only admins change roles. The last admin cannot be demoted.</p>
      {message && <div className="bg-slate-100 rounded-lg p-3 text-sm">{message}</div>}
      <table className="w-full text-sm">
        <thead><tr className="text-left text-slate-500"><th className="py-2">Email</th><th>Name</th><th>Role</th></tr></thead>
        <tbody>
          {users.map((user) => (
            <tr key={user.id} className="border-t">
              <td className="py-2 break-all">{user.email}{user.id === currentUserId ? ' (you)' : ''}</td>
              <td>{user.full_name || '—'}</td>
              <td>
                <select value={user.role} disabled={busy} onChange={(e) => changeRole(user.id, e.target.value)}
                  className="border rounded-lg px-2 py-1" aria-label={`Role for ${user.email}`}>
                  {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
