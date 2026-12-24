import { useState } from 'react';
import { LogIn } from 'lucide-react';
import { signInWithPassword } from '../lib/auth';

export default function SignIn({ onSignedIn }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await signInWithPassword(email, password);
      setPassword('');
      onSignedIn?.();
    } catch (err) {
      setError(err.message || 'Sign-in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="max-w-sm mx-auto bg-white border rounded-2xl p-6 space-y-4">
      <h2 className="text-xl font-bold">Staff sign-in</h2>
      <p className="text-sm text-slate-500">For GDOF editors and administrators. Readers do not need an account.</p>
      <div>
        <label className="text-sm font-semibold block mb-1" htmlFor="signin-email">Email</label>
        <input id="signin-email" type="email" autoComplete="username" required value={email}
          onChange={(e) => setEmail(e.target.value)} className="w-full border rounded-lg px-3 py-2 text-sm" />
      </div>
      <div>
        <label className="text-sm font-semibold block mb-1" htmlFor="signin-password">Password</label>
        <input id="signin-password" type="password" autoComplete="current-password" required value={password}
          onChange={(e) => setPassword(e.target.value)} className="w-full border rounded-lg px-3 py-2 text-sm" />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <button type="submit" disabled={busy}
        className="w-full bg-emerald-800 text-white rounded-lg p-3 font-semibold disabled:opacity-50 flex items-center justify-center gap-2">
        <LogIn size={17} /> {busy ? 'Signing in...' : 'Sign in'}
      </button>
    </form>
  );
}
