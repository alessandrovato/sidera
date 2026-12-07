-- =====================================================================
-- Sidera — database
-- Paste this whole file into Supabase: SQL Editor -> New query -> Run.
-- Safe to run once on a new project.
--
-- Rules the database enforces (the website checks them too, but the
-- database is what makes them hold no matter what):
--   * Only invited members can read or write anything.
--   * No links in posts or profiles. The only links Sidera ever shows
--     are DOIs, which the website turns into https://doi.org/ links.
--   * No uploaded pictures. A post can carry up to 4 figures, and only
--     figures from a published, open-access paper in Europe PMC, found
--     through the post's DOI.
--   * Members can change only their own profile, posts, likes, follows.
--   * At most 30 posts (including replies) per member per hour.
--   * Labs go live only after an administrator approves them; only a
--     lab's PI invites members and changes roles.
-- =====================================================================


-- ---------------------------------------------------------------------
-- 1. Rule checks
-- ---------------------------------------------------------------------

-- True when the text has no web links. DOIs written as 10.xxxx/yyyy are
-- fine; "doi.org/..." links are not (the website rewrites them to bare
-- DOIs before saving). Keep in step with site/rules.js.
create or replace function public.sidera_text_ok(t text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select t is null or not (
       t ~* '(https?|ftp)://'
    or t ~* '\mwww\.'
    or t ~* '[a-z0-9-]+\.(com|org|net|io|edu|gov|co|me|ly|info|xyz|app|dev|ai|us|uk|it|de|fr|es|eu|ca|au|tv|gg|link|site|online|news|page|to|gl|biz|science)(/|\M)'
  )
$$;

-- True when a post's figures are acceptable:
-- at most 4, only with a DOI, all from one Europe PMC paper, only the
-- expected fields, sensible lengths.
create or replace function public.sidera_figures_ok(figs jsonb, post_doi text)
returns boolean
language plpgsql
immutable
set search_path = ''
as $$
declare
  f jsonb;
  pmc text;
  first_pmc text;
begin
  if figs is null or jsonb_typeof(figs) <> 'array' then return false; end if;
  if jsonb_array_length(figs) = 0 then return true; end if;
  if post_doi is null or jsonb_array_length(figs) > 4 then return false; end if;

  for f in select value from jsonb_array_elements(figs) loop
    if jsonb_typeof(f) <> 'object' then return false; end if;
    if not (f ?& array['label', 'source_image', 'credit']) then return false; end if;
    if exists (
      select 1 from jsonb_object_keys(f) k
      where k not in ('id', 'label', 'title', 'caption', 'source_image', 'credit')
    ) then return false; end if;
    if jsonb_typeof(f -> 'source_image') <> 'string' then return false; end if;

    pmc := substring(f ->> 'source_image'
             from '^https://europepmc\.org/articles/(PMC[0-9]+)/bin/[A-Za-z0-9._-]+\.(jpe?g|png|gif)$');
    if pmc is null then return false; end if;
    if first_pmc is null then first_pmc := pmc;
    elsif pmc <> first_pmc then return false; end if;

    if length(coalesce(f ->> 'id', '')) > 40
       or length(f ->> 'label') > 40
       or length(coalesce(f ->> 'title', '')) > 400
       or length(coalesce(f ->> 'caption', '')) > 1200
       or length(f ->> 'credit') > 200 then
      return false;
    end if;
  end loop;
  return true;
end
$$;


-- ---------------------------------------------------------------------
-- 2. Tables
-- ---------------------------------------------------------------------

-- One profile per invited member. Created by the member the first time
-- they sign in.
create table public.profiles (
  id            uuid primary key references auth.users (id) on delete cascade,
  handle        text not null unique
                check (handle ~ '^[a-z0-9_]{3,20}$'),
  display_name  text not null
                check (char_length(display_name) between 1 and 60),
  affiliation   text check (char_length(affiliation) <= 120),
  field         text check (char_length(field) <= 60),
  orcid         text check (orcid ~ '^[0-9]{4}-[0-9]{4}-[0-9]{4}-[0-9]{3}[0-9X]$'),
  bio           text check (char_length(bio) <= 300),
  created_at    timestamptz not null default now(),
  constraint profile_no_links check (
    sidera_text_ok(display_name) and sidera_text_ok(affiliation)
    and sidera_text_ok(field) and sidera_text_ok(bio)
  )
);

-- Posts and replies. A reply has reply_to set. field = the topic tag shown in the Fields list.
create table public.posts (
  id          bigint generated always as identity primary key,
  author_id   uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  body        text not null check (char_length(btrim(body)) between 1 and 500),
  doi         text check (doi ~ '^10\.[0-9]{4,9}/\S+$' and doi = lower(doi) and char_length(doi) <= 200),
  paper       jsonb,   -- title, authors, journal, year, pmcid (from the figure service)
  license     jsonb,   -- code, label
  figures     jsonb not null default '[]'::jsonb,
  reply_to    bigint references public.posts (id) on delete cascade,
  created_at  timestamptz not null default now(),
  field       text check (field is null or field in ('Neuroscience','Brain-computer interfaces','Neuroengineering','Rehabilitation','Biomedical engineering','Machine learning','Signal processing','Clinical research','Other')),
  constraint post_no_links   check (sidera_text_ok(body)),
  constraint post_paper      check ((doi is null) = (paper is null)),
  constraint post_paper_size check (paper is null or (jsonb_typeof(paper) = 'object' and pg_column_size(paper) < 4000)),
  constraint post_license    check (license is null or (jsonb_typeof(license) = 'object' and pg_column_size(license) < 500)),
  constraint post_figures    check (sidera_figures_ok(figures, doi)),
  constraint post_fig_license check (jsonb_array_length(figures) = 0 or license is not null)
);
create index posts_feed_idx   on public.posts (id desc) where reply_to is null;
create index posts_author_idx on public.posts (author_id, id desc);
create index posts_reply_idx  on public.posts (reply_to, id);

create table public.likes (
  user_id     uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  post_id     bigint not null references public.posts (id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (user_id, post_id)
);
create index likes_post_idx on public.likes (post_id);

create table public.follows (
  follower_id  uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  followee_id  uuid not null references public.profiles (id) on delete cascade,
  created_at   timestamptz not null default now(),
  primary key (follower_id, followee_id),
  check (follower_id <> followee_id)
);
create index follows_followee_idx on public.follows (followee_id);


-- ---------------------------------------------------------------------
-- 3. Posting limit: 30 posts or replies per member per hour
-- ---------------------------------------------------------------------

create or replace function public.sidera_post_limit()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if (select count(*) from public.posts
      where author_id = new.author_id
        and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'You can post up to 30 times an hour. Try again later.';
  end if;
  return new;
end
$$;

create trigger posts_limit
  before insert on public.posts
  for each row execute function public.sidera_post_limit();


-- ---------------------------------------------------------------------
-- 4. Who can do what (row level security)
--    Members ("authenticated") can read everything and change only
--    their own rows. Visitors who aren't signed in ("anon") get nothing.
-- ---------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.posts    enable row level security;
alter table public.likes    enable row level security;
alter table public.follows  enable row level security;

revoke all on public.profiles, public.posts, public.likes, public.follows from anon;
revoke all on public.profiles, public.posts, public.likes, public.follows from authenticated;
grant select, insert, update on public.profiles to authenticated;
grant select, insert, delete on public.posts    to authenticated;
grant select, insert, delete on public.likes    to authenticated;
grant select, insert, delete on public.follows  to authenticated;

create policy "members read profiles"   on public.profiles for select to authenticated using (true);
create policy "create own profile"      on public.profiles for insert to authenticated with check (id = (select auth.uid()));
create policy "edit own profile"        on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

create policy "members read posts"      on public.posts for select to authenticated using (true);
create policy "write own posts"         on public.posts for insert to authenticated with check (author_id = (select auth.uid()));
create policy "delete own posts"        on public.posts for delete to authenticated using (author_id = (select auth.uid()));

create policy "members read likes"      on public.likes for select to authenticated using (true);
create policy "like as yourself"        on public.likes for insert to authenticated with check (user_id = (select auth.uid()));
create policy "remove own likes"        on public.likes for delete to authenticated using (user_id = (select auth.uid()));

create policy "members read follows"    on public.follows for select to authenticated using (true);
create policy "follow as yourself"      on public.follows for insert to authenticated with check (follower_id = (select auth.uid()));
create policy "unfollow as yourself"    on public.follows for delete to authenticated using (follower_id = (select auth.uid()));


-- ---------------------------------------------------------------------
-- 5. Labs
--    Any member can create one lab and becomes its PI. Sidera's
--    administrators approve each new lab before it goes live.
--    PIs invite members with a role; researchers can ask to join.
-- ---------------------------------------------------------------------

-- Sidera's administrators (they approve labs). Add rows from the
-- Supabase dashboard: Table Editor -> admins -> Insert row (the person's
-- user id from Authentication -> Users).
-- Helper functions live in a schema the website can't call directly.
create schema if not exists private;
grant usage on schema private to authenticated;

create table public.admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);

create or replace function private.sidera_is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.admins where user_id = (select auth.uid()))
$$;

create table public.labs (
  id            bigint generated always as identity primary key,
  pi_id         uuid not null unique default auth.uid() references public.profiles (id) on delete cascade,
  name          text not null check (char_length(btrim(name)) between 2 and 80),
  institution   text not null check (char_length(btrim(institution)) between 2 and 120),
  department    text check (char_length(department) <= 120),
  fields        text[] not null check (
                  cardinality(fields) between 1 and 3
                  and fields <@ array['Neuroscience','Brain-computer interfaces','Neuroengineering','Rehabilitation','Biomedical engineering','Machine learning','Signal processing','Clinical research','Other']::text[]),
  description   text check (char_length(description) <= 400),
  status        text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  review_note   text check (char_length(review_note) <= 300),
  submitted_at  timestamptz not null default now(),
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now(),
  constraint lab_no_links check (
    sidera_text_ok(name) and sidera_text_ok(institution) and sidera_text_ok(department)
    and sidera_text_ok(description) and sidera_text_ok(review_note)
  )
);

-- Members' labs. status: invited (by the PI), requested (by the member), active.
create table public.lab_members (
  lab_id      bigint not null references public.labs (id) on delete cascade,
  user_id     uuid not null references public.profiles (id) on delete cascade,
  role        text not null check (role in ('Co-PI', 'Postdoc', 'PhD student', 'Master''s student', 'Undergraduate', 'Research staff', 'Alumni')),
  status      text not null check (status in ('invited', 'requested', 'active')),
  created_at  timestamptz not null default now(),
  joined_at   timestamptz,
  primary key (lab_id, user_id)
);
create index lab_members_user_idx on public.lab_members (user_id);

-- Which lab is shown next to a member's name.
alter table public.profiles add column main_lab_id bigint references public.labs (id) on delete set null;

create or replace function private.sidera_lab_pi(lab bigint)
returns uuid language sql stable security definer set search_path = ''
as $$ select pi_id from public.labs where id = lab $$;

create or replace function private.sidera_lab_approved(lab bigint)
returns boolean language sql stable security definer set search_path = ''
as $$ select coalesce((select status = 'approved' from public.labs where id = lab), false) $$;

-- Only administrators approve or decline; a PI can resubmit a declined lab.
create or replace function public.sidera_lab_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.status := 'pending'; new.review_note := null; new.reviewed_at := null;
    new.submitted_at := now(); new.created_at := now();
    return new;
  end if;
  if new.pi_id <> old.pi_id or new.created_at <> old.created_at then
    raise exception 'A lab''s PI can''t be changed.';
  end if;
  if new.status is distinct from old.status
     or new.review_note is distinct from old.review_note
     or new.reviewed_at is distinct from old.reviewed_at then
    if private.sidera_is_admin() and new.status in ('approved', 'declined') then
      new.reviewed_at := now();
      return new;
    elsif old.pi_id = (select auth.uid()) and old.status = 'declined' and new.status = 'pending' then
      new.submitted_at := now(); new.review_note := old.review_note; new.reviewed_at := old.reviewed_at;
      return new;
    end if;
    raise exception 'Only Sidera''s administrators can approve labs.';
  end if;
  new.submitted_at := old.submitted_at;
  return new;
end
$$;
create trigger labs_guard before insert or update on public.labs
  for each row execute function public.sidera_lab_guard();

-- Invitations are accepted by the invited member; requests by the PI.
-- Only the PI changes roles.
create or replace function public.sidera_member_guard()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  me uuid := (select auth.uid());
  is_pi boolean;
begin
  if tg_op = 'INSERT' then
    new.created_at := now(); new.joined_at := null;
    return new;
  end if;
  if new.lab_id <> old.lab_id or new.user_id <> old.user_id then
    raise exception 'That change isn''t allowed.';
  end if;
  is_pi := private.sidera_lab_pi(old.lab_id) = me;
  if new.status <> old.status then
    if not (new.status = 'active' and (
             (old.status = 'invited' and old.user_id = me)
          or (old.status = 'requested' and is_pi))) then
      raise exception 'That change isn''t allowed.';
    end if;
    new.joined_at := now();
  end if;
  if new.role <> old.role and not is_pi then
    raise exception 'Only the lab''s PI can change roles.';
  end if;
  return new;
end
$$;
create trigger lab_members_guard before insert or update on public.lab_members
  for each row execute function public.sidera_member_guard();

alter table public.admins      enable row level security;
alter table public.labs        enable row level security;
alter table public.lab_members enable row level security;

revoke all on public.admins, public.labs, public.lab_members from anon;
revoke all on public.admins, public.labs, public.lab_members from authenticated;
grant select on public.admins to authenticated;
grant select, insert, update, delete on public.labs to authenticated;
grant select, insert, update, delete on public.lab_members to authenticated;
revoke execute on function private.sidera_is_admin(), private.sidera_lab_pi(bigint), private.sidera_lab_approved(bigint) from public, anon;
grant execute on function private.sidera_is_admin(), private.sidera_lab_pi(bigint), private.sidera_lab_approved(bigint) to authenticated;

create policy "see own admin row"      on public.admins for select to authenticated using (user_id = (select auth.uid()));

create policy "read approved or own labs" on public.labs for select to authenticated
  using (status = 'approved' or pi_id = (select auth.uid()) or (select private.sidera_is_admin()));
create policy "create own lab"         on public.labs for insert to authenticated with check (pi_id = (select auth.uid()));
create policy "PI or admin edits lab"  on public.labs for update to authenticated
  using (pi_id = (select auth.uid()) or (select private.sidera_is_admin()))
  with check (pi_id = (select auth.uid()) or (select private.sidera_is_admin()));
create policy "PI deletes own lab"     on public.labs for delete to authenticated using (pi_id = (select auth.uid()));

create policy "read lab members" on public.lab_members for select to authenticated
  using (status = 'active' or user_id = (select auth.uid()) or private.sidera_lab_pi(lab_id) = (select auth.uid()));
create policy "PI invites or member asks" on public.lab_members for insert to authenticated
  with check (
    private.sidera_lab_approved(lab_id) and (
      (status = 'invited' and private.sidera_lab_pi(lab_id) = (select auth.uid()) and user_id <> (select auth.uid()))
      or (status = 'requested' and user_id = (select auth.uid()) and private.sidera_lab_pi(lab_id) <> (select auth.uid()))));
create policy "member or PI updates" on public.lab_members for update to authenticated
  using (user_id = (select auth.uid()) or private.sidera_lab_pi(lab_id) = (select auth.uid()))
  with check (user_id = (select auth.uid()) or private.sidera_lab_pi(lab_id) = (select auth.uid()));
create policy "member leaves or PI removes" on public.lab_members for delete to authenticated
  using (user_id = (select auth.uid()) or private.sidera_lab_pi(lab_id) = (select auth.uid()));


-- ---------------------------------------------------------------------
-- 6. What the website reads: posts with author, counts, "liked by me"
-- ---------------------------------------------------------------------

create view public.post_view
with (security_invoker = true)
as
select
  p.id, p.author_id, p.body, p.doi, p.paper, p.license, p.figures,
  p.reply_to, p.created_at,
  pr.handle, pr.display_name, pr.affiliation,
  (select count(*) from public.likes l where l.post_id = p.id)    as like_count,
  (select count(*) from public.posts r where r.reply_to = p.id)   as reply_count,
  exists (select 1 from public.likes l
          where l.post_id = p.id and l.user_id = (select auth.uid())) as liked,
  p.field, pr.orcid,
  lab.id as lab_id, lab.name as lab_name
from public.posts p
join public.profiles pr on pr.id = p.author_id
left join lateral (
  select l.id, l.name from public.labs l
  where l.id = pr.main_lab_id and l.status = 'approved'
    and (l.pi_id = pr.id or exists (select 1 from public.lab_members m
                                    where m.lab_id = l.id and m.user_id = pr.id and m.status = 'active'))
) lab on true;

revoke all on public.post_view from anon;
grant select on public.post_view to authenticated;
