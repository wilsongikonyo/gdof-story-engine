import { useEffect, useState } from 'react';
import { supabase } from './supabase';

// Current session plus the signed-in user's role.
// The role only decides which screens are shown; PostgreSQL enforces every
// permission (RLS and role checks inside the review functions).
export function useSession() {
  const [session, setSession] = useState(null);
  const [role, setRole] = useState(null);
  const [ready, setReady] = useState(!supabase);

  useEffect(() => {
    if (!supabase) return undefined;
    let active = true;

    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setReady(true);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, next) => {
      setSession(next);
    });

    return () => {
      active = false;
      listener.subscription.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (!supabase || !session?.user) {
      setRole(null);
      return;
    }
    let active = true;
    supabase
      .from('profiles')
      .select('role')
      .eq('id', session.user.id)
      .maybeSingle()
      .then(({ data }) => {
        if (active) setRole(data?.role || null);
      });
    return () => { active = false; };
  }, [session?.user?.id]);

  return {
    ready,
    session,
    user: session?.user || null,
    role,
    isEditor: role === 'editor' || role === 'admin',
    isAdmin: role === 'admin',
  };
}

export async function signInWithPassword(email, password) {
  if (!supabase) throw new Error('Supabase is not configured.');
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  if (error) throw error;
}

export async function signOut() {
  if (!supabase) return;
  await supabase.auth.signOut();
}
