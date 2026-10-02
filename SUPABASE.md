# Supabase — VisiScale app

Reference for the CRM backend. Read this before touching anything database-related.

---

## Rule 1: how to hand over SQL

**This one caused three failed attempts. Do not repeat it.**

When Jack needs to run SQL, put **the SQL itself** in a fenced code block, alone, with
nothing else inside the fence. He copies the whole block. Anything else in it goes to
Postgres and errors.

**Never put in the block:**
- A filename (`001_crm.sql`) — Postgres reads it as a broken numeric literal
- A shell command (`cd ...`, `cat ...`) — errors at `cd`
- A file path, a `$` prompt, or terminal output

**Never say "paste `supabase/001_crm.sql`".** That reads as "paste this text". Say
"copy the SQL below" and then show it.

**Do not print the SQL with `cat` in a tool call and expect him to copy from there.**
The command line renders above the output and gets copied with it. Write the SQL
directly into the reply instead.

Every line he pastes should start with `create`, `alter`, `drop`, `grant`, `insert`
or `select`. If it starts with anything else, it is not SQL.

Same applies to any other copy-paste handover: keys, config values, env vars. One
thing per block, nothing around it.

---

## Rule 2: every new table gets RLS and a policy in the same migration

Every client's data lives in the same tables, separated only by a `business_id`
column. Gavin's customers and Chase's customers are neighbouring rows. **RLS is
the only thing keeping them apart** — there is no separate database, schema or
connection per client.

So a table created without RLS is not "unfinished", it is **every client able to
read every other client's data**. And the failure is silent: the app works, the
data looks right to whoever is testing, and nobody notices until a client does.

**In the same migration that creates a table, always:**

```
alter table <name> enable row level security;
create policy ... using (business_id = auth_business_id());
grant select, insert, update, delete on <name> to authenticated;
```

Never "add the policy after". There is no after.

**Test it by logging in, not by reading the policy.** Sign in as one client, try
to read another's row, and confirm you get nothing back. A policy that looks
correct and a policy that is correct are different things, and the dashboard
cannot tell you which you have — the SQL editor runs as a superuser and bypasses
RLS entirely, so everything always looks fine from there.

---

## Rule 3: grants and RLS are two different locks

The project was created with **"automatically expose new tables" off**, which is
correct, and it means:

- **Grants** decide which *tables* the app can reach at all
- **RLS policies** decide which *rows* within them

Both have to be right. Getting only the policies right produces tables that exist,
have correct policies, and fail every query on permissions. Every new table needs a
matching `grant` line or the app cannot see it.

**A new role means revisiting every existing policy, not just writing new ones.**
`003` introduced admins and gave them an exemption on `messages`, but left the
policies from `001` untouched, so admins could read every client's messages and
none of their names. Nothing errored; the dashboard just showed one business.
When a migration adds a role, grep the earlier migrations for `create policy` and
decide about each one explicitly. Fixed in `005`.

**And grep the app, not just the migrations.** Widening a policy changes how many
rows existing queries get back. `showApp()` read the signed-in user's profile with
no `where` clause, relying on RLS to return exactly one row. `005` let admins read
every profile, so the same query started returning two, and `.supabase.single()`
returns null for two rows exactly as it does for none. The admin login reported
"not linked to a business yet" while the password was fine. **Never let RLS stand
in for a filter**: scope every query that expects one row with `.eq()`, and treat
RLS as the thing that stops you reading what you should not, not as the thing that
decides what you asked for.

**"Enable automatic RLS" is on**, so new tables get RLS switched on automatically.
That is a safety net, not a substitute for writing policies: a table with RLS on and
no policies returns zero rows to everyone.

---

## Rule 4: keys

| Key | Safe in client code | Use |
|---|---|---|
| Project URL | Yes | `window.SUPABASE_URL` |
| `anon` / public | Yes | `window.SUPABASE_ANON_KEY` |
| `service_role` | **Never** | Server-side only, n8n at most |

The anon key is public by design; RLS is what protects the data. The service_role key
bypasses RLS entirely. In a static app it would be readable by anyone who opens dev
tools, exposing every client's customer list.

---

