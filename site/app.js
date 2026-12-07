// Sidera website. Plain JavaScript, no build step.
// Talks to Supabase (accounts, posts) and to the figure-lookup service (papers, figures).
// Member text is always put on the page as text, never as HTML, and the only
// links made from member text are DOIs.

import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { CONFIG } from './config.js';
import * as R from './rules.js';

const FIELDS = ['Neuroscience', 'Brain-computer interfaces', 'Neuroengineering', 'Rehabilitation', 'Biomedical engineering', 'Machine learning', 'Signal processing', 'Clinical research', 'Other'];
const SLOGAN = 'Ask questions. Share answers. Spread discoveries.';
const PAGE = 30;
const configured = !/YOUR-/.test(CONFIG.SUPABASE_URL + CONFIG.SUPABASE_KEY);

const $main = document.getElementById('main');
const $fields = document.getElementById('fields');
const $aside = document.getElementById('aside');
const $me = document.getElementById('topMe');

let sb = null;      // Supabase client
let session = null; // signed-in session
let me = null;      // my profile row
const state = { tab: 'everyone', field: null, following: new Set(), counts: null, labs: null };

/* ------------------------------------------------------------------ */
/* Helpers                                                             */

function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of kids.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

let toastTimer;
function toast(text) {
  const t = document.getElementById('toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2200);
}

const doiUrl = (doi) => 'https://doi.org/' + encodeURI(doi);
const doiLink = (doi) => h('a', { href: doiUrl(doi), target: '_blank', rel: 'noopener noreferrer' }, doi);
/** Member text with DOIs turned into links and nothing else. */
const richText = (text) => R.splitDois(text).map((p) => (p.doi ? doiLink(p.doi) : p.text));

function initials(name) {
  const parts = String(name || '?').trim().split(/\s+/);
  return ((parts[0]?.[0] || '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}
const avatar = (name, size) => h('span', { class: 'av' + (size ? ' ' + size : ''), 'aria-hidden': 'true' }, initials(name));

function ago(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  if (s < 604800) return `${Math.floor(s / 86400)}d`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const service = () => (CONFIG.FIGURE_SERVICE || '').replace(/\/+$/, '');
const serviceReady = () => service() && !/YOUR-/.test(service());
const figureSrc = (f) => (serviceReady() ? `${service()}/image?src=${encodeURIComponent(f.source_image)}` : f.source_image);

/** ORCID iD check digit (ISO 7064 Mod 11-2). Returns the iD or null. */
function orcidValid(raw) {
  const id = String(raw || '').trim().toUpperCase().replace(/^HTTPS?:\/\/ORCID\.ORG\//, '');
  if (!/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(id)) return null;
  const d = id.replace(/-/g, ''); let t = 0;
  for (let i = 0; i < 15; i++) t = (t + +d[i]) * 2;
  const r = (12 - (t % 11)) % 11;
  return (r === 10 ? 'X' : String(r)) === d[15] ? id : null;
}

function friendly(error) {
  const m = String(error?.message || error || '');
  if (/post_no_links|profile_no_links/.test(m)) return 'Links aren’t allowed on Sidera. To cite a paper, write its DOI or use “Add a paper”.';
  if (/duplicate key.*handle|profiles_handle_key/.test(m)) return 'That handle is already taken. Try another.';
  if (/profiles_handle_check/.test(m)) return 'Handles use 3–20 lowercase letters, numbers or underscores.';
  if (/orcid/.test(m)) return 'That ORCID iD doesn’t look right.';
  if (/posts_field_check/.test(m)) return 'Pick a field from the list.';
  if (/row-level security|permission denied/.test(m)) return 'You can’t do that.';
  if (/30 times an hour/.test(m)) return m;
  if (/Failed to fetch|NetworkError/.test(m)) return 'Couldn’t reach Sidera. Check your connection and try again.';
  return 'Something went wrong: ' + m;
}

function lightbox(src, caption) {
  const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const btn = h('button', { type: 'button', onclick: close }, 'Close');
  const box = h('div', { class: 'lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Figure', onclick: (e) => { if (e.target === box) close(); } },
    h('div', {}, h('img', { src, alt: caption || '' }), caption && h('p', {}, caption)), btn);
  document.body.append(box); document.addEventListener('keydown', onKey); btn.focus();
}

/* ------------------------------------------------------------------ */
/* Shared data                                                         */

async function loadFollowing() {
  const { data } = await sb.from('follows').select('followee_id').eq('follower_id', me.id);
  state.following = new Set((data || []).map((r) => r.followee_id));
}

async function loadCounts() {
  const { data } = await sb.from('posts').select('field').is('reply_to', null).limit(5000);
  const c = { all: 0 };
  for (const r of data || []) { c.all++; if (r.field) c[r.field] = (c[r.field] || 0) + 1; }
  state.counts = c;
}

async function countRows(table, col, val) {
  const { count } = await sb.from(table).select('*', { count: 'exact', head: true }).eq(col, val);
  return count ?? 0;
}

/* ------------------------------------------------------------------ */
/* Header, Fields list, right column                                   */

function renderTop() {
  $me.replaceChildren(...(me ? [
    avatar(me.display_name, 'sm'),
    h('a', { href: `#/u/${me.handle}` }, me.display_name),
    h('button', { type: 'button', class: 'linkbtn', onclick: signOut }, 'Sign out'),
  ] : []));
}

function renderFields() {
  if (!me) { $fields.replaceChildren(); return; }
  const c = state.counts || { all: 0 };
  const pick = (val) => () => { state.field = val; if (location.hash === '#/' || !location.hash) route(); else location.hash = '#/'; };
  const btn = (label, val, n) => h('button', { type: 'button', 'aria-pressed': String(state.field === val && isFeed()), onclick: pick(val) }, label, h('span', { class: 'n' }, n));
  $fields.replaceChildren(
    btn('All fields', null, c.all),
    ...FIELDS.filter((f) => c[f] || state.field === f).map((f) => btn(f, f, c[f] || 0)),
  );
}

function rulesCard() {
  return h('div', { class: 'panel card' },
    h('h3', {}, 'How Sidera works'),
    h('p', { class: 'slogan' }, SLOGAN),
    h('ul', { class: 'rules' },
      h('li', {}, 'Sidera is invite-only: every member is a researcher invited by another member.'),
      h('li', {}, 'Posts are text. The only links allowed are DOIs (10.xxxx/…), and each becomes a link to the paper.'),
      h('li', {}, 'Figures must come from the paper itself: add its DOI and pick up to 4 figures whose license allows sharing.'),
      h('li', {}, 'Tag each post with a field so colleagues can follow topics.'),
      h('li', {}, 'Follow colleagues and switch the feed to Following.'),
    ));
}

function renderAside() {
  if (!me) { $aside.replaceChildren(rulesCard()); return; }
  const posts = h('dd', { class: 'mono' }, '…');
  const followers = h('b', {}, '…');
  const following = h('b', {}, '…');
  const card = h('div', { class: 'panel card' },
    h('div', { class: 'row' }, avatar(me.display_name),
      h('div', {}, h('h3', {}, me.display_name),
        me.orcid ? h('span', { class: 'ver' }, '✓ ORCID iD added') : h('span', { class: 'meta' }, '@' + me.handle))),
    h('dl', { class: 'kv' },
      h('dt', {}, 'Handle'), h('dd', { class: 'mono' }, '@' + me.handle),
      me.orcid && [h('dt', {}, 'ORCID'), h('dd', { class: 'mono' }, me.orcid)],
      h('dt', {}, 'Affiliation'), h('dd', {}, me.affiliation || '—'),
      h('dt', {}, 'Field'), h('dd', {}, me.field || '—'),
      h('dt', {}, 'Posts'), posts),
    h('div', { class: 'stats' }, h('span', {}, followers, ' followers'), h('span', {}, following, ' following')),
    h('div', { class: 'row', style: 'margin-top:12px' },
      h('a', { class: 'btn ghost sm', href: `#/u/${me.handle}` }, 'My posts'),
      h('a', { class: 'btn ghost sm', href: '#/settings' }, 'Edit profile')),
  );
  $aside.replaceChildren(card, labCard(), rulesCard());
  Promise.all([countRows('posts', 'author_id', me.id), countRows('follows', 'followee_id', me.id), countRows('follows', 'follower_id', me.id)])
    .then(([p, a, b]) => { posts.textContent = p; followers.textContent = a; following.textContent = b; });
}

/* ------------------------------------------------------------------ */
/* Posts                                                               */

function paperCard(doi, paper, license, isSource) {
  const meta = [paper?.authors, [paper?.journal, paper?.year].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
  return h('a', { class: 'paper', href: doiUrl(doi), target: '_blank', rel: 'noopener noreferrer' },
    isSource && h('span', { class: 'src' }, 'Source'),
    h('span', { class: 'kind' }, 'DOI'),
    h('span', { class: 'pinfo' },
      paper?.title && h('span', { class: 'ptitle' }, paper.title),
      meta && h('span', { class: 'pmeta' }, meta),
      h('span', { class: 'id' }, doi)),
    license?.label && h('span', { class: 'lic' }, license.label),
  );
}

function gallery(figs) {
  const ok = (figs || []).filter((f) => R.figureImageOk(f.source_image));
  if (!ok.length) return null;
  return h('div', { class: 'gallery n' + ok.length }, ok.map((f) => {
    const alt = [f.label, f.title].filter(Boolean).join('. ');
    const img = h('img', { src: figureSrc(f), alt, loading: 'lazy' });
    const fig = h('figure', {},
      h('button', { type: 'button', 'aria-label': 'Open ' + (f.label || 'figure'), onclick: () => lightbox(figureSrc(f), [f.caption || f.title, f.credit].filter(Boolean).join(' — ')) }, img),
      h('figcaption', {}, f.credit || f.label));
    img.addEventListener('error', () => fig.replaceChildren(h('div', { class: 'missing' }, (f.label || 'Figure') + ' couldn’t be loaded'), h('figcaption', {}, f.credit || f.label)));
    return fig;
  }));
}

function followButton(userId) {
  if (!me || userId === me.id) return null;
  const b = h('button', { type: 'button', class: 'follow' });
  const paint = () => { const on = state.following.has(userId); b.textContent = on ? 'Following' : 'Follow'; b.className = 'follow' + (on ? ' on' : ''); b.setAttribute('aria-pressed', String(on)); };
  paint();
  b.addEventListener('mouseenter', () => { if (state.following.has(userId)) b.textContent = 'Unfollow'; });
  b.addEventListener('mouseleave', paint);
  b.addEventListener('click', async () => {
    b.disabled = true;
    const on = state.following.has(userId);
    const { error } = on
      ? await sb.from('follows').delete().eq('follower_id', me.id).eq('followee_id', userId)
      : await sb.from('follows').insert({ followee_id: userId });
    b.disabled = false;
    if (error) return toast(friendly(error));
    on ? state.following.delete(userId) : state.following.add(userId);
    paint(); renderAside();
  });
  return b;
}

function postCard(p, { small = false, open = false, onDeleted } = {}) {
  const mine = p.author_id === me.id;

  const like = h('button', { type: 'button' });
  const paintLike = () => { like.textContent = (p.liked ? '♥ ' : '♡ ') + p.like_count; like.className = p.liked ? 'liked' : ''; like.setAttribute('aria-pressed', String(!!p.liked)); like.title = p.liked ? 'Unlike' : 'Like'; };
  paintLike();
  like.addEventListener('click', async () => {
    like.disabled = true;
    const was = p.liked;
    p.liked = !was; p.like_count += was ? -1 : 1; paintLike();
    const { error } = was
      ? await sb.from('likes').delete().eq('post_id', p.id).eq('user_id', me.id)
      : await sb.from('likes').insert({ post_id: p.id });
    if (error) { p.liked = was; p.like_count += was ? 1 : -1; paintLike(); toast(friendly(error)); }
    like.disabled = false;
  });

  const card = h('article', { class: small ? 'reply' : 'post' });
  let confirming = false;
  const del = mine ? h('button', { type: 'button', class: 'del' }, 'Delete') : null;
  del?.addEventListener('click', async () => {
    if (!confirming) { confirming = true; del.textContent = 'Confirm delete'; del.className = 'confirm'; setTimeout(() => { confirming = false; del.textContent = 'Delete'; del.className = 'del'; }, 4000); return; }
    del.disabled = true;
    const { error } = await sb.from('posts').delete().eq('id', p.id);
    if (error) { del.disabled = false; return toast(friendly(error)); }
    toast('Post deleted'); card.remove(); onDeleted?.();
    if (!p.reply_to) loadCounts().then(renderFields);
    renderAside();
  });

  // Replies open under the post
  const thread = h('div', {});
  const replyBtn = small ? null : h('button', { type: 'button', 'aria-expanded': 'false' });
  const paintReply = () => { replyBtn.textContent = '↩ Reply' + (p.reply_count ? ' · ' + p.reply_count : ''); };
  if (replyBtn) {
    paintReply();
    replyBtn.addEventListener('click', () => (thread.childElementCount ? closeThread() : openThread(true)));
  }
  function closeThread() { thread.replaceChildren(); replyBtn.setAttribute('aria-expanded', 'false'); }
  async function openThread(focus) {
    replyBtn.setAttribute('aria-expanded', 'true');
    const list = h('div', { class: 'replies' });
    const box = replyBox(p, async () => { p.reply_count++; paintReply(); await loadReplies(); });
    thread.replaceChildren(list, h('div', { style: 'margin-top:10px' }, box));
    async function loadReplies() {
      const { data, error } = await sb.from('post_view').select('*').eq('reply_to', p.id).order('id', { ascending: true }).limit(200);
      if (error) return list.replaceChildren(h('p', { class: 'err' }, friendly(error)));
      list.hidden = !data.length;
      list.replaceChildren(...data.map((r) => postCard(r, { small: true, onDeleted: () => { p.reply_count--; paintReply(); } })));
    }
    await loadReplies();
    if (focus) box.querySelector('textarea').focus();
  }
  if (open && !small) setTimeout(() => openThread(false));

  const fieldChip = !small && p.field && h('button', { type: 'button', class: 'chip', title: 'Show posts in ' + p.field, onclick: () => { state.field = p.field; location.hash === '#/' ? route() : (location.hash = '#/'); } }, p.field);

  card.append(
    avatar(p.display_name, small ? 'sm' : ''),
    h('div', { style: 'min-width:0' },
      h('div', { class: 'who' },
        h('a', { class: 'name', href: `#/u/${p.handle}` }, p.display_name),
        p.orcid && h('span', { class: 'ver', title: 'ORCID ' + p.orcid }, '✓'),
        p.lab_name ? labTagButton(p.lab_id, p.lab_name, p.affiliation) : p.affiliation && h('span', { class: 'meta' }, p.affiliation),
        !small && !mine && !state.following.has(p.author_id) && followButton(p.author_id),
        h('a', { class: 'meta', href: `#/p/${p.id}`, title: new Date(p.created_at).toLocaleString() }, '· ' + ago(p.created_at)),
        fieldChip),
      h('p', { class: 'text' }, richText(p.body)),
      gallery(p.figures),
      p.doi && paperCard(p.doi, p.paper, p.license, !!(p.figures && p.figures.length)),
      h('div', { class: 'acts' }, replyBtn, like, del),
      thread),
  );
  return card;
}

/** Posts in one panel, newest first, with "Load more". */
function postList(makeQuery, empty) {
  const panel = h('section', { class: 'panel' });
  const more = h('button', { type: 'button', class: 'btn ghost sm' }, 'Load more');
  const wrap = h('div', { style: 'display:flex;flex-direction:column;gap:10px' }, panel, h('div', { class: 'more' }, more));
  more.hidden = true;
  let lastId = null;
  async function load() {
    more.disabled = true;
    const { data, error } = await makeQuery(lastId).limit(PAGE);
    more.disabled = false;
    if (error) { panel.className = 'panel notice'; panel.replaceChildren(friendly(error)); return; }
    if (!lastId && !data.length) { wrap.replaceChildren(empty); return; }
    data.forEach((p) => panel.append(postCard(p)));
    if (data.length) lastId = data[data.length - 1].id;
    more.hidden = data.length < PAGE;
  }
  more.addEventListener('click', load);
  load();
  return wrap;
}

const emptyPanel = (title, text) => h('section', { class: 'panel empty' }, h('h2', {}, title), h('p', {}, text));

/* ------------------------------------------------------------------ */
/* Writing posts and replies                                           */

function composer({ onPosted } = {}) {
  const text = h('textarea', { id: 'compose', 'aria-label': 'New post', maxlength: '2000', placeholder: 'Share a finding, a paper, a question for the field…' });
  const count = h('span', { class: 'count' });
  const problem = h('p', { class: 'err', role: 'status', hidden: true });
  const field = h('select', { id: 'compose-field', 'aria-label': 'Field' },
    FIELDS.map((f) => h('option', { value: f, selected: f === (state.field || (FIELDS.includes(me.field) ? me.field : FIELDS[0])) }, f)));
  const postBtn = h('button', { type: 'button', class: 'btn' }, 'Post');

  // Paper and its figures
  let found = null; let picked = [];
  const doiInput = h('input', { type: 'text', placeholder: '10.3389/fneur.2025.001 or a doi.org link', 'aria-label': 'DOI of the paper', autocomplete: 'off' });
  const findBtn = h('button', { type: 'button', class: 'btn ghost sm' }, 'Find figures');
  const paperArea = h('div', {});
  const pickerArea = h('div', {});
  const paperBox = h('div', { class: 'paperbox', hidden: true },
    h('span', { class: 'hint' }, 'Figures can only come from the paper itself, and only if its license allows sharing.'),
    h('div', { class: 'row' }, doiInput, findBtn), paperArea, pickerArea);
  const addPaper = h('button', { type: 'button', class: 'addpaper' }, h('span', { 'aria-hidden': 'true' }, '⎘'), 'Add a paper');
  addPaper.addEventListener('click', () => {
    paperBox.hidden = !paperBox.hidden;
    addPaper.lastChild.textContent = paperBox.hidden ? 'Add a paper' : 'Remove paper';
    if (paperBox.hidden) clearPaper(); else doiInput.focus();
  });
  function clearPaper() { found = null; picked = []; doiInput.value = ''; paperArea.replaceChildren(); pickerArea.replaceChildren(); }

  function update() {
    const body = R.bareDois(text.value);
    const n = [...body.trim()].length;
    count.textContent = `${n} / ${R.POST_MAX}`;
    count.classList.toggle('over', n > R.POST_MAX);
    const linkIssue = !R.hasNoLinks(body);
    problem.hidden = !linkIssue;
    if (linkIssue) problem.textContent = R.postProblem(body);
  }
  text.addEventListener('input', update);
  update();

  function renderPicker() {
    if (!found?.figures.length) { pickerArea.replaceChildren(); return; }
    pickerArea.replaceChildren(
      h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' }, h('b', { style: 'font-size:13px' }, 'Pick up to 4 figures'), h('span', { class: 'hint' }, `${picked.length} of ${R.MAX_FIGURES}`)),
      h('div', { class: 'picker' }, found.figures.map((f) => h('button', {
        type: 'button', class: 'pick', 'aria-pressed': String(picked.includes(f.id)), title: f.caption,
        onclick: () => {
          if (picked.includes(f.id)) picked = picked.filter((x) => x !== f.id);
          else if (picked.length >= R.MAX_FIGURES) return toast('You can pick up to 4 figures.');
          else picked.push(f.id);
          renderPicker();
        },
      }, h('img', { src: figureSrc(f), alt: f.label, loading: 'lazy' }), h('b', {}, f.label), h('small', {}, f.title || f.caption)))),
    );
  }

  async function lookup() {
    const doi = R.normalizeDoi(doiInput.value);
    paperArea.replaceChildren(); pickerArea.replaceChildren(); found = null; picked = [];
    const say = (t) => paperArea.replaceChildren(h('p', { class: 'err' }, t));
    if (!doi) return say('That doesn’t look like a DOI. It starts with 10. followed by a slash.');
    if (!serviceReady()) return say('Figures aren’t available yet: the figure service address is missing from config.js.');
    findBtn.disabled = true; findBtn.textContent = 'Looking up…';
    let data;
    try {
      const res = await fetch(`${service()}/figures?doi=${encodeURIComponent(doi)}`);
      data = await res.json();
    } catch {
      data = { status: 'error', message: 'Couldn’t reach the figure service. Try again in a minute.' };
    }
    findBtn.disabled = false; findBtn.textContent = 'Find figures';
    if (!data.paper || !data.paper.title || data.status === 'not-found' || data.status === 'bad-request') return say(data.message || 'No paper with this DOI was found.');
    const pp = data.paper;
    found = {
      doi: R.normalizeDoi(data.doi || doi),
      paper: { title: String(pp.title).slice(0, 500), authors: String(pp.authors || '').slice(0, 600), journal: String(pp.journal || '').slice(0, 200), year: pp.year || null, pmcid: pp.pmcid || null },
      license: data.license ? { code: String(data.license.code || '').slice(0, 30), label: String(data.license.label || '').slice(0, 40) } : null,
      figures: data.status === 'ok' ? (data.figures || []).map(R.figureForStorage).filter((f) => f.id && f.label && f.credit && R.figureImageOk(f.source_image)) : [],
    };
    picked = found.figures.slice(0, 1).map((f) => f.id);
    paperArea.append(paperCard(found.doi, found.paper, found.license));
    if (data.status !== 'ok') paperArea.append(h('p', { class: 'hint', style: 'margin:6px 0 0' }, (data.message || 'Figures can’t be shared for this paper.') + ' You can still post about the paper.'));
    else if (!found.figures.length) paperArea.append(h('p', { class: 'hint', style: 'margin:6px 0 0' }, 'No figures could be used from this paper. You can still post about it.'));
    renderPicker();
  }
  findBtn.addEventListener('click', lookup);
  doiInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); lookup(); } });

  postBtn.addEventListener('click', async () => {
    const body = R.bareDois(text.value).trim();
    const issue = R.postProblem(body);
    const say = (t) => { problem.hidden = false; problem.textContent = t; };
    if (issue) return say(issue);
    if (doiInput.value.trim() && (!found || found.doi !== R.normalizeDoi(doiInput.value))) return say('Press “Find figures” to check the paper first, or remove it.');
    const row = { body, field: field.value };
    if (found) Object.assign(row, { doi: found.doi, paper: found.paper, license: found.license, figures: found.figures.filter((f) => picked.includes(f.id)) });
    postBtn.disabled = true;
    const { error } = await sb.from('posts').insert(row);
    postBtn.disabled = false;
    if (error) return say(friendly(error));
    text.value = ''; clearPaper(); paperBox.hidden = true; addPaper.lastChild.textContent = 'Add a paper';
    update(); toast('Posted');
    onPosted?.();
  });

  return h('section', { class: 'panel compose' }, avatar(me.display_name),
    h('div', { class: 'col' }, text, paperBox, problem,
      h('div', { class: 'row' }, addPaper, field, count, postBtn)));
}

function replyBox(parent, onPosted) {
  const text = h('textarea', { 'aria-label': 'Reply', maxlength: '2000', placeholder: 'Reply to ' + parent.display_name + '. DOIs like 10.1038/xyz become links.' });
  const problem = h('p', { class: 'err', role: 'status', hidden: true });
  const send = h('button', { type: 'button', class: 'btn sm' }, 'Reply');
  text.addEventListener('input', () => { const b = R.bareDois(text.value); problem.hidden = R.hasNoLinks(b); if (!problem.hidden) problem.textContent = R.postProblem(b); });
  send.addEventListener('click', async () => {
    const body = R.bareDois(text.value).trim();
    const issue = R.postProblem(body);
    if (issue) { problem.hidden = false; problem.textContent = issue; return; }
    send.disabled = true;
    const { error } = await sb.from('posts').insert({ body, reply_to: parent.id, field: parent.field || null });
    send.disabled = false;
    if (error) { problem.hidden = false; problem.textContent = friendly(error); return; }
    text.value = ''; toast('Reply posted'); renderAside();
    onPosted?.();
  });
  return h('div', { class: 'replybox' }, text, problem, h('div', { class: 'row' }, send));
}

/* ------------------------------------------------------------------ */
/* Pages                                                               */

const isFeed = () => { const p = (location.hash || '#/').replace(/^#/, ''); return p === '/' || p === ''; };

function feedPage() {
  const following = state.tab === 'following';
  const title = state.field ? (following ? 'Following · ' + state.field : state.field) : (following ? 'Following' : 'Latest from the network');
  const tabs = h('div', { class: 'tabs', role: 'group', 'aria-label': 'Feed' },
    h('button', { type: 'button', 'aria-pressed': String(!following), onclick: () => { state.tab = 'everyone'; feedPage(); } }, 'Everyone'),
    h('button', { type: 'button', 'aria-pressed': String(following), onclick: () => { state.tab = 'following'; feedPage(); } }, 'Following'));
  const listHolder = h('div', {});
  const refresh = () => { loadCounts().then(renderFields); renderAside(); feedPage(); };
  $main.replaceChildren(
    composer({ onPosted: refresh }),
    h('div', { class: 'feedhead' }, h('h1', {}, title),
      state.field && h('button', { type: 'button', class: 'clear', onclick: () => { state.field = null; route(); } }, 'Show all'),
      tabs),
    listHolder);
  renderFields();

  const ids = following ? [me.id, ...state.following] : null;
  const empty = following && state.following.size === 0
    ? emptyPanel('You’re not following anyone yet', 'Switch to Everyone and tap Follow next to colleagues whose work you want to see here.')
    : state.field ? emptyPanel('Nothing here yet', 'Be the first to post in ' + state.field + '.')
      : emptyPanel('The first post is yours', 'Share a recent paper, a dataset, or a question you’d ask at a conference coffee break.');
  listHolder.replaceChildren(postList((before) => {
    let q = sb.from('post_view').select('*').is('reply_to', null).order('id', { ascending: false });
    if (ids) q = q.in('author_id', ids);
    if (state.field) q = q.eq('field', state.field);
    if (before) q = q.lt('id', before);
    return q;
  }, empty));
}

async function postPage(id) {
  const back = h('button', { type: 'button', class: 'clear', onclick: () => (history.length > 1 ? history.back() : (location.hash = '#/')) }, 'Back');
  const holder = h('div', {}, h('div', { class: 'panel notice' }, 'Loading…'));
  $main.replaceChildren(h('div', { class: 'feedhead' }, h('h1', {}, 'Post'), back), holder);
  renderFields();
  const { data: p, error } = await sb.from('post_view').select('*').eq('id', id).maybeSingle();
  if (error) return holder.replaceChildren(h('div', { class: 'panel notice' }, friendly(error)));
  if (!p) return holder.replaceChildren(emptyPanel('This post isn’t available', 'It may have been deleted.'));
  holder.replaceChildren(
    p.reply_to ? h('p', { class: 'meta', style: 'margin:0 2px 8px' }, 'This is a reply. ', h('a', { href: `#/p/${p.reply_to}` }, 'See the original post')) : null,
    h('section', { class: 'panel' }, postCard(p, { open: true, onDeleted: () => { location.hash = '#/'; } })));
}

async function profilePage(handle) {
  const holder = h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, h('div', { class: 'panel notice' }, 'Loading…'));
  $main.replaceChildren(holder);
  renderFields();
  const { data: pr, error } = await sb.from('profiles').select('*').eq('handle', String(handle).toLowerCase()).maybeSingle();
  if (error) return holder.replaceChildren(h('div', { class: 'panel notice' }, friendly(error)));
  if (!pr) return holder.replaceChildren(emptyPanel('No member with this handle', 'Check the spelling, or find colleagues in the Everyone feed.'));
  const isMe = pr.id === me.id;
  const followers = h('b', {}, '…'); const following = h('b', {}, '…');
  Promise.all([countRows('follows', 'followee_id', pr.id), countRows('follows', 'follower_id', pr.id)]).then(([a, b]) => { followers.textContent = a; following.textContent = b; });
  const labTags = h('div', { class: 'row', style: 'gap:6px;margin-top:8px' });
  (async () => {
    const [ownRes, memRes] = await Promise.all([
      sb.from('labs').select('id,name').eq('pi_id', pr.id).eq('status', 'approved'),
      sb.from('lab_members').select('lab_id,role').eq('user_id', pr.id).eq('status', 'active'),
    ]);
    const mem = memRes.data || [];
    const names = {};
    if (mem.length) { const { data } = await sb.from('labs').select('id,name').in('id', mem.map((m) => m.lab_id)).eq('status', 'approved'); for (const l of data || []) names[l.id] = l.name; }
    labTags.replaceChildren(
      ...(ownRes.data || []).map((l) => labTagButton(l.id, l.name + ' · PI')),
      ...mem.filter((m) => names[m.lab_id]).map((m) => labTagButton(m.lab_id, names[m.lab_id] + ' · ' + roleLabel(m.role))));
    labTags.hidden = !labTags.childElementCount;
  })();
  const fb = followButton(pr.id);
  fb?.addEventListener('click', () => setTimeout(() => countRows('follows', 'followee_id', pr.id).then((n) => { followers.textContent = n; }), 300));
  holder.replaceChildren(
    h('section', { class: 'panel prof' },
      h('div', { class: 'top-row' }, avatar(pr.display_name, 'lg'),
        h('div', { style: 'flex:1;min-width:0' }, h('h2', {}, pr.display_name),
          h('div', { class: 'meta' }, '@' + pr.handle, pr.orcid && h('span', { class: 'ver', style: 'margin-left:8px' }, '✓ ORCID ' + pr.orcid))),
        isMe ? h('a', { class: 'btn ghost sm', href: '#/settings' }, 'Edit profile') : fb),
      (pr.affiliation || pr.field) && h('p', { class: 'meta', style: 'margin:6px 0 0' }, [pr.affiliation, pr.field].filter(Boolean).join(' · ')),
      labTags,
      pr.bio && h('p', { class: 'bio' }, richText(pr.bio)),
      h('div', { class: 'stats' }, h('span', {}, followers, ' followers'), h('span', {}, following, ' following'))),
    h('div', { class: 'feedhead' }, h('h1', {}, isMe ? 'Your posts' : 'Posts'), h('a', { class: 'clear', href: '#/' }, 'Back to feed')),
    postList((before) => {
      let q = sb.from('post_view').select('*').eq('author_id', pr.id).is('reply_to', null).order('id', { ascending: false });
      if (before) q = q.lt('id', before);
      return q;
    }, emptyPanel(isMe ? 'You haven’t posted yet' : 'No posts yet', isMe ? 'Your posts will appear here.' : 'Posts by this member will appear here.')),
  );
}

function profileForm({ first = false } = {}) {
  const v = me || {};
  const err = h('p', { class: 'err', role: 'alert' });
  const inp = (id, ph, val, max) => h('input', { type: 'text', id, placeholder: ph, value: val || '', maxlength: String(max), autocomplete: 'off' });
  const handle = inp('pf-handle', 'alexvato', v.handle, 20);
  const name = inp('pf-name', 'Alessandro Vato', v.display_name, 60);
  const orcid = inp('pf-orcid', '0000-0002-1825-0097', v.orcid, 37);
  const aff = inp('pf-aff', 'e.g. Catholic University of America', v.affiliation, 120);
  const field = h('select', { id: 'pf-field' }, FIELDS.map((f) => h('option', { value: f, selected: (v.field || FIELDS[1]) === f }, f)));
  const bio = h('textarea', { id: 'pf-bio', maxlength: '300', placeholder: 'What you work on. No links; DOIs are fine.' }, v.bio || '');
  const live = h('span', { class: 'hint' }, 'Optional. The last character is a check digit, so typos are caught here.');
  orcid.addEventListener('input', () => {
    const ok = !orcid.value.trim() || orcidValid(orcid.value);
    live.className = orcid.value.trim() && ok ? 'ok' : 'hint';
    live.textContent = !orcid.value.trim() ? 'Optional. The last character is a check digit, so typos are caught here.' : ok ? 'Valid ORCID iD' : 'Not a valid ORCID iD yet';
  });

  const form = h('form', {},
    h('label', { for: 'pf-handle' }, 'Handle', handle, h('span', { class: 'hint' }, 'How people find you, e.g. @alexvato. 3–20 lowercase letters, numbers or underscores.')),
    h('label', { for: 'pf-name' }, 'Name', name),
    h('label', { for: 'pf-orcid' }, 'ORCID iD', orcid, live),
    h('label', { for: 'pf-aff' }, 'Affiliation', aff),
    h('label', { for: 'pf-field' }, 'Main field', field),
    h('label', { for: 'pf-bio' }, 'About', bio),
    err,
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, first ? 'Join Sidera' : 'Save profile'),
      !first && h('a', { class: 'btn ghost', href: `#/u/${v.handle}` }, 'Cancel')));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const row = {
      handle: handle.value.trim().toLowerCase().replace(/^@/, ''),
      display_name: name.value.trim(),
      orcid: orcid.value.trim() ? orcidValid(orcid.value) : null,
      affiliation: aff.value.trim() || null,
      field: field.value,
      bio: bio.value.trim() || null,
    };
    if (!/^[a-z0-9_]{3,20}$/.test(row.handle)) { err.textContent = 'Handles use 3–20 lowercase letters, numbers or underscores.'; return; }
    if (!row.display_name) { err.textContent = 'Add your name.'; return; }
    if (orcid.value.trim() && !row.orcid) { err.textContent = 'That ORCID iD isn’t valid. Check the format 0000-0000-0000-0000 and the last digit.'; return; }
    if (![row.display_name, row.affiliation, row.bio].every(R.hasNoLinks)) { err.textContent = 'Links aren’t allowed in profiles. DOIs are fine.'; return; }
    const btn = form.querySelector('.btn'); btn.disabled = true;
    const { data, error } = first
      ? await sb.from('profiles').insert({ id: session.user.id, ...row }).select().single()
      : await sb.from('profiles').update(row).eq('id', me.id).select().single();
    btn.disabled = false;
    if (error) { err.textContent = friendly(error); return; }
    me = data;
    toast(first ? 'Welcome to Sidera' : 'Profile saved');
    if (first) { await Promise.all([loadFollowing(), loadCounts(), loadLabState()]); location.hash = '#/'; route(); }
    else location.hash = `#/u/${me.handle}`;
  });

  $main.replaceChildren(h('section', { class: 'panel onboard' },
    h('h2', {}, first ? 'Welcome to Sidera' : 'Edit your profile'),
    first && h('p', { class: 'slogan' }, SLOGAN),
    h('p', { class: 'hint', style: 'margin:0' }, first ? 'Set up your profile. Colleagues see it next to every post.' : 'Changes show next to all your posts.'),
    form));
  renderFields();
}

