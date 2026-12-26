import { Suspense, lazy, useEffect, useState } from 'react';
import {
  BookOpen, ClipboardCheck, Images, LogIn, LogOut, Menu, PenLine, Settings, UserCog, X,
} from 'lucide-react';
import { supabase } from './lib/supabase';
import { signOut, useSession } from './lib/auth';
import { navigate, useRoute } from './lib/router';
import PublicStories from './components/PublicStories';
import StoryPage from './components/StoryPage';
import SignIn from './components/SignIn';

// Staff screens load on demand, so public readers download less.
const ReviewQueue = lazy(() => import('./components/ReviewQueue'));
const NewStory = lazy(() => import('./components/NewStory'));
const MediaLibrary = lazy(() => import('./components/MediaLibrary'));
const AdminPanel = lazy(() => import('./components/AdminPanel'));
const UserRoles = lazy(() => import('./components/UserRoles'));
import { Notice, Spinner } from './components/ui';

// Screens and who may see them. The role only decides what is shown here;
// PostgreSQL enforces every permission.
const NAV = [
  { name: 'home', href: '#/', label: 'Stories', icon: BookOpen, show: () => true },
  { name: 'review', href: '#/review', label: 'Review', icon: ClipboardCheck, show: (a) => a.isEditor },
  { name: 'new', href: '#/new', label: 'Write', icon: PenLine, show: (a) => a.isEditor },
  { name: 'media', href: '#/media', label: 'Media', icon: Images, show: (a) => a.isEditor },
  { name: 'admin', href: '#/admin', label: 'Admin', icon: Settings, show: (a) => a.isAdmin },
  { name: 'users', href: '#/users', label: 'Users', icon: UserCog, show: (a) => a.isAdmin },
];
const EDITOR_PAGES = ['review', 'new', 'media'];
// VITE_PUBLIC_SITE_ONLY="true" builds a public-only site: no staff sign-in or
// staff screens (used for the preview deployment).
const PUBLIC_SITE_ONLY = import.meta.env.VITE_PUBLIC_SITE_ONLY === 'true';
const STAFF_PAGES = ['signin', 'review', 'new', 'media', 'admin', 'users'];
const ADMIN_PAGES = ['admin', 'users'];

