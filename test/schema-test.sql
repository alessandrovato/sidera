-- Local tests for supabase/schema.sql. Run with test/run-schema-test.sh.
\set ON_ERROR_STOP on

insert into auth.users values
  ('11111111-1111-1111-1111-111111111111', 'alex@example.edu'),
  ('22222222-2222-2222-2222-222222222222', 'lea@example.edu');

create table public.results (name text, ok boolean, detail text);
grant insert, select on public.results to anon, authenticated;

-- t(name, statement, should_succeed)
create function public.t(name text, stmt text, should_succeed boolean) returns void
language plpgsql as $$
begin
  begin
    execute stmt;
    insert into public.results values (name, should_succeed, 'succeeded');
  exception when others then
    insert into public.results values (name, not should_succeed, sqlerrm);
  end;
end $$;
grant execute on function public.t(text, text, boolean) to anon, authenticated;

\set fig1 '{"id":"F1","label":"Figure 1","title":"Setup","caption":"Setup.","source_image":"https://europepmc.org/articles/PMC123/bin/fig1.jpg","credit":"Figure 1 · Rossi et al., 2025 · CC BY"}'
\set paper '{"title":"A paper","authors":"Rossi A","journal":"J","year":2025,"pmcid":"PMC123"}'

-- ---- as Alex ----------------------------------------------------------
set role authenticated;
select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);

select t('profile: create own', $q$insert into profiles (id, handle, display_name, affiliation) values ('11111111-1111-1111-1111-111111111111','alex','Alex Vato','CUA')$q$, true);
select t('profile: cannot create for someone else', $q$insert into profiles (id, handle, display_name) values ('22222222-2222-2222-2222-222222222222','fake','Fake')$q$, false);
select t('profile: link in bio rejected', $q$update profiles set bio = 'see https://mylab.com' where id = auth.uid()$q$, false);
select t('profile: domain in bio rejected', $q$update profiles set bio = 'visit mylab.org for more' where id = auth.uid()$q$, false);
select t('profile: plain bio ok', $q$update profiles set bio = 'BCI, e.g. motor imagery. Fig.1 fans. U.S.-based.' where id = auth.uid()$q$, true);
select t('profile: bad handle rejected', $q$update profiles set handle = 'Alex Vato' where id = auth.uid()$q$, false);
select t('profile: valid ORCID', $q$update profiles set orcid = '0000-0002-1825-009X' where id = auth.uid()$q$, true);

select t('post: plain text', $q$insert into posts (body) values ('Hello Sidera')$q$, true);
select t('post: with a field tag', $q$insert into posts (body, field) values ('Tagged post', 'Brain-computer interfaces')$q$, true);
select t('post: unknown field rejected', $q$insert into posts (body, field) values ('x', 'Astrology')$q$, false);
select t('post: bare DOI in text ok', $q$insert into posts (body) values ('Read 10.1038/s41586-020-2649-2 today.')$q$, true);
select t('post: http link rejected', $q$insert into posts (body) values ('look http://example.com')$q$, false);
select t('post: www link rejected', $q$insert into posts (body) values ('look www.example')$q$, false);
select t('post: doi.org link rejected (site rewrites it)', $q$insert into posts (body) values ('doi.org/10.1/x')$q$, false);
select t('post: bit.ly rejected', $q$insert into posts (body) values ('bit.ly/abc')$q$, false);
select t('post: "example.community" is not a link', $q$insert into posts (body) values ('the example.community word')$q$, true);
select t('post: empty rejected', $q$insert into posts (body) values ('   ')$q$, false);
select t('post: 501 chars rejected', $q$insert into posts (body) values (repeat('a', 501))$q$, false);
select t('post: with DOI, paper and figure', format($q$insert into posts (body, doi, paper, license, figures) values ('New paper', '10.3389/fneur.2025.001', %L, '{"code":"cc-by","label":"CC BY"}', %L)$q$, :'paper', '[' || :'fig1' || ']'), true);
select t('post: figure without DOI rejected', format($q$insert into posts (body, figures) values ('x', %L)$q$, '[' || :'fig1' || ']'), false);
select t('post: DOI without paper rejected', $q$insert into posts (body, doi) values ('x', '10.1000/abc')$q$, false);
select t('post: uppercase DOI rejected', format($q$insert into posts (body, doi, paper) values ('x', '10.1000/ABC', %L)$q$, :'paper'), false);
select t('post: figure without license rejected', format($q$insert into posts (body, doi, paper, figures) values ('x', '10.1000/abc', %L, %L)$q$, :'paper', '[' || :'fig1' || ']'), false);
select t('post: image from other site rejected', format($q$insert into posts (body, doi, paper, license, figures) values ('x', '10.1000/abc', %L, '{"label":"CC BY"}', %L)$q$, :'paper', replace('[' || :'fig1' || ']', 'europepmc.org', 'imgur.com')), false);
select t('post: figures from two papers rejected', format($q$insert into posts (body, doi, paper, license, figures) values ('x', '10.1000/abc', %L, '{"label":"CC BY"}', %L)$q$, :'paper', '[' || :'fig1' || ',' || replace(:'fig1', 'PMC123', 'PMC999') || ']'), false);
select t('post: 5 figures rejected', format($q$insert into posts (body, doi, paper, license, figures) values ('x', '10.1000/abc', %L, '{"label":"CC BY"}', %L)$q$, :'paper', '[' || :'fig1' || ',' || :'fig1' || ',' || :'fig1' || ',' || :'fig1' || ',' || :'fig1' || ']'), false);
select t('post: extra figure field rejected', format($q$insert into posts (body, doi, paper, license, figures) values ('x', '10.1000/abc', %L, '{"label":"CC BY"}', %L)$q$, :'paper', '[' || replace(:'fig1', '"id":"F1"', '"id":"F1","onload":"x"') || ']'), false);
select t('post: cannot post as someone else', $q$insert into posts (author_id, body) values ('22222222-2222-2222-2222-222222222222', 'impersonation')$q$, false);
select t('like: own like', $q$insert into likes (post_id) select min(id) from posts$q$, true);