function signInPage(notice) {
  const email = h('input', { type: 'email', autocomplete: 'email', placeholder: 'you@university.edu', 'aria-label': 'Email address' });
  const send = h('button', { type: 'submit', class: 'btn' }, 'Email me a sign-in link');
  const msg = h('p', { class: notice ? 'err' : 'hint', role: 'status' }, notice || 'Sidera is invite-only. Use the email address your invitation was sent to.');
  const form = h('form', { class: 'row' }, email, send);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const address = email.value.trim();
    if (!address) return;
    send.disabled = true;
    const { error } = await sb.auth.signInWithOtp({ email: address, options: { shouldCreateUser: false, emailRedirectTo: location.origin + location.pathname } });
    send.disabled = false;
    msg.className = error ? 'err' : 'ok';
    if (!error) msg.textContent = 'Check your email for a sign-in link. You can close this tab.';
    else if (/signups? not allowed|not found|user not found/i.test(error.message)) msg.textContent = 'This email hasn’t been invited to Sidera yet. Ask a member to invite you.';
    else if (/rate limit/i.test(error.message)) msg.textContent = 'Too many sign-in emails were sent. Wait a few minutes and try again.';
    else msg.textContent = friendly(error);
  });
  $main.replaceChildren(h('section', { class: 'panel onboard' },
    h('h2', {}, 'A social network for scientists'),
    h('p', { class: 'slogan' }, SLOGAN),
    h('label', { for: 'signin-email', style: 'display:block;font-size:13px;font-weight:500;margin:14px 0 6px' }, 'Sign in with your email'),
    form, h('div', { style: 'margin-top:10px' }, msg)));
  email.id = 'signin-email';
}

