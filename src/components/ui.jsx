import { Loader2 } from 'lucide-react';

// Small shared building blocks so every screen looks and behaves the same.

export const inputClass = 'w-full border border-slate-300 rounded-lg px-3 py-2 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-emerald-600 disabled:bg-slate-100 disabled:text-slate-500';

const VARIANTS = {
  primary: 'bg-emerald-800 text-white hover:bg-emerald-900',
  dark: 'bg-slate-900 text-white hover:bg-slate-800',
  danger: 'bg-red-700 text-white hover:bg-red-800',
  outline: 'border border-slate-300 bg-white text-slate-800 hover:border-emerald-700',
  ghost: 'text-emerald-800 hover:underline',
};

export function Button({ variant = 'primary', busy = false, className = '', children, type = 'button', ...props }) {
  return (
    <button
      type={type}
      {...props}
      disabled={props.disabled || busy}
      className={`inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-600 focus-visible:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed ${VARIANTS[variant]} ${className}`}
    >
      {busy && <Loader2 size={15} className="animate-spin" aria-hidden="true" />}
      {children}
    </button>
  );
}

// Messages are announced to screen readers. kind: info | success | error
export function Notice({ kind = 'info', children, className = '' }) {
  if (!children) return null;
  const styles = {
    info: 'bg-slate-100 text-slate-800 border-slate-200',
    success: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    error: 'bg-red-50 text-red-800 border-red-200',
    warning: 'bg-amber-50 text-amber-900 border-amber-200',
  };
  return (
    <div role={kind === 'error' ? 'alert' : 'status'} className={`border rounded-lg p-3 text-sm break-words ${styles[kind]} ${className}`}>
      {children}
    </div>
  );
}

// Turns "Error: ..." strings into an error notice, everything else into success.
export function Message({ text, className = '' }) {
  if (!text) return null;
  const isError = /^error/i.test(text);
  return <Notice kind={isError ? 'error' : 'success'} className={className}>{text.replace(/^error:\s*/i, '')}</Notice>;
}

export function Field({ label, htmlFor, hint, children }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="text-sm font-semibold block mb-1">{label}</label>
      {children}
      {hint && <p className="text-xs text-slate-500 mt-1">{hint}</p>}
    </div>
  );
}

export function Spinner({ label = 'Loading…' }) {
  return (
    <div className="flex items-center justify-center gap-2 py-12 text-slate-500" role="status">
      <Loader2 size={18} className="animate-spin" aria-hidden="true" /> {label}
    </div>
  );
}

export function StatusBadge({ status }) {
  const styles = {
    DRAFT: 'bg-slate-100 text-slate-700',
    PENDING_APPROVAL: 'bg-amber-100 text-amber-900',
    PENDING: 'bg-amber-100 text-amber-900',
    APPROVED: 'bg-sky-100 text-sky-900',
    REJECTED: 'bg-red-100 text-red-800',
    PUBLISHED: 'bg-emerald-100 text-emerald-900',
  };
  const label = { PENDING_APPROVAL: 'Pending review', PENDING: 'Pending' }[status] || status.charAt(0) + status.slice(1).toLowerCase();
  return <span className={`inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold ${styles[status] || 'bg-slate-100'}`}>{label}</span>;
}

export function Card({ className = '', children, as: Tag = 'section' }) {
  return <Tag className={`bg-white border border-slate-200 rounded-2xl p-5 sm:p-6 shadow-sm ${className}`}>{children}</Tag>;
}
