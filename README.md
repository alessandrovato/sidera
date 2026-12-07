# Sidera website — first version

**Online at https://alessandrovato.github.io/sidera/** — GitHub publishes the `site/` folder automatically every time this repository changes (see `.github/workflows/pages.yml`). Running it on your computer with `npx wrangler dev`, or on Cloudflare with `npx wrangler deploy`, still works as described below.

An invite-only social network for scientists. Members write short posts (up to 500 characters) tagged with a field, reply, like posts and follow each other. On a computer the page has three columns: Fields on the left, the timeline in the middle, your profile and "How Sidera works" on the right. On a phone it's one column with the fields as a strip at the top.

**What a post can contain:**
- text
- DOIs, which become links to the paper
- up to 4 figures taken from the published paper itself

**What a post cannot contain:** other links, uploaded pictures or profile photos.

It has three parts:

| Part | What it does | Where it runs | Cost to start |
|---|---|---|---|
| Website (`site/`) | The pages members use | Cloudflare | Free |
| Database (`supabase/schema.sql`) | Accounts, posts, the rules | Supabase | Free plan |
| Figure service (your existing `sidera-figure-service`) | Finds a paper's figures and license from its DOI | Cloudflare | Free |

You also need **a domain** (for example `sidera.science`) and **an email-sending service**. Supabase's built-in email only delivers to people on your Supabase team, so invitations to colleagues need your own sender. Resend and Brevo both have free plans.

Time: about two hours the first time.

---

## Rules the database enforces

The website checks these as you type. The database checks them again, so they hold even if someone bypasses the website.

- **Members only.** Only people you invite can sign in, and only signed-in members can read anything.
- **No links.** Posts and profiles can't contain web links. DOIs written as `10.xxxx/…` are allowed, and the site turns them into links to the paper. A pasted `https://doi.org/…` link is rewritten to the bare DOI automatically.
- **Figures only from the paper.** At most 4 per post, only with a DOI, and all from the same paper in Europe PMC. They must come through your figure service, which only offers figures whose license allows sharing (CC BY, CC BY-SA, CC0, public domain).
- **Own content only.** Members can change only their own profile, posts, stars and follows.
- **Posting limit.** At most 30 posts or replies per member per hour.
- **Labs are checked.** A new lab is visible only to its PI and the administrators until an administrator approves it. Only a lab's PI invites members and changes roles. Invitations and join requests are visible only to the people involved.

---

## Setting it up, step by step

### 0. Before you start
- Your figure service is deployed (see its own README). Note its address, for example `https://sidera-figures.your-name.workers.dev`.
- Node.js is installed. You already did this for the figure service.

### 1. Create the Supabase project
1. Sign up at **supabase.com** and create a new project, for example "Sidera".
2. Pick a region close to most members, for example East US.
3. Save the database password somewhere safe.

### 2. Create the database
1. In your project, open **SQL Editor**, then **New query**.
2. Paste all of `supabase/schema.sql` and press **Run**.
3. You should see "Success. No rows returned".

### 3. Make it invite-only
1. Open **Authentication → Sign In / Providers**.
2. Turn **off** "Allow new users to sign up".
3. Leave the **Email** provider on.

From now on, only people you invite can get in.

### 4. Set up email sending
1. Buy your domain at any registrar.
2. Create a free account with an email-sending service such as **Resend** or **Brevo**.
3. Add your domain there. The service gives you a few DNS records; add them at your registrar to prove you own the domain.
4. In the email service, find its **SMTP** details: host, port, user name and password.
5. In Supabase, open **Authentication → Emails → SMTP Settings** and turn on **Enable custom SMTP**.
6. Enter the SMTP details and a sender such as `hello@sidera.science` with the sender name "Sidera".
7. Check **Authentication → Rate Limits**. The email limit rises once custom SMTP is on. Raise it if you plan to invite many people in one go.

Supabase moves menus occasionally. If a name above doesn't match, search its docs for "custom SMTP" and "disable signups".

### 5. Connect the website to Supabase and the figure service
Open `site/config.js` in a text editor and fill in three values:

| Setting | Where to find it |
|---|---|
| `SUPABASE_URL` | Supabase: **Project Settings → API**, or the **Connect** button: "Project URL" |
| `SUPABASE_KEY` | Supabase: **Project Settings → API Keys**: the **publishable** key (or the older "anon public" key). Never use the secret or service_role key here. |
| `FIGURE_SERVICE` | Your figure service's address, without a slash at the end |

### 6. Put the website online
Open a terminal in this folder (`sidera-web`) and run:
```
npm install
npm test
npx wrangler deploy
```
- `npm test` should print **All … checks passed.**
- `wrangler deploy` prints the website's address, something like `https://sidera.your-name.workers.dev`.

To use your own domain instead, open Cloudflare's dashboard → **Workers & Pages → sidera → Settings → Domains & Routes** and add it, for example `sidera.science` or `app.sidera.science`.

### 7. Tell Supabase and the figure service the website's address
1. In Supabase, open **Authentication → URL Configuration**.
2. Set **Site URL** to the website's address.
3. Add the same address under **Redirect URLs**.
4. In the figure service's `wrangler.toml`, set `ALLOWED_ORIGINS` to the website's address and run `npx wrangler deploy` there again. This stops other websites from using your figure service.

### 8. Invite people, starting with yourself
1. In Supabase, open **Authentication → Users → Add user → Send invitation**.
2. Enter an email address and send.
3. The person gets an email, clicks the link, lands on Sidera and sets up a profile with a handle, name, affiliation, field and optional ORCID iD.
4. Next time, they sign in by typing their email on Sidera's front page and clicking the link they receive.

Invite yourself first and write the first post, so the pilot group doesn't arrive to an empty page.

### 9. Labs
- Any member can create **one** lab from the Labs card and becomes its PI. Labs have a name, institution, department, up to 3 research fields and a short description (no links, so no lab website).
- **You approve new labs.** Your account is Sidera's administrator. You'll see **Approvals · n** in your Labs card; open it, check the lab against the PI's faculty page, then **Approve** or **Decline** with an optional reason the PI will see. A declined lab can be fixed and submitted again.
- To add another administrator: Supabase → **Authentication → Users**, copy the person's user ID, then **Table Editor → admins → Insert row** and paste it.
- Once a lab is approved, the PI invites members from the lab page and picks their role (Co-PI, Postdoc, PhD student, Master's student, Undergraduate, Research staff, Alumni). Researchers can also ask to join; the PI approves or declines.
- The member's lab shows next to their name on every post. Members of more than one lab choose which one with **Show next to my name** on the lab page.

### 10. Moderation
- **Remove a post:** Supabase → **Table Editor → posts** → find it → delete the row. Its replies and stars go with it.
- **Remove a member:** Supabase → **Authentication → Users** → the person → **Delete user**. Their profile, posts, stars and follows are deleted too.

---

## Costs

| Item | Cost |
|---|---|
| Cloudflare (website + figure service) | Free plan |
| Supabase | Free plan: 50,000 monthly active users, 500 MB database. Free projects pause after a week with no activity; open the site and it wakes up. Pro is $25/month when you need it. |
| Email sending (Resend or Brevo) | Free plan |
| Domain | The registrar's yearly price |

Check each provider's pricing page before you launch; free plans change.

---

## What's not in this version yet
- Notifications, search, direct messages, saved posts, editing posts (members can delete and repost).
- Members can't invite others themselves; you invite everyone from Supabase.
- The database checks that figures come from a single Europe PMC paper, but not that this is the same paper as the DOI. The website always takes figures from the DOI's own lookup. A determined member using their own code could pair a DOI with another open-access paper's figures. A server-side check can close this later.
- Before inviting people outside your lab, add short terms of use and a privacy notice. Check with CUA's Office of Technology Transfer, since Sidera may earn money later.

---

## Files

- `site/index.html`, `site/style.css`, `site/app.js`: the website
- `site/rules.js`: the content rules (no links, DOI handling, figure checks)
- `site/config.js`: your settings (step 5)
- `supabase/schema.sql`: the database, rules and permissions (step 2)
- `wrangler.toml`, `package.json`: Cloudflare settings and commands
- `test/`: checks for developers
  - `npm test` checks the content rules.
  - `test/run-schema-test.sh` checks the database rules on a local Postgres.
  - `test/browser/run.py` clicks through the site in a headless browser against a stand-in database.