/* ------------------------------------------------------------------ */
/* Labs                                                                */

const ROLES = ['PI', 'Co-PI', 'Postdoc', 'PhD student', 'Master’s student', 'Undergraduate', 'Research staff', 'Alumni'];
const MEMBER_ROLES = ['Co-PI', 'Postdoc', 'PhD student', 'Master\'s student', 'Undergraduate', 'Research staff', 'Alumni'];
const roleLabel = (r) => r.replace("'", '’');
const roleRank = (r) => ROLES.indexOf(roleLabel(r));

/** My own lab, my memberships/invitations/requests, admin status. */
async function loadLabState() {
  const [own, rows, admin] = await Promise.all([
    sb.from('labs').select('*').eq('pi_id', me.id).maybeSingle(),
    sb.from('lab_members').select('*').eq('user_id', me.id),
    sb.from('admins').select('user_id').eq('user_id', me.id).maybeSingle(),
  ]);
  const L = { own: own.data || null, rows: rows.data || [], isAdmin: !!admin.data, byId: {}, pending: 0 };
  const ids = L.rows.map((r) => r.lab_id);
  if (ids.length) {
    const { data } = await sb.from('labs').select('*').in('id', ids);
    for (const l of data || []) L.byId[l.id] = l;
  }
  if (L.own) L.byId[L.own.id] = L.own;
  if (L.isAdmin) {
    const { count } = await sb.from('labs').select('*', { count: 'exact', head: true }).eq('status', 'pending');
    L.pending = count ?? 0;
  }
  state.labs = L;
}

