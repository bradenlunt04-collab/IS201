# IS201

## O*NET Enrichment + Embedding Pipeline

This repository now includes a Node.js script that performs:

1. **Enrichment (Gemini)**: Reads each O*NET row and generates objective 3-line persona/vibe text from `description`.
2. **Vector (OpenAI)**: Embeds the generated vibe text with `text-embedding-3-small` (1536 dimensions).
3. **Store (Supabase)**: Upserts data into Supabase (title + vibe text + embedding).

### Where to put `.env` in Cursor

Create a file named `.env` at the repository root (`/workspace/.env`), next to `package.json`.

You can create it by copying the example:

```bash
cp .env.example .env
```

Then fill in your API keys and paths.

### Install

```bash
npm install
```

### Configure

See `.env.example` for all options. The most important values:

- `GEMINI_API_KEY`
- `OPENAI_API_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `SUPABASE_PROJECT_ID` (or `SUPABASE_URL`)
- `ONET_INPUT_PATH` (path to your local O*NET `.txt` file)

### Run

```bash
npm run onet:process
```

Defaults reflect your requested behavior:

- batch size: `30` (editable between `20` and `50`)
- skip existing rows: `true`
- regenerate existing vibe text: `false`
- dry run: `true`
- write failure log: `true`

### Input formats

Supported input file types:

- Delimited text (`ONET_INPUT_FILE_TYPE=delimited`, default tab delimiter)
- JSON array (`ONET_INPUT_FILE_TYPE=json`)

The script looks for:

- title fields: `title`, `Title`, `job_title`, `occupation_title`
- description fields: `description`, `Description`, `desc`, `occupation_description`
- code fields: `onet_code`, `onetcode`, `code`, `onet_soc_code`

You can force a custom source code field with `ONET_INPUT_CODE_FIELD`.

### Supabase schema notes

Your current SQL snippet does **not** include an `onet_code` column, but your requested unique key is `onet_code`.
Add it before running non-dry mode:

```sql
alter table public.careers
add column if not exists onet_code text;

create unique index if not exists careers_onet_code_key
on public.careers (onet_code);
```

The script writes vibe text into `why_you` by default (`SUPABASE_VIBE_COLUMN=why_you`).

> If you prefer a separate vibe column, add one (e.g. `vibe_text text`) and set `SUPABASE_VIBE_COLUMN=vibe_text`.