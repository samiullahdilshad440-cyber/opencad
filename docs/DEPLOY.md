# Putting OpenCAD online

Two stages. Stage 1 gives students the full drawing app for free in about ten
minutes. Stage 2 adds accounts, cloud drawings and sharing (and, on a server
that stays on, live collaboration), using Supabase for the database and files.

Nothing here needs Postgres on your own computer: for local work the API runs
its own built-in Postgres, and online the database is Supabase's.

Free plans change. Check each provider's current limits and terms before you
rely on them.

## Stage 1: the drawing app on Vercel

What students get: everything in the drawing app (2D, 3D, layouts, plotting,
DXF/PDF export, help). Ctrl+S saves an `.ocad` file on their computer and OPEN
reads it back. Unsaved work is kept in the browser in case the tab closes.
Sign-in and the Collaborate tab are hidden.

1. Put the project on GitHub (a private repository is fine; Vercel can read it).
2. Sign in at vercel.com with your GitHub account → **Add New → Project** →
   import the repository.
3. Leave **Root Directory** as the repository root and **Framework Preset** as
   "Other". `vercel.json` already sets the install command, build command and
   output folder.
4. Under **Environment Variables** add `VITE_CLOUD` = `off`.
5. **Deploy.** The site appears at an address like `https://opencad.vercel.app`.
   Every push to the main branch deploys again by itself.

## Stage 2: accounts and cloud drawings (Supabase, still only Vercel)

The API runs as a Vercel function on the same address as the site, with
Supabase for the database and file storage. No card is needed. What this mode
can't do is live collaboration (two people editing at once): Vercel functions
can't keep a connection open. Accounts, cloud drawings, autosave, sharing,
version history and server-side import/export all work. Uploads for import are
limited to about 4 MB by Vercel.

### Supabase (database and files)

1. Create a project at supabase.com in the region closest to your students
   (Singapore for South Asia), and keep the database password safe. Turn off
   the Data API: the server talks to the database directly.
2. **Database connection:** click **Connect** and copy the **Transaction
   pooler** connection string (port 6543; it suits serverless functions). Put
   your database password into it.
3. **Certificate:** Project Settings → Database → SSL Configuration →
   download the certificate. Its text goes into `DATABASE_CA_CERT`.
4. **File storage:** Storage → create a private bucket named `opencad`. Then
   Storage → **S3**: note the endpoint and region, and create an access key.

### Vercel settings

In the Vercel project → Settings → Environment Variables, delete `VITE_CLOUD`
and add:

| Setting | Value |
| --- | --- |
| `VITE_LIVE` | `off` |
| `DATABASE_URL` | The transaction pooler string |
| `DATABASE_CA_CERT` | The certificate text |
| `S3_ENDPOINT` | Supabase's S3 endpoint (`https://<project>.storage.supabase.co/storage/v1/s3`) |
| `S3_REGION` | e.g. `ap-southeast-1` |
| `S3_BUCKET` | `opencad` |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | The Supabase access key pair |

Then redeploy. `scripts/vercel-build.mjs` bundles the API into one function
(region `sin1`; set `API_REGION` to change it) and routes `/v1/*` to it. The
site address is used as the API address, and the token-signing secrets are
created once and kept in the database. Check `https://<site>/healthz`.

### With live collaboration (a server that stays on)

To have live collaboration, run the API on a host that keeps a process
running. `render.yaml` sets it up on Render (its free plan needs a card on
the account). Fill in the same settings there plus `WEB_ORIGIN` and
`API_PUBLIC_URL` (the site address), then on Vercel: remove the Supabase
settings and `VITE_LIVE`, set `VITE_LIVE_URL` = `wss://<your-service>.onrender.com`,
and rewrite `/v1` to the server instead of the function (in `vercel.json`, set
`buildCommand` back to building only the web app with
`outputDirectory: apps/web/dist`, and add
`"rewrites": [{ "source": "/v1/:path*", "destination": "https://<your-service>.onrender.com/v1/:path*" }]`).

### Optional: Google sign-in

Create an OAuth client in Google Cloud Console with the redirect URL
`https://<your Vercel address>/v1/auth/google/callback`, then set
`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` where the API runs (Vercel or Render). Without them,
sign-in uses email and password.

## Keep secrets out of the repository

Database passwords, certificates and access keys go only into the hosts'
settings pages, never into files in the repository. `.env.example`
holds placeholders for local development only.