const labMeta = (l) => [l.institution, l.department].filter(Boolean).join(' · ');
const fieldChips = (l) => ((l.fields || []).length ? h('div', { class: 'fchips' }, l.fields.map((f) => h('span', {}, f))) : null);
function statusBadge(l) {
  return l.status === 'approved' ? h('span', { class: 'ver' }, '✓ Verified lab')
    : l.status === 'declined' ? h('span', { class: 'badge declined' }, 'Not approved')
      : h('span', { class: 'badge pending' }, 'Awaiting approval');
}
function roleSelect(id, value) {
  return h('select', { id, 'aria-label': 'Role' }, MEMBER_ROLES.map((r) => h('option', { value: r, selected: r === value }, roleLabel(r))));
}
const labTagButton = (id, text, title) => h('a', { class: 'labtag', href: `#/lab/${id}`, title: title || '' }, text);

async function labAction(promise, okText) {
  const { error } = await promise;
  if (error) { toast(friendly(error)); return false; }
  if (okText) toast(okText);
  await loadLabState(); renderAside();
  return true;
}
async function setMainLab(labId) {
  const { data, error } = await sb.from('profiles').update({ main_lab_id: labId }).eq('id', me.id).select().single();
  if (!error && data) me = data;
}

function labCard() {
  const L = state.labs;
  if (!L) return null;
  const items = [];
  if (L.own) {
    items.push(h('li', {}, h('a', { class: 'nm', href: `#/lab/${L.own.id}` }, L.own.name),
      h('span', { class: 'meta' }, L.own.status === 'approved' ? 'PI' + (me.main_lab_id === L.own.id ? ' · main lab' : '') : L.own.status === 'declined' ? 'Your lab · not approved' : 'Your lab · awaiting approval')));
  }
  for (const r of L.rows.filter((x) => x.status === 'active')) {
    const l = L.byId[r.lab_id]; if (!l) continue;
    items.push(h('li', {}, h('a', { class: 'nm', href: `#/lab/${l.id}` }, l.name), h('span', { class: 'meta' }, roleLabel(r.role) + (me.main_lab_id === l.id ? ' · main lab' : ''))));
  }
  for (const r of L.rows.filter((x) => x.status === 'invited')) {
    const l = L.byId[r.lab_id]; if (!l) continue;
    items.push(h('li', { class: 'invite' },
      h('span', {}, h('a', { class: 'nm', href: `#/lab/${l.id}` }, l.name), ' invited you as ', roleLabel(r.role)),
      h('div', { class: 'row', style: 'margin-top:6px' },
        h('button', { type: 'button', class: 'btn sm', onclick: () => acceptInvite(l.id) }, 'Accept'),
        h('button', { type: 'button', class: 'btn ghost sm', onclick: () => leaveLab(l.id, 'Invitation declined') }, 'Decline'))));
  }
  return h('div', { class: 'panel card labcard' }, h('h3', {}, 'Labs'),
    items.length ? h('ul', {}, items) : h('p', { class: 'hint', style: 'margin:4px 0 0' }, 'Join your lab, or find labs in your field.'),
    h('div', { class: 'row' },
      h('a', { class: 'btn ghost sm', href: '#/labs' }, 'Browse labs'),
      !L.own && h('a', { class: 'btn ghost sm', href: '#/lab/new' }, 'Create a lab'),
      L.isAdmin && h('a', { class: 'btn ghost sm', href: '#/approvals' }, 'Approvals · ' + L.pending)));
}