-- ---- as Lea -----------------------------------------------------------
select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select t('profile: Lea creates hers', $q$insert into profiles (id, handle, display_name) values ('22222222-2222-2222-2222-222222222222','lea','Lea')$q$, true);
select t('profile: Lea cannot edit Alex (no rows changed)', $q$do $d$ begin update profiles set display_name = 'hacked' where handle = 'alex'; if found then raise exception 'changed'; end if; end $d$$q$, true);
select t('post: Lea cannot delete Alex post (no rows)', $q$do $d$ begin delete from posts where author_id = '11111111-1111-1111-1111-111111111111'; if found then raise exception 'deleted'; end if; end $d$$q$, true);
select t('follow: Lea follows Alex', $q$insert into follows (followee_id) values ('11111111-1111-1111-1111-111111111111')$q$, true);
select t('follow: cannot follow self', $q$insert into follows (followee_id) values ('22222222-2222-2222-2222-222222222222')$q$, false);
select t('reply: Lea replies', $q$insert into posts (body, reply_to) select 'Nice work', min(id) from posts$q$, true);
select t('view: Lea sees counts', $q$do $d$ declare r record; begin select * into r from post_view where id = (select min(id) from posts); if r.like_count <> 1 or r.reply_count <> 1 or r.liked then raise exception 'bad counts %', row_to_json(r); end if; end $d$$q$, true);
select t('rate limit: 31st post in an hour rejected', $q$do $d$ begin for i in 1..30 loop insert into posts (body) values ('spam ' || i); end loop; end $d$$q$, false);

-- ---- labs ---------------------------------------------------------------
reset role;
insert into auth.users values ('33333333-3333-3333-3333-333333333333', 'sam@example.edu');
insert into public.admins values ('33333333-3333-3333-3333-333333333333');
set role authenticated;

select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select t('lab: Sam (admin) creates profile', $q$insert into profiles (id, handle, display_name) values ('33333333-3333-3333-3333-333333333333','sam','Sam')$q$, true);

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select t('lab: link in name rejected', $q$insert into labs (name, institution, fields) values ('see mylab.com', 'CUA', array['Neuroscience'])$q$, false);
select t('lab: 4 fields rejected', $q$insert into labs (name, institution, fields) values ('Lab', 'CUA', array['Neuroscience','Other','Rehabilitation','Machine learning'])$q$, false);
select t('lab: unknown field rejected', $q$insert into labs (name, institution, fields) values ('Lab', 'CUA', array['Astrology'])$q$, false);
select t('lab: Alex creates lab, forced to pending', $q$do $d$ begin insert into labs (name, institution, fields, status) values ('Neural Engineering Lab', 'CUA', array['Brain-computer interfaces'], 'approved'); if (select status from labs where pi_id = auth.uid()) <> 'pending' then raise exception 'not pending'; end if; end $d$$q$, true);
select t('lab: one lab per PI', $q$insert into labs (name, institution, fields) values ('Second Lab', 'CUA', array['Other'])$q$, false);
select t('lab: PI cannot approve own lab', $q$update labs set status = 'approved' where pi_id = auth.uid()$q$, false);
select t('lab: cannot invite while pending', $q$insert into lab_members (lab_id, user_id, role, status) select id, '22222222-2222-2222-2222-222222222222', 'PhD student', 'invited' from labs where pi_id = auth.uid()$q$, false);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select t('lab: others cannot see a pending lab', $q$do $d$ begin if (select count(*) from labs) <> 0 then raise exception 'visible'; end if; end $d$$q$, true);