## Rule 5: two projects, and the app picks by hostname

There are two Supabase projects with identical schemas:

| | Project ID | Reached from |
|---|---|---|
| Production | `wjshwwivzpazczayuexc` | The deployed app |
| Staging | `dtypvcpdpxbuczlecmli` | `localhost`, `127.0.0.1`, `file://` |

`assets/app.js` decides between them from `location.hostname`, so nothing has to be
remembered or flipped. A local edit cannot reach live client data, because the URL
you opened is what chooses the database. Staging also renders a `STAGING` badge;
production renders nothing, so an unbadged screen is always the real one.

**Every migration runs on staging first.** That is the only reason the second project
exists. Run it there, use the feature, then run the same file against production.

**Staging must match production's creation settings** (see the table at the bottom),
or it stops being a valid test. The two that matter: *automatically expose new tables*
off, so a missing `grant` fails in both places rather than only in production, and
*automatic RLS* on, so a new table is never wide open in one and locked in the other.

Staging is disposable. It can be rebuilt from `001`, `003`, `002` in that order at
any time, so it is also where to test anything destructive.

---

## Rule 6: the client library is vendored, not loaded from a CDN

`assets/supabase.js` is supabase-js **2.117.2**, vendored, plus five `node-*.js`
shims it depends on. `assets/app.js` imports it by relative path.

It used to come from `https://esm.sh/@supabase/supabase-js@2`, which serves the
library as a tree: a 531-byte entry importing six modules, those importing seven
more, five levels deep. A browser cannot start one request until it has parsed the
one before, and **nothing in the app renders until the whole chain resolves**, so
the chat sat empty for seconds on a cold load. The database was never the problem:
a REST round trip measures about 120ms.

Both pages carry `<link rel="modulepreload">` for every module, which is what turns
the remaining chain into one parallel round trip. **Add a preload line whenever a
module is added**, or it goes back to being discovered one level at a time.

**To upgrade:** re-download `supabase-js.bundle.mjs` for the new version from esm.sh,
rewrite its `/node/*.mjs` imports to `./node-*.js`, and re-check the shim list. Pin
the version rather than tracking `@2`, so the app cannot change under you.

---

## Architecture

**One Supabase project holds every client.** Every row carries `business_id`, and RLS
scopes reads and writes to the caller's business. One project to migrate, back up and
maintain, rather than one per client.

**One deployed app, everyone logs in.** This replaced the old model of duplicating
`index.html` per client with hardcoded CONFIG. That model cannot work with a database:
with no login there is nothing for RLS to scope against.

### Tables

```
businesses    id, name, created_at
profiles      id (= auth user id), business_id, full_name
customers     id, business_id, name, phone, email, address, source, notes
```

`customers.source` is `'manual'` when typed in, and will be `'form'` when the website
integration lands. It exists now so that does not need a migration later.

Planned and additive, needing no change to the above: `jobs`, `time_entries`,
`expenses`, `estimates`.

### auth_business_id()

Returns the caller's `business_id`. It is `SECURITY DEFINER` because a policy on
`profiles` that queries `profiles` recurses and deadlocks. This is the standard
Supabase pattern and the first thing people trip on.

---

## Onboarding a client

1. **Authentication → Users → Add user.** Their email, a temporary password, tick
   **Auto Confirm User**.
2. Run the add-a-client SQL with three values changed: business name, person's name,
   and the login email. It matches the user by email, so no UUIDs get copied around.
3. The `select` at the end must return **one row**. Empty means the email in the
   script does not match the login exactly.

Make yourself a login first and test against it before any client sees the app.

---

## Settings chosen at project creation

Region and Postgres type **cannot be changed** after creation.

| Setting | Value |
|---|---|
| Region | East US (N. Virginia) |
| Postgres type | Postgres (default), not OrioleDB |
| Data API | Enabled |
| Automatically expose new tables | **Off** |
| Automatic RLS | **On** |
| AI schema sharing | **Schema Only** — never logs or data, since it holds clients' customer PII |

**Free tier projects pause after 7 days of inactivity.** Acceptable while building,
not once a client depends on it. Move to Pro before it goes in front of anyone.