async function acceptInvite(labId) {
  const ok = await labAction(sb.from('lab_members').update({ status: 'active' }).eq('lab_id', labId).eq('user_id', me.id), 'Welcome to the lab');
  if (ok && !me.main_lab_id) { await setMainLab(labId); renderAside(); }
  if (ok && location.hash.startsWith('#/lab/')) route();
}
async function leaveLab(labId, okText) {
  const ok = await labAction(sb.from('lab_members').delete().eq('lab_id', labId).eq('user_id', me.id), okText);
  if (ok && me.main_lab_id === labId) { await setMainLab(null); renderAside(); }
  if (ok && location.hash.startsWith('#/lab/')) route();
}

async function labsDirectory() {
  const holder = h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, h('div', { class: 'panel notice' }, 'Loading…'));
  $main.replaceChildren(h('div', { class: 'feedhead' }, h('h1', {}, 'Labs'), h('a', { class: 'clear', href: '#/' }, 'Back to feed')), holder);
  renderFields();
  const { data: labs, error } = await sb.from('labs').select('*').eq('status', 'approved').order('name', { ascending: true }).limit(500);
  if (error) return holder.replaceChildren(h('div', { class: 'panel notice' }, friendly(error)));
  if (!labs.length) return holder.replaceChildren(emptyPanel('No labs yet', 'PIs can create a lab page from the Labs card. Each new lab is checked before it appears here.'));
  const ids = labs.map((l) => l.id);
  const [{ data: members }, { data: pis }] = await Promise.all([
    sb.from('lab_members').select('lab_id,role').in('lab_id', ids).eq('status', 'active'),
    sb.from('profiles').select('id,display_name').in('id', labs.map((l) => l.pi_id)),
  ]);
  const nameOf = Object.fromEntries((pis || []).map((p) => [p.id, p.display_name]));
  holder.replaceChildren(h('section', { class: 'panel rowlist' }, labs.map((l) => {
    const n = 1 + (members || []).filter((m) => m.lab_id === l.id && m.role !== 'Alumni').length;
    return h('div', { class: 'item' }, h('div', { class: 'info' },
      h('a', { class: 'nm', href: `#/lab/${l.id}` }, l.name),
      h('div', { class: 'meta' }, [labMeta(l), nameOf[l.pi_id] && 'PI ' + nameOf[l.pi_id], n + (n === 1 ? ' member' : ' members')].filter(Boolean).join(' · ')),
      fieldChips(l)));
  })));
}

