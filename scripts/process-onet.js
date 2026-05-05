#!/usr/bin/env node
"use strict";

require("dotenv").config();

const fs = require("fs/promises");
const path = require("path");
const { parse } = require("csv-parse/sync");
const { GoogleGenerativeAI } = require("@google/generative-ai");
const OpenAI = require("openai");

const REQUIRED_ENV = ["GEMINI_API_KEY", "OPENAI_API_KEY", "SUPABASE_SERVICE_ROLE_KEY"];

const DEFAULTS = {
  geminiModel: process.env.GEMINI_MODEL || "gemini-1.5-pro",
  inputDelimiter: process.env.ONET_INPUT_DELIMITER || "\t",
  batchSize: Number(process.env.ONET_BATCH_SIZE || 30),
  skipExisting: boolFromEnv(process.env.ONET_SKIP_EXISTING, true),
  regenerateVibe: boolFromEnv(process.env.ONET_REGENERATE_EXISTING, false),
  dryRun: boolFromEnv(process.env.ONET_DRY_RUN, true),
  writeFailedRows: boolFromEnv(process.env.ONET_WRITE_FAILED_ROWS, true),
  failureLogPath: process.env.ONET_FAILURE_LOG_PATH || "logs/onet-failures.ndjson",
  maxRows: Number(process.env.ONET_MAX_ROWS || 0),
  inputPath: process.env.ONET_INPUT_PATH || "",
  inputCodeField: process.env.ONET_INPUT_CODE_FIELD || "",
  inputFileType: process.env.ONET_INPUT_FILE_TYPE || "delimited",
  promptLines: Number(process.env.ONET_VIBE_TARGET_LINES || 3),
  supabaseTable: process.env.SUPABASE_TABLE || "careers",
  vibeColumn: process.env.SUPABASE_VIBE_COLUMN || "why_you",
  conflictColumn: process.env.SUPABASE_CONFLICT_COLUMN || "onet_code",
  placeholderOnetMatch: Number(process.env.ONET_PLACEHOLDER_ONET_MATCH || 50),
  placeholderAiRisk: process.env.ONET_PLACEHOLDER_AI_RISK || "Medium",
  placeholderSalary: process.env.ONET_PLACEHOLDER_SALARY || "Unknown",
  placeholderGrowth: process.env.ONET_PLACEHOLDER_GROWTH || "Unknown",
  placeholderLocation: process.env.ONET_PLACEHOLDER_LOCATION || "Unknown",
  placeholderEducation: process.env.ONET_PLACEHOLDER_EDUCATION || "Unknown",
};

const SUPABASE_URL = resolveSupabaseUrl();

async function main() {
  validateEnv();
  validateInputFileType(DEFAULTS.inputFileType);
  validateBatchSize(DEFAULTS.batchSize);
  validateAiRisk(DEFAULTS.placeholderAiRisk);
  validateOnetMatch(DEFAULTS.placeholderOnetMatch);

  if (!DEFAULTS.inputPath) {
    throw new Error("ONET_INPUT_PATH is required.");
  }

  const inputRecords = await loadRecords(DEFAULTS.inputPath, DEFAULTS.inputFileType, DEFAULTS.inputDelimiter);
  const trimmedRecords = DEFAULTS.maxRows > 0 ? inputRecords.slice(0, DEFAULTS.maxRows) : inputRecords;

  const jobs = trimmedRecords
    .map((record, index) => normalizeRecord(record, index))
    .filter(Boolean);

  if (jobs.length === 0) {
    console.log("No valid rows found. Ensure input has title and description columns.");
    return;
  }

  const gemini = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
  const geminiModel = gemini.getGenerativeModel({ model: DEFAULTS.geminiModel });
  const openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

  const failures = [];
  let processed = 0;
  let skipped = 0;
  let stored = 0;

  for (let i = 0; i < jobs.length; i += DEFAULTS.batchSize) {
    const batch = jobs.slice(i, i + DEFAULTS.batchSize);
    console.log(`\nProcessing batch ${i / DEFAULTS.batchSize + 1} (${batch.length} rows)...`);

    for (const row of batch) {
      try {
        if (!row.title || !row.description || !row.onetCode) {
          skipped += 1;
          failures.push({ ...row, reason: "Missing title, description, or onet_code." });
          continue;
        }

        if (DEFAULTS.skipExisting) {
          const exists = await existsByConflictValue(row.onetCode);
          if (exists && !DEFAULTS.regenerateVibe) {
            skipped += 1;
            continue;
          }
        }

        const vibeText = await buildVibeText(geminiModel, row.title, row.description, DEFAULTS.promptLines);
        const embedding = await createEmbedding(openai, vibeText);

        processed += 1;

        if (DEFAULTS.dryRun) {
          continue;
        }

        await upsertCareer({
          title: row.title,
          onet_code: row.onetCode,
          why_you: vibeText,
          embedding,
        });
        stored += 1;
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        failures.push({ ...row, reason });
      }
    }
  }

  if (DEFAULTS.writeFailedRows && failures.length > 0) {
    const outputPath = path.resolve(process.cwd(), DEFAULTS.failureLogPath);
    await fs.mkdir(path.dirname(outputPath), { recursive: true });
    const lines = failures.map((row) => JSON.stringify(row)).join("\n") + "\n";
    await fs.writeFile(outputPath, lines, "utf8");
    console.log(`Failed rows written to ${outputPath}`);
  }

  console.log("\nDone.");
  console.log(`Input rows: ${jobs.length}`);
  console.log(`Processed (Gemini + OpenAI): ${processed}`);
  console.log(`Stored in Supabase: ${stored}${DEFAULTS.dryRun ? " (dry run)" : ""}`);
  console.log(`Skipped: ${skipped}`);
  console.log(`Failures: ${failures.length}`);
}

