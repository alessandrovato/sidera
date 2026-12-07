// In-memory stand-in for supabase-js, used only by the browser test.
// Data is kept in localStorage so the test can reload as another user
// (localStorage 'fake-user' = 'u1' Alex, the administrator, or 'u2' Lea).
const now = Date.now();
const seed = () => ({
  profiles: [
    { id: 'u2', handle: 'lea', display_name: 'Lea Bianchi', affiliation: 'University of Genova', field: 'Neuroengineering', orcid: '0000-0002-1825-0097', bio: null, main_lab_id: null, created_at: new Date(now - 9e7).toISOString() },
  ],
  posts: [
    { id: 1, author_id: 'u2', body: 'Our new review on dry EEG electrodes is out: 10.3389/fneur.2025.001. Comments welcome.', doi: null, paper: null, license: null, figures: [], reply_to: null, field: 'Neuroengineering', created_at: new Date(now - 36e5).toISOString() },
  ],
  likes: [], follows: [], labs: [], lab_members: [], admins: [{ user_id: 'u1' }], nextId: 2,
});
let db;
try { db = JSON.parse(localStorage.getItem('fake-db')) || seed(); } catch { db = seed(); }
const save = () => localStorage.setItem('fake-db', JSON.stringify(db));
const ME = localStorage.getItem('fake-user') || 'u1';
const LINK = /(https?|ftp):\/\/|\bwww\.|[a-z0-9-]+\.(com|org|net|io|edu)(\/|\b)/i;

function view() {
  return db.posts.map((p) => {
    const a = db.profiles.find((x) => x.id === p.author_id);
    const lab = db.labs.find((l) => l.id === a.main_lab_id && l.status === 'approved' &&
      (l.pi_id === a.id || db.lab_members.some((m) => m.lab_id === l.id && m.user_id === a.id && m.status === 'active')));
    return { ...p, field: p.field ?? null, orcid: a.orcid, handle: a.handle, display_name: a.display_name, affiliation: a.affiliation,
      like_count: db.likes.filter((l) => l.post_id === p.id).length,
      reply_count: db.posts.filter((r) => r.reply_to === p.id).length,
      liked: db.likes.some((l) => l.post_id === p.id && l.user_id === ME),
      lab_id: lab ? lab.id : null, lab_name: lab ? lab.name : null };
  });
}

class Q {
  constructor(t) { this.t = t; this.f = []; this.op = 'select'; this.opts = {}; }
  select(_c, opts) { if (this.op === 'select') this.opts = opts || {}; this.ret = true; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v); return this; }
  is(c, v) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  in(c, a) { this.f.push((r) => a.includes(r[c])); return this; }
  lt(c, v) { this.f.push((r) => r[c] < v); return this; }
  order(c, { ascending }) { this.ord = [c, ascending]; return this; }
  limit(n) { this.lim = n; return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(row) { this.op = 'update'; this.row = row; return this; }
  delete() { this.op = 'delete'; return this; }
  then(res, rej) { return Promise.resolve().then(() => this.run()).then((r) => { save(); return r; }).then(res, rej); }
  run() {
    const t = this.t;
    if (this.op === 'insert') {
      const r = { ...this.row, created_at: new Date().toISOString() };
      if (t === 'posts') { Object.assign(r, { id: db.nextId++, author_id: ME, figures: r.figures || [], doi: r.doi || null, paper: r.paper || null, license: r.license || null, reply_to: r.reply_to || null }); if (LINK.test(r.body)) return { error: { message: 'new row violates check constraint "post_no_links"' } }; }
      if (t === 'likes') r.user_id = ME;
      if (t === 'follows') r.follower_id = ME;
      if (t === 'labs') { if (db.labs.some((l) => l.pi_id === ME)) return { error: { message: 'duplicate key value violates unique constraint "labs_pi_id_key"' } }; Object.assign(r, { id: db.nextId++, pi_id: ME, status: 'pending', review_note: null, submitted_at: r.created_at }); }
      if (t === 'profiles' && db.profiles.some((p) => p.handle === r.handle)) return { error: { message: 'duplicate key value violates unique constraint "profiles_handle_key"' } };
      if (t === 'profiles') r.main_lab_id = r.main_lab_id ?? null;
      db[t].push(r);
      return { data: this.one ? r : [r], error: null };
    }
    const rows = (t === 'post_view' ? view() : db[t]).filter((r) => this.f.every((fn) => fn(r)));
    if (this.op === 'update') { rows.forEach((r) => Object.assign(r, this.row)); return { data: this.one ? rows[0] : rows, error: null }; }
    if (this.op === 'delete') { db[t] = db[t].filter((r) => !rows.includes(r)); return { data: null, error: null }; }
    if (this.opts.head) return { count: rows.length, data: null, error: null };
    let out = [...rows];
    if (this.ord) { const [c, asc] = this.ord; out.sort((a, b) => (a[c] < b[c] ? -1 : 1) * (asc ? 1 : -1)); }
    if (this.lim) out = out.slice(0, this.lim);
    return { data: this.one ? (out[0] ?? null) : out, error: null };
  }
}

export function createClient() {
  const signedIn = localStorage.getItem('fake-signed-in') === '1';
  let session = signedIn ? { user: { id: ME, email: ME + '@example.edu' } } : null;
  return {
    auth: {
      getSession: async () => ({ data: { session } }),
      onAuthStateChange: (cb) => { setTimeout(() => cb('INITIAL_SESSION', session), 0); return { data: { subscription: { unsubscribe() {} } } }; },
      signInWithOtp: async ({ email }) => (email.endsWith('@example.edu') ? { error: null } : { error: { message: 'Signups not allowed for otp' } }),
      signOut: async () => { session = null; return { error: null }; },
    },
    from: (t) => new Q(t),
  };
}