function personRow(p, meta, ctl) {
  return h('div', { class: 'item' }, avatar(p?.display_name),
    h('div', { class: 'info' }, h('a', { class: 'nm', href: `#/u/${p?.handle}` }, p?.display_name || 'Member'),
      h('div', { class: 'meta' }, [meta, p?.affiliation].filter(Boolean).join(' · '))),
    ctl && h('div', { class: 'ctl' }, ctl));
}

async function labPage(id) {
  const back = h('a', { class: 'clear', href: '#/labs' }, 'All labs');
  const holder = h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, h('div', { class: 'panel notice' }, 'Loading…'));
  $main.replaceChildren(h('div', { class: 'feedhead' }, h('h1', {}, 'Lab'), back), holder);
  renderFields();
  const { data: lab, error } = await sb.from('labs').select('*').eq('id', id).maybeSingle();
  if (error) return holder.replaceChildren(h('div', { class: 'panel notice' }, friendly(error)));
  if (!lab) return holder.replaceChildren(emptyPanel('This lab isn’t available', 'It may have been removed, or it’s still waiting for approval.'));
  const { data: rows } = await sb.from('lab_members').select('*').eq('lab_id', id);
  const ids = [lab.pi_id, ...(rows || []).map((r) => r.user_id)];
  const { data: people } = await sb.from('profiles').select('id,handle,display_name,affiliation,field').in('id', ids);
  const P = Object.fromEntries((people || []).map((p) => [p.id, p]));
  const isPI = lab.pi_id === me.id;
  const approved = lab.status === 'approved';
  const mine = (rows || []).find((r) => r.user_id === me.id);
  const active = (rows || []).filter((r) => r.status === 'active');
  const current = active.filter((r) => r.role !== 'Alumni').sort((a, b) => roleRank(a.role) - roleRank(b.role));
  const alumni = active.filter((r) => r.role === 'Alumni');
  const reload = () => route();

  let act = null;
  if (isPI) act = [h('a', { class: 'btn ghost sm', href: '#/lab/edit' }, lab.status === 'declined' ? 'Edit and submit again' : 'Edit lab')];
  else if (mine?.status === 'active') {
    let confirming = false;
    const leave = h('button', { type: 'button', class: 'btn ghost sm' }, 'Leave lab');
    leave.addEventListener('click', () => { if (!confirming) { confirming = true; leave.textContent = 'Confirm leaving'; leave.className = 'btn danger sm'; return; } leaveLab(lab.id, 'You left the lab'); });
    act = [h('span', { class: 'chip', style: 'cursor:default' }, 'Your role: ' + roleLabel(mine.role)),
      me.main_lab_id === lab.id ? h('span', { class: 'meta' }, 'Shown next to your name')
        : h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { await setMainLab(lab.id); toast('This lab now shows next to your name'); renderAside(); reload(); } }, 'Show next to my name'),
      leave];
  } else if (mine?.status === 'invited') {
    act = [h('span', { class: 'meta' }, 'You’re invited as ' + roleLabel(mine.role) + '.'),
      h('button', { type: 'button', class: 'btn sm', onclick: () => acceptInvite(lab.id) }, 'Accept'),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => leaveLab(lab.id, 'Invitation declined') }, 'Decline')];
  } else if (mine?.status === 'requested') {
    act = [h('span', { class: 'meta' }, 'Request sent as ' + roleLabel(mine.role) + '. Waiting for the PI.'),
      h('button', { type: 'button', class: 'btn ghost sm', onclick: () => leaveLab(lab.id, 'Request cancelled') }, 'Cancel request')];
  } else if (approved) {
    const sel = roleSelect('join-role', 'PhD student');
    act = [h('label', { class: 'meta', for: 'join-role' }, 'Your role'), sel,
      h('button', { type: 'button', class: 'btn sm', onclick: async () => { if (await labAction(sb.from('lab_members').insert({ lab_id: lab.id, user_id: me.id, role: sel.value, status: 'requested' }), 'Request sent to the PI')) reload(); } }, 'Request to join')];
  }

  const out = [h('section', { class: 'panel prof labhead' },
    h('div', { class: 'row', style: 'margin-top:0;justify-content:space-between' }, h('h2', {}, lab.name), statusBadge(lab)),
    h('p', { class: 'meta', style: 'margin:2px 0 0' }, labMeta(lab)),
    fieldChips(lab),
    lab.description && h('p', { class: 'desc' }, richText(lab.description)),
    h('p', { class: 'meta', style: 'margin:8px 0 0' }, (current.length + 1) + (current.length ? ' members' : ' member') + (alumni.length ? ' · ' + alumni.length + ' former' : '')),
    act && h('div', { class: 'row' }, act))];

  if (!approved && (isPI || state.labs?.isAdmin)) {
    out.push(h('section', { class: 'panel notice' }, lab.status === 'declined'
      ? 'This lab wasn’t approved' + (lab.review_note ? ': ' + lab.review_note : '.') + ' Edit the details and submit again.'
      : 'Sidera checks every new lab before it goes live. Until then, only you and the administrators can see this page, and you can’t invite members yet.'));
  }

  const memberRow = (r) => {
    let ctl = null;
    if (isPI) {
      const sel = roleSelect('role-' + r.user_id, r.role);
      sel.addEventListener('change', async () => { if (await labAction(sb.from('lab_members').update({ role: sel.value }).eq('lab_id', lab.id).eq('user_id', r.user_id), 'Role updated')) reload(); });
      let confirming = false;
      const rm = h('button', { type: 'button', class: 'btn ghost sm' }, 'Remove');
      rm.addEventListener('click', async () => {
        if (!confirming) { confirming = true; rm.textContent = 'Confirm remove'; rm.className = 'btn danger sm'; return; }
        if (await labAction(sb.from('lab_members').delete().eq('lab_id', lab.id).eq('user_id', r.user_id), 'Member removed')) reload();
      });
      ctl = [sel, rm];
    }
    return personRow(P[r.user_id], roleLabel(r.role), ctl);
  };
  out.push(h('p', { class: 'section-title' }, 'Members'),
    h('section', { class: 'panel rowlist' }, personRow(P[lab.pi_id], 'PI'), current.map(memberRow)));
  if (alumni.length) out.push(h('p', { class: 'section-title' }, 'Former members'), h('section', { class: 'panel rowlist' }, alumni.map(memberRow)));

  if (isPI && approved) {
    const reqs = (rows || []).filter((r) => r.status === 'requested');
    if (reqs.length) {
      out.push(h('p', { class: 'section-title' }, 'Requests to join · ' + reqs.length), h('section', { class: 'panel rowlist' }, reqs.map((r) => {
        const sel = roleSelect('req-role-' + r.user_id, r.role);
        return personRow(P[r.user_id], 'Asked to join as ' + roleLabel(r.role), [sel,
          h('button', { type: 'button', class: 'btn sm', onclick: async () => { if (await labAction(sb.from('lab_members').update({ status: 'active', role: sel.value }).eq('lab_id', lab.id).eq('user_id', r.user_id), 'Request approved')) reload(); } }, 'Approve'),
          h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { if (await labAction(sb.from('lab_members').delete().eq('lab_id', lab.id).eq('user_id', r.user_id), 'Request declined')) reload(); } }, 'Decline')]);
      })));
    }
    const sent = (rows || []).filter((r) => r.status === 'invited');
    if (sent.length) {
      out.push(h('p', { class: 'section-title' }, 'Invitations sent'), h('section', { class: 'panel rowlist' }, sent.map((r) => personRow(P[r.user_id], roleLabel(r.role) + ' · waiting',
        [h('button', { type: 'button', class: 'btn ghost sm', onclick: async () => { if (await labAction(sb.from('lab_members').delete().eq('lab_id', lab.id).eq('user_id', r.user_id), 'Invitation cancelled')) reload(); } }, 'Cancel invitation')]))));
    }
    out.push(h('p', { class: 'section-title' }, 'Invite a member'), inviter(lab, new Set(ids), reload));
  }

  const authorIds = [lab.pi_id, ...current.map((r) => r.user_id)];
  out.push(h('p', { class: 'section-title' }, 'Posts from the lab'),
    postList((before) => {
      let q = sb.from('post_view').select('*').in('author_id', authorIds).is('reply_to', null).order('id', { ascending: false });
      if (before) q = q.lt('id', before);
      return q;
    }, emptyPanel('No posts yet', 'Posts by current lab members appear here.')));
  holder.replaceChildren(...out);
}

