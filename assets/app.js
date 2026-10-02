// Shared by index.html (client) and admin.html (agency).
//
// Each page sets window.IS_ADMIN_APP before loading this, and defines its own
// onSignedIn(profile, userId) for whatever it needs to load.

// Vendored rather than loaded from esm.sh. The CDN serves the library as a
// tree of small modules: a 531-byte entry that imports six more, which import
// seven more, five levels deep before createClient exists. The browser cannot
// start one request until the previous one has been parsed, and nothing in the
// app renders until the whole chain resolves. One local file is one request.
// Pinned at 2.117.2; re-vendor deliberately rather than drifting with @2.
import { createClient } from './supabase.js';

// Which database this talks to is decided by where the page is running, not by
// a setting anyone can forget to flip. Opened from localhost or straight off
// disk, it is staging. Anywhere else, it is production. That means a local edit
// cannot reach live client data by accident.
//
// location.hostname is '' for file:// URLs, hence the empty string.
const IS_STAGING = ['localhost', '127.0.0.1', ''].includes(location.hostname);

window.SUPABASE_URL = IS_STAGING
  ? 'https://dtypvcpdpxbuczlecmli.supabase.co'
  : 'https://wjshwwivzpazczayuexc.supabase.co';

// Publishable keys. Safe in the browser by design: they grant nothing on their
// own, and RLS is what protects the data. Never put an sb_secret_ key in here.
window.SUPABASE_ANON_KEY = IS_STAGING
  ? 'sb_publishable_1dkMVKmU-frtH7Y3pekEiQ_bQDlWdM7'
  : 'sb_publishable_IiAkCfE_bNoYNqz6aVZcbA_qOnZoPVn';

window.sb = createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY);

// Staging gets a badge because the two environments are otherwise identical on
// screen, and "which database am I looking at" should never be a guess.
// Production renders nothing.
if (IS_STAGING) {
  document.addEventListener('DOMContentLoaded', () => {
    const badge = document.createElement('div');
    badge.className = 'env-badge';
    badge.textContent = 'STAGING';
    document.body.appendChild(badge);
  });
}

// Customer names are user input rendered into HTML, so escape them.
function esc(str) {
  return String(str).replace(/[&<>"']/g, ch =>
    ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' }[ch]));
}

// ============================================================
// TAB SWITCHING
// ============================================================
function switchTab(id, btn) {
  document.querySelectorAll('.tab-pane').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(el => {
    el.classList.remove('active');
    el.setAttribute('aria-selected', 'false');
  });
  document.getElementById('tab-' + id).classList.add('active');
  btn.classList.add('active');
  btn.setAttribute('aria-selected', 'true');
}

async function signIn() {
  const btn = document.getElementById('login-btn');
  const err = document.getElementById('login-error');
  err.textContent = '';
  btn.disabled = true; btn.textContent = 'Signing in...';
  const { error } = await sb.auth.signInWithPassword({
    email:    document.getElementById('login-email').value.trim(),
    password: document.getElementById('login-password').value,
  });
  if (error) {
    err.textContent = 'That email and password did not match. Try again.';
    btn.disabled = false; btn.textContent = 'Sign In';
    return;
  }
  await showApp();
}

async function signOut() {
  await sb.auth.signOut();
  location.reload();
}

async function showApp() {
  // Which business this user belongs to, and whether they are agency side.
  // Every read and write is scoped to it, and RLS enforces that server-side
  // regardless of what the app sends.
  // Filter on the user id explicitly. This used to rely on RLS returning a
  // single row, which stopped being true once 005 let admins read every
  // profile: .single() returns null for two rows exactly as it does for none,
  // so an admin login looked like a missing profile.
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return;

  const { data: profile } = await sb
    .from('profiles').select('business_id, full_name, is_admin')
    .eq('id', session.user.id)
    .single();

  if (!profile) {
    document.getElementById('login-error').textContent =
      'That login is not linked to a business yet. Run the add-a-client script.';
    await sb.auth.signOut();
    return;
  }

  // One login, two destinations. Admins belong on the agency dashboard; this
  // is a convenience, not a lock. RLS is what actually keeps the data apart,
  // so a client who guesses the URL sees empty lists rather than someone
  // else's data.
  if (profile.is_admin && !window.IS_ADMIN_APP) {
    window.location.replace('/admin.html');
    return;
  }
  if (!profile.is_admin && window.IS_ADMIN_APP) {
    window.location.replace('/');
    return;
  }

  window.currentProfile  = profile;
  window.currentBusinessId = profile.business_id;
  document.getElementById('login-screen').hidden = true;
  document.getElementById('app').hidden = false;

  window.currentUserId = session.user.id;
  if (typeof onSignedIn === 'function') await onSignedIn(profile, session.user.id);
}

// Expose for the inline onclick handlers in the markup.
Object.assign(window, {
  esc, switchTab, signIn, signOut, showApp,
});

sb.auth.getSession().then(({ data }) => { if (data.session) showApp(); });