export default function App() {
  const route = useRoute();
  const auth = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const [justSignedIn, setJustSignedIn] = useState(false);

  useEffect(() => { setMenuOpen(false); }, [route.name, route.id]);

  // After signing in on the sign-in page: editors go to the review queue,
  // everyone else to the stories.
  useEffect(() => {
    if (!justSignedIn || !auth.user || !auth.roleReady) return;
    setJustSignedIn(false);
    if (route.name === 'signin') navigate(auth.isEditor ? '/review' : '/');
  }, [justSignedIn, auth.user, auth.roleReady, auth.isEditor, route.name]);

  const items = NAV.filter((item) => item.show(auth));

  function page() {
    if (PUBLIC_SITE_ONLY && STAFF_PAGES.includes(route.name)) {
      return <Notice kind="info">Staff tools are not available on this site.</Notice>;
    }
    const needsEditor = EDITOR_PAGES.includes(route.name);
    const needsAdmin = ADMIN_PAGES.includes(route.name);
    if ((needsEditor || needsAdmin) && (!auth.ready || (auth.user && !auth.roleReady))) return <Spinner />;
    if ((needsEditor || needsAdmin) && !auth.user) return <SignIn />;
    if ((needsEditor && !auth.isEditor) || (needsAdmin && !auth.isAdmin)) {
      return <Notice kind="warning">Your account does not have access to this page. Ask an administrator for the {needsAdmin ? 'admin' : 'editor'} role.</Notice>;
    }
    switch (route.name) {
      case 'home': return <PublicStories />;
      case 'story': return route.id ? <StoryPage id={route.id} /> : <PublicStories />;
      case 'signin':
        return auth.user && !justSignedIn
          ? <Notice kind="info">You are signed in as {auth.user.email}.</Notice>
          : <SignIn onSignedIn={() => setJustSignedIn(true)} />;
      case 'review': return <ReviewQueue initialStatus={route.params.get('status')} />;
      case 'new': return <NewStory />;
      case 'media': return <MediaLibrary />;
      case 'admin': return <AdminPanel user={auth.user} />;
      case 'users': return <UserRoles currentUserId={auth.user?.id} />;
      default:
        return (
          <div className="text-center py-16">
            <h2 className="text-xl font-bold">Page not found</h2>
            <a href="#/" className="text-emerald-800 hover:underline mt-3 inline-block">Go to the stories</a>
          </div>
        );
    }
  }

  const linkClass = (active) => `rounded-lg px-3 py-2 text-sm font-semibold inline-flex gap-2 items-center focus:outline-none focus-visible:ring-2 focus-visible:ring-white ${active ? 'bg-white text-emerald-950' : 'text-white hover:bg-emerald-900'}`;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 bg-white text-emerald-900 px-3 py-2 rounded z-50">
        Skip to content
      </a>
      <header className="bg-emerald-950 text-white shadow-lg">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-5 flex items-center justify-between gap-4">
          <a href="#/" className="min-w-0">
            <p className="text-[11px] leading-snug tracking-widest uppercase text-emerald-300 font-semibold">Global Development and Opportunity Foundation, Inc.</p>
            <h1 className="text-2xl sm:text-3xl font-bold mt-1">GDOF Impact Stories</h1>
            <p className="text-emerald-100 text-sm hidden sm:block">Empowering People. Transforming Communities.</p>
          </a>
          <button type="button" className="md:hidden p-2 rounded-lg hover:bg-emerald-900" aria-expanded={menuOpen} aria-controls="main-nav"
            onClick={() => setMenuOpen((open) => !open)} aria-label={menuOpen ? 'Close menu' : 'Open menu'}>
            {menuOpen ? <X size={22} /> : <Menu size={22} />}
          </button>
          <nav id="main-nav" aria-label="Main" className={`${menuOpen ? 'flex' : 'hidden'} md:flex absolute md:static top-24 left-0 right-0 z-40 bg-emerald-950 md:bg-transparent flex-col md:flex-row gap-1 md:gap-2 p-4 md:p-0 shadow-lg md:shadow-none md:items-center`}>
            {items.map((item) => {
              const Icon = item.icon;
              const active = route.name === item.name || (item.name === 'home' && route.name === 'story');
              return (
                <a key={item.name} href={item.href} className={linkClass(active)} aria-current={active ? 'page' : undefined}>
                  <Icon size={16} aria-hidden="true" /> {item.label}
                </a>
              );
            })}
            {supabase && !PUBLIC_SITE_ONLY && (auth.user ? (
              <button type="button" onClick={() => signOut().then(() => navigate('/'))} title={auth.user.email} className={linkClass(false)}>
                <LogOut size={16} aria-hidden="true" /> Sign out
              </button>
            ) : (
              <a href="#/signin" className={linkClass(route.name === 'signin')}><LogIn size={16} aria-hidden="true" /> Staff sign-in</a>
            ))}
          </nav>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="flex-1 w-full max-w-7xl mx-auto px-4 sm:px-6 py-8 sm:py-10 focus:outline-none">
        {!supabase && <Notice kind="warning" className="mb-6">The story service is not configured (VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY).</Notice>}
        {supabase && <Suspense fallback={<Spinner />}>{page()}</Suspense>}
      </main>

      <footer className="bg-emerald-950 text-emerald-100 py-8 text-center px-4">
        <p className="font-semibold">Global Development and Opportunity Foundation, Inc.</p>
        <p className="text-xs mt-2 text-emerald-300">Empowering People. Transforming Communities.</p>
      </footer>
    </div>
  );
}