function inviter(lab, taken, reload) {
  const q = h('input', { type: 'text', id: 'invite-q', placeholder: 'Search Sidera members by name or handle', 'aria-label': 'Search members to invite', autocomplete: 'off' });
  const out = h('div', { class: 'rowlist' });
  let everyone = null;
  async function refresh() {
    if (!everyone) {
      const { data } = await sb.from('profiles').select('id,handle,display_name,affiliation,field').order('display_name', { ascending: true }).limit(1000);
      everyone = data || [];
    }
    const t = q.value.trim().toLowerCase();
    const found = everyone.filter((p) => !taken.has(p.id) && (!t || p.display_name.toLowerCase().includes(t) || p.handle.includes(t.replace(/^@/, '')))).slice(0, 8);
    out.replaceChildren(...(found.length ? found.map((p) => {
      const sel = roleSelect('inv-role-' + p.id, 'PhD student');
      return personRow(p, p.field, [sel, h('button', { type: 'button', class: 'btn sm', onclick: async () => {
        if (await labAction(sb.from('lab_members').insert({ lab_id: lab.id, user_id: p.id, role: sel.value, status: 'invited' }), 'Invitation sent to ' + p.display_name)) reload();
      } }, 'Invite')]);
    }) : [h('p', { class: 'hint', style: 'margin:0;padding:4px 0' }, t ? 'No Sidera members match that name.' : 'Everyone on Sidera is already in your lab or invited.')]));
  }
  q.addEventListener('input', refresh);
  refresh();
  return h('div', { class: 'panel inviter' },
    h('p', { class: 'hint', style: 'margin:0' }, 'People need a Sidera profile before you can invite them. They’ll see the invitation in their Labs card and can accept or decline.'),
    q, out);
}