function validateEnv() {
  const missing = REQUIRED_ENV.filter((key) => !process.env[key]);
  if (missing.length > 0) {
    throw new Error(`Missing required env vars: ${missing.join(", ")}`);
  }
  if (!SUPABASE_URL) {
    throw new Error("Set SUPABASE_URL or SUPABASE_PROJECT_ID.");
  }
}

function validateBatchSize(batchSize) {
  if (!Number.isInteger(batchSize) || batchSize < 20 || batchSize > 50) {
    throw new Error("ONET_BATCH_SIZE must be an integer between 20 and 50.");
  }
}

function validateInputFileType(inputFileType) {
  if (!["delimited", "json"].includes(inputFileType)) {
    throw new Error("ONET_INPUT_FILE_TYPE must be either 'delimited' or 'json'.");
  }
}

function validateAiRisk(aiRisk) {
  const valid = new Set(["Low", "Medium", "High"]);
  if (!valid.has(aiRisk)) {
    throw new Error("ONET_PLACEHOLDER_AI_RISK must be one of: Low, Medium, High.");
  }
}

function validateOnetMatch(value) {
  if (!Number.isInteger(value) || value < 0 || value > 100) {
    throw new Error("ONET_PLACEHOLDER_ONET_MATCH must be an integer between 0 and 100.");
  }
}

function normalizeRecord(record, index) {
  const title = firstNonEmpty(record.title, record.Title, record.job_title, record.occupation_title);
  const description = firstNonEmpty(
    record.description,
    record.Description,
    record.desc,
    record.occupation_description
  );

  const onetCodeRaw = firstNonEmpty(
    DEFAULTS.inputCodeField ? record[DEFAULTS.inputCodeField] : "",
    record.onet_code,
    record.onetcode,
    record.code,
    record.onet_soc_code
  );
  const onetCode = normalizeOnetCode(onetCodeRaw || title);

  if (!onetCode) {
    return null;
  }

  return {
    rowNumber: index + 1,
    title: sanitizeText(title),
    description: sanitizeText(description),
    onetCode,
  };
}

function normalizeOnetCode(value) {
  if (!value) {
    return "";
  }
  return String(value).trim().toLowerCase();
}

function firstNonEmpty(...values) {
  for (const v of values) {
    if (typeof v === "string" && v.trim().length > 0) {
      return v;
    }
  }
  return "";
}

function sanitizeText(value) {
  if (!value) {
    return "";
  }
  return String(value).replace(/\s+/g, " ").trim();
}

async function loadRecords(inputPath, inputFileType, delimiter) {
  const fullPath = path.resolve(process.cwd(), inputPath);
  const raw = await fs.readFile(fullPath, "utf8");

  if (inputFileType === "json") {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error("JSON input must be an array of records.");
    }
    return parsed;
  }

  return parse(raw, {
    columns: true,
    skip_empty_lines: true,
    delimiter,
    relax_quotes: true,
    trim: true,
  });
}