select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select t('lab: admin sees pending lab', $q$do $d$ begin if (select count(*) from labs) <> 1 then raise exception 'not visible'; end if; end $d$$q$, true);
select t('lab: admin approves', $q$update labs set status = 'approved'$q$, true);

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select t('lab: PI invites Lea', $q$insert into lab_members (lab_id, user_id, role, status) select id, '22222222-2222-2222-2222-222222222222', 'PhD student', 'invited' from labs where pi_id = auth.uid()$q$, true);
select t('lab: PI cannot accept for Lea', $q$update lab_members set status = 'active' where user_id = '22222222-2222-2222-2222-222222222222'$q$, false);
select t('lab: PI edits lab details, stays approved', $q$do $d$ begin update labs set description = 'Motor imagery BCIs.' where pi_id = auth.uid(); if (select status from labs where pi_id = auth.uid()) <> 'approved' then raise exception 'status changed'; end if; end $d$$q$, true);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select t('lab: Lea cannot change her own role', $q$update lab_members set role = 'Co-PI' where user_id = auth.uid()$q$, false);
select t('lab: Lea accepts invitation', $q$update lab_members set status = 'active' where user_id = auth.uid()$q$, true);
select t('lab: Lea sets it as main lab', $q$update profiles set main_lab_id = (select id from labs limit 1) where id = auth.uid()$q$, true);
select t('lab: lab name shows on Lea''s posts', $q$do $d$ begin if (select lab_name from post_view where author_id = auth.uid() limit 1) is distinct from 'Neural Engineering Lab' then raise exception 'no lab name'; end if; end $d$$q$, true);
select t('lab: Lea cannot invite others', $q$insert into lab_members (lab_id, user_id, role, status) select id, '33333333-3333-3333-3333-333333333333', 'Postdoc', 'invited' from labs limit 1$q$, false);

select set_config('request.jwt.claim.sub', '33333333-3333-3333-3333-333333333333', false);
select t('lab: Sam asks to join', $q$insert into lab_members (lab_id, user_id, role, status) select id, auth.uid(), 'Postdoc', 'requested' from labs limit 1$q$, true);
select t('lab: Sam cannot approve own request', $q$update lab_members set status = 'active' where user_id = auth.uid()$q$, false);
select t('lab: invitations are private', $q$do $d$ begin if exists (select 1 from lab_members where status <> 'active' and user_id <> auth.uid()) then raise exception 'leak'; end if; end $d$$q$, true);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select t('lab: Lea cannot remove Sam (no rows)', $q$do $d$ begin delete from lab_members where user_id = '33333333-3333-3333-3333-333333333333'; if found then raise exception 'removed'; end if; end $d$$q$, true);

select set_config('request.jwt.claim.sub', '11111111-1111-1111-1111-111111111111', false);
select t('lab: PI approves Sam', $q$update lab_members set status = 'active' where user_id = '33333333-3333-3333-3333-333333333333'$q$, true);
select t('lab: PI changes Sam''s role', $q$update lab_members set role = 'Alumni' where user_id = '33333333-3333-3333-3333-333333333333'$q$, true);
select t('lab: PI removes Sam', $q$do $d$ begin delete from lab_members where user_id = '33333333-3333-3333-3333-333333333333'; if not found then raise exception 'not removed'; end if; end $d$$q$, true);

select set_config('request.jwt.claim.sub', '22222222-2222-2222-2222-222222222222', false);
select t('lab: Lea leaves', $q$do $d$ begin delete from lab_members where user_id = auth.uid(); if not found then raise exception 'not left'; end if; end $d$$q$, true);
select t('lab: lab name gone after leaving', $q$do $d$ begin if (select lab_name from post_view where author_id = auth.uid() limit 1) is not null then raise exception 'still shown'; end if; end $d$$q$, true);

-- ---- not signed in ----------------------------------------------------
reset role;
set role anon;
select set_config('request.jwt.claim.sub', '', false);
select t('anon: cannot read posts', $q$select count(*) from posts$q$, false);
select t('anon: cannot read view', $q$select count(*) from post_view$q$, false);
select t('anon: cannot read profiles', $q$select count(*) from profiles$q$, false);

reset role;
select (case when ok then 'PASS' else 'FAIL' end) as result, name, detail from results;
select count(*) filter (where not ok) as failures, count(*) as total from results;