function labForm(existing) {
  const err = h('p', { class: 'err', role: 'alert' });
  const inp = (id, ph, val, max) => h('input', { type: 'text', id, placeholder: ph, value: val || '', maxlength: String(max) });
  const name = inp('lf-name', 'e.g. Neural Engineering Lab', existing?.name, 80);
  const inst = inp('lf-inst', 'University or institute', existing?.institution || me.affiliation, 120);
  const dept = inp('lf-dept', 'e.g. Biomedical Engineering', existing?.department, 120);
  const desc = h('textarea', { id: 'lf-desc', maxlength: '400', placeholder: 'What the lab studies, in two or three sentences. No links; DOIs are fine.' }, existing?.description || '');
  const chosen = new Set(existing?.fields || [me.field].filter((f) => FIELDS.includes(f)));
  const boxes = FIELDS.map((f) => {
    const c = h('input', { type: 'checkbox', value: f, checked: chosen.has(f) });
    c.addEventListener('change', () => { if (c.checked && boxes.filter((b) => b.checked).length > 3) { c.checked = false; err.textContent = 'Pick up to 3 fields.'; } else err.textContent = ''; });
    return c;
  });
  const resubmit = existing?.status === 'declined';
  const form = h('form', {},
    h('label', { for: 'lf-name' }, 'Lab name', name),
    h('label', { for: 'lf-inst' }, 'Institution', inst),
    h('label', { for: 'lf-dept' }, 'Department (optional)', dept),
    h('fieldset', { class: 'checks' }, h('legend', {}, 'Research fields (up to 3)'), FIELDS.map((f, i) => h('label', {}, boxes[i], f))),
    h('label', { for: 'lf-desc' }, 'Description', desc),
    err,
    h('div', { class: 'row' },
      h('button', { class: 'btn', type: 'submit' }, !existing ? 'Submit for approval' : resubmit ? 'Submit again' : 'Save lab'),
      h('a', { class: 'btn ghost', href: existing ? `#/lab/${existing.id}` : '#/' }, 'Cancel')));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const row = { name: name.value.trim(), institution: inst.value.trim(), department: dept.value.trim() || null, fields: boxes.filter((b) => b.checked).map((b) => b.value), description: desc.value.trim() || null };
    if (row.name.length < 2) { err.textContent = 'Give the lab a name.'; return; }
    if (row.institution.length < 2) { err.textContent = 'Add the institution the lab belongs to.'; return; }
    if (!row.fields.length) { err.textContent = 'Pick at least one research field.'; return; }
    if (![row.name, row.institution, row.department, row.description].every(R.hasNoLinks)) { err.textContent = 'Links aren’t allowed. DOIs are fine.'; return; }
    if (resubmit) row.status = 'pending';
    const btn = form.querySelector('.btn'); btn.disabled = true;
    const { data, error } = existing
      ? await sb.from('labs').update(row).eq('id', existing.id).select().single()
      : await sb.from('labs').insert(row).select().single();
    btn.disabled = false;
    if (error) { err.textContent = /lab_no_links/.test(error.message) ? 'Links aren’t allowed. DOIs are fine.' : /labs_pi_id_key|duplicate/.test(error.message) ? 'You already have a lab.' : friendly(error); return; }
    if (!existing && !me.main_lab_id) await setMainLab(data.id);
    toast(!existing ? 'Lab submitted for approval' : resubmit ? 'Lab submitted again' : 'Lab saved');
    await loadLabState(); renderAside();
    location.hash = `#/lab/${data.id}`;
  });
  $main.replaceChildren(h('section', { class: 'panel onboard' },
    h('h2', {}, existing ? 'Edit your lab' : 'Create a lab'),
    h('p', { class: 'hint', style: 'margin:0' }, existing ? (resubmit ? 'Fix what the reviewer asked for, then submit again.' : 'Changes show on the lab page right away.') : 'You’ll be the lab’s PI. Sidera checks every new lab before it goes live, usually against your faculty page.'),
    form));
  renderFields();
}

async function approvalsView() {
  const head = h('div', { class: 'feedhead' }, h('h1', {}, 'Lab approvals'), h('a', { class: 'clear', href: '#/' }, 'Back to feed'));
  const holder = h('div', { style: 'display:flex;flex-direction:column;gap:14px' }, h('div', { class: 'panel notice' }, 'Loading…'));
  $main.replaceChildren(head, holder);
  renderFields();
  if (!state.labs?.isAdmin) return holder.replaceChildren(emptyPanel('Administrators only', 'Only Sidera’s administrators can approve labs.'));
  const { data: labs, error } = await sb.from('labs').select('*').eq('status', 'pending').order('submitted_at', { ascending: true });
  if (error) return holder.replaceChildren(h('div', { class: 'panel notice' }, friendly(error)));
  if (!labs.length) return holder.replaceChildren(emptyPanel('Nothing to review', 'New lab requests appear here. Check each one against the PI’s faculty page before approving.'));
  const { data: pis } = await sb.from('profiles').select('*').in('id', labs.map((l) => l.pi_id));
  const P = Object.fromEntries((pis || []).map((p) => [p.id, p]));
  holder.replaceChildren(...labs.map((l) => {
    const pr = P[l.pi_id];
    const note = h('input', { type: 'text', id: 'ap-note-' + l.id, placeholder: 'Reason, shown to the PI if you decline (optional, no links)', maxlength: '300', style: 'width:100%' });
    const decide = async (status) => {
      const review_note = note.value.trim() || null;
      if (review_note && !R.hasNoLinks(review_note)) return toast('Links aren’t allowed in the note.');
      if (await labAction(sb.from('labs').update({ status, review_note }).eq('id', l.id), status === 'approved' ? 'Lab approved' : 'Lab declined')) route();
    };
    return h('section', { class: 'panel prof labhead' },
      h('div', { class: 'row', style: 'margin-top:0;justify-content:space-between' }, h('h2', {}, l.name), h('span', { class: 'meta' }, 'Submitted ' + ago(l.submitted_at))),
      h('p', { class: 'meta', style: 'margin:2px 0 0' }, labMeta(l)), fieldChips(l),
      l.description && h('p', { class: 'desc' }, richText(l.description)),
      h('dl', { class: 'kv' },
        h('dt', {}, 'PI'), h('dd', {}, pr ? h('a', { href: `#/u/${pr.handle}` }, pr.display_name + ' (@' + pr.handle + ')') : '—'),
        h('dt', {}, 'ORCID'), h('dd', { class: 'mono' }, pr?.orcid || 'not added'),
        h('dt', {}, 'Affiliation'), h('dd', {}, pr?.affiliation || '—')),
      h('div', { class: 'row' }, note),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn sm', onclick: () => decide('approved') }, 'Approve'),
        h('button', { type: 'button', class: 'btn danger sm', onclick: () => decide('declined') }, 'Decline')));
  }));
}

/* ------------------------------------------------------------------ */
/* Routing and start-up                                                */

async function signOut() { await sb.auth.signOut(); me = null; session = null; location.hash = '#/'; route(); }

async function route(notice) {
  renderTop();
  if (!session) { renderFields(); renderAside(); return signInPage(typeof notice === 'string' ? notice : ''); }
  if (!me) {
    const { data, error } = await sb.from('profiles').select('*').eq('id', session.user.id).maybeSingle();
    if (error) { $main.replaceChildren(h('div', { class: 'panel notice' }, friendly(error))); return; }
    me = data;
    if (me) await Promise.all([loadFollowing(), loadCounts(), loadLabState()]);
    renderTop();
  }
  renderAside();
  if (!me) return profileForm({ first: true });

  const path = (location.hash || '#/').replace(/^#/, '') || '/';
  let m;
  if (path === '/') return feedPage();
  if (path === '/settings') return profileForm();
  if (path === '/me') return profilePage(me.handle);
  if (path === '/labs') return labsDirectory();
  if (path === '/lab/new') return state.labs?.own ? (location.hash = `#/lab/${state.labs.own.id}`) : labForm(null);
  if (path === '/lab/edit') return state.labs?.own ? labForm(state.labs.own) : (location.hash = '#/lab/new');
  if (path === '/approvals') return approvalsView();
  if ((m = path.match(/^\/lab\/(\d+)$/))) return labPage(Number(m[1]));
  if ((m = path.match(/^\/p\/(\d+)$/))) return postPage(Number(m[1]));
  if ((m = path.match(/^\/u\/([a-z0-9_]{1,20})$/i))) return profilePage(m[1]);
  location.hash = '#/';
}

async function start() {
  if (!configured) {
    $aside.replaceChildren(rulesCard());
    $main.replaceChildren(h('div', { class: 'panel notice' }, 'Sidera isn’t connected yet. Fill in site/config.js with your Supabase address and key, then start it again. The README explains each step.'));
    return;
  }
  const firstHash = location.hash;
  sb = createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_KEY, {
    auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true },
  });
  const { data } = await sb.auth.getSession();
  session = data.session;

  // Sign-in and invitation links come back with tokens or an error in the address; tidy it up.
  let notice = '';
  if (/access_token=|error=|error_description=/.test(firstHash)) {
    const params = new URLSearchParams(firstHash.replace(/^#\/?/, ''));
    if (params.get('error_description')) notice = 'That sign-in link didn’t work (' + params.get('error_description').replace(/\+/g, ' ') + '). Ask for a new one below.';
    history.replaceState(null, '', location.pathname + location.search + '#/');
  }

  sb.auth.onAuthStateChange((event, s) => {
    const was = !!session;
    session = s;
    if (event === 'SIGNED_OUT' || (event === 'SIGNED_IN' && !was)) { me = null; setTimeout(route, 0); } // don't call Supabase inside this callback
  });
  window.addEventListener('hashchange', () => route());
  route(notice);
}

start();