async function buildVibeText(model, title, description, targetLines) {
  const prompt = [
    `Create a neutral, highly objective, detail-rich professional persona summary for this career role: "${title}".`,
    `Base it only on the supplied job description. Avoid hype, persuasion, and first-person wording.`,
    `Write approximately ${targetLines} lines of plain text optimized for downstream semantic vector search; include concrete tasks, context, and typical work focus.`,
    `Description: ${description}`,
  ].join("\n");

  const response = await withRetry(() => model.generateContent(prompt), "Gemini generation");
  const text = response.response.text().trim();

  if (!text) {
    throw new Error("Gemini returned empty text.");
  }
  return text;
}

async function createEmbedding(openaiClient, inputText) {
  const result = await withRetry(
    () =>
      openaiClient.embeddings.create({
        model: "text-embedding-3-small",
        input: inputText,
      }),
    "OpenAI embedding"
  );

  const vector = result.data?.[0]?.embedding;
  if (!Array.isArray(vector) || vector.length !== 1536) {
    throw new Error("Unexpected embedding response shape; expected 1536-length vector.");
  }
  return vector;
}

async function existsByConflictValue(value) {
  if (!value) {
    return false;
  }

  const query = new URL(`${SUPABASE_URL}/rest/v1/${DEFAULTS.supabaseTable}`);
  query.searchParams.set("select", "id");
  query.searchParams.set(DEFAULTS.conflictColumn, `eq.${value}`);
  query.searchParams.set("limit", "1");

  const response = await withRetry(
    () =>
      fetch(query, {
        method: "GET",
        headers: supabaseHeaders(),
      }),
    "Supabase exists check"
  );

  if (!response.ok) {
    throw new Error(`Supabase exists check failed: ${response.status} ${await response.text()}`);
  }

  const rows = await response.json();
  return Array.isArray(rows) && rows.length > 0;
}

async function upsertCareer({ title, onet_code, why_you, embedding }) {
  const payload = {
    title,
    onet_code,
    [DEFAULTS.vibeColumn]: why_you,
    embedding,
    onet_match: DEFAULTS.placeholderOnetMatch,
    ai_risk: DEFAULTS.placeholderAiRisk,
    salary: DEFAULTS.placeholderSalary,
    growth: DEFAULTS.placeholderGrowth,
    location: DEFAULTS.placeholderLocation,
    education: DEFAULTS.placeholderEducation,
  };

  const upsertUrl = new URL(`${SUPABASE_URL}/rest/v1/${DEFAULTS.supabaseTable}`);
  upsertUrl.searchParams.set("on_conflict", DEFAULTS.conflictColumn);

  const response = await withRetry(
    () =>
      fetch(upsertUrl, {
        method: "POST",
        headers: {
          ...supabaseHeaders(),
          "Content-Type": "application/json",
          Prefer: "resolution=merge-duplicates,return=minimal",
        },
        body: JSON.stringify(payload),
      }),
    "Supabase upsert"
  );

  if (!response.ok) {
    throw new Error(`Supabase upsert failed: ${response.status} ${await response.text()}`);
  }
}

function supabaseHeaders() {
  const apiKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return {
    apikey: apiKey,
    Authorization: `Bearer ${apiKey}`,
  };
}

function boolFromEnv(value, defaultValue) {
  if (typeof value !== "string") {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "y"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "n"].includes(normalized)) {
    return false;
  }
  return defaultValue;
}

function resolveSupabaseUrl() {
  if (process.env.SUPABASE_URL) {
    return process.env.SUPABASE_URL.replace(/\/+$/, "");
  }
  if (process.env.SUPABASE_PROJECT_ID) {
    return `https://${process.env.SUPABASE_PROJECT_ID}.supabase.co`;
  }
  return "";
}

async function withRetry(fn, label) {
  const delays = [1000, 2000, 4000];
  let attempt = 0;
  while (attempt <= delays.length) {
    try {
      const result = await fn();
      if (!isRetriableHttpResponse(result)) {
        return result;
      }
      if (attempt === delays.length) {
        return result;
      }
      await sleep(delays[attempt]);
      attempt += 1;
      continue;
    } catch (error) {
      if (attempt === delays.length || !isRetriableError(error)) {
        throw error;
      }
      await sleep(delays[attempt]);
      attempt += 1;
    }
  }
  throw new Error(`${label} failed after retries.`);
}

function isRetriableHttpResponse(response) {
  if (!response || typeof response.ok !== "boolean" || typeof response.status !== "number") {
    return false;
  }
  return response.status === 429 || response.status >= 500;
}

function isRetriableError(error) {
  const message = String(error?.message || error).toLowerCase();
  return (
    message.includes("rate limit") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("network") ||
    message.includes("fetch failed") ||
    message.includes("econnreset") ||
    message.includes("socket hang up")
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((error) => {
  console.error("Pipeline failed.");
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
