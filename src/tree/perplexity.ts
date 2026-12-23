// The node `perplexity`: the web search of Perplexity and its reading of
// pages by address, over its HTTP API on the API key of the installation.
// `search` is the Search API (POST /search): ranked pages with the text of
// each that answers the query; no model takes part. `read` is the Context
// API (POST /v1/context): the content of pages whose addresses are known.
// The inputs and the values are ours; what the API calls them is said where
// a request is put together.

import { z } from 'zod';
import { CapabilityError, capability, node, secretAuthority, type CallContext, type JsonObject, type Node } from '../catalog/index.ts';
import { secretsAccepted, secretsRefused } from './services.ts';

export const PERPLEXITY_API_URL = 'https://api.perplexity.ai';
const SERVICE = 'perplexity';
const API_KEY = 'PERPLEXITY_API_KEY';

// The longest the API may take over a search.
const SEARCH_TIMEOUT_MS = 60_000;
// What a read is given on top of the time it lets the API spend on the
// pages: the API may answer slightly later than its own budget.
const READ_GRACE_MS = 15_000;

function reason(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? `: ${error.cause.message}` : '';

  return error instanceof Error ? `${error.message}${cause}` : String(error);
}

// What the API says about a request it refused: `{ error: { message, type } }`.
function refusalOf(text: string): { message: string; type: string | null } {
  try {
    const { error } = JSON.parse(text) as { error?: { message?: unknown; type?: unknown } | string };

    if (error && typeof error === 'object' && typeof error.message === 'string' && error.message) {
      return { message: error.message, type: typeof error.type === 'string' ? error.type : null };
    }

    if (typeof error === 'string' && error) {
      return { message: error, type: null };
    }
  } catch {
    // Not JSON: the body as it is.
  }

  return { message: text.slice(0, 1_000).trim() || '(no message)', type: null };
}

// The kinds of a 401 that are about the key itself. The API answers 401 to
// an account without credit as well (insufficient_quota): that one says
// nothing about the key.
const KEY_REFUSALS = new Set(['invalid_api_key', 'token_expired']);

// A request to the API on the key of the installation, answered with a JSON
// object. How the API took the key is the state of the service
// (`connections_list`): a key it does not take is the operator's to replace,
// a request it answered shows the key is good. A refusal of another kind —
// a quota, a rate limit, a bad request — says nothing about the key. A
// request the API calls malformed is the caller's to change.
async function post(url: string, body: JsonObject, timeoutMs: number, ctx: CallContext): Promise<JsonObject> {
  const key = secretAuthority(ctx).secrets[API_KEY];
  const time = AbortSignal.timeout(timeoutMs);
  // No answer, or not the whole of it (`arriving`).
  const lost = (error: unknown, arriving = false) =>
    new CapabilityError(
      'unavailable',
      ctx.signal?.aborted
        ? `The call to Perplexity was cancelled ${arriving ? 'while its answer was arriving' : 'before it answered'}.`
        : time.aborted
          ? `Perplexity did not ${arriving ? 'finish its answer' : 'answer'} within ${Math.round(timeoutMs / 1000)} seconds.`
          : `Perplexity ${arriving ? 'broke off its answer' : 'did not answer'}: ${reason(error)}`,
    );
  let response: Response;

  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctx.signal ? AbortSignal.any([ctx.signal, time]) : time,
    });
  } catch (error) {
    throw lost(error);
  }

  const text = await response.text().catch((error: unknown) => {
    throw lost(error, true);
  });

  if (!response.ok) {
    const { message, type } = refusalOf(text);

    if (response.status === 401 && (type === null || KEY_REFUSALS.has(type))) {
      secretsRefused(SERVICE, 'Perplexity refused the API key (HTTP 401)');

      throw new CapabilityError(
        'auth_required',
        'Perplexity refused the API key of the installation (HTTP 401): the operator has to enter it again.',
      );
    }

    if (response.status === 400) {
      throw new CapabilityError('invalid_input', `Perplexity refused the request: ${message}`);
    }

    const wait = response.status === 429 ? Number(response.headers.get('retry-after')) : NaN;

    throw new CapabilityError(
      'external_error',
      `Perplexity refused the request (HTTP ${response.status}): ${message}${Number.isFinite(wait) && wait > 0 ? ` Retry after ${wait} seconds.` : ''}`,
      { status: response.status },
    );
  }

  secretsAccepted(SERVICE);

  try {
    const parsed: unknown = JSON.parse(text);

    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as JsonObject;
    }
  } catch {
    // Told below.
  }

  throw new CapabilityError('external_error', 'Perplexity answered with something that is not a JSON object.');
}

const text = (value: unknown): string | null => (typeof value === 'string' && value !== '' ? value : null);
const object = (value: unknown): JsonObject => (value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonObject) : {});

// The list an answer of the API holds under a key: an answer without one
// does not fit the output type.
function listOf(answer: JsonObject, key: string): JsonObject[] {
  const list = answer[key];

  if (!Array.isArray(list)) {
    throw new CapabilityError('external_error', `Perplexity answered without \`${key}\`.`);
  }

  return list.map(object);
}

// ---------------------------------------------------------------------------
// search

// A day of a filter: the signature prints no formats, so the form is said
// in words and checked by its pattern.
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD.');

// A date as the API takes it in a filter: MM/DD/YYYY.
function filterDate(date: string): string {
  const [year, month, dayOfMonth] = date.split('-');

  return `${month}/${dayOfMonth}/${year}`;
}

function search(origin: string) {
  return capability({
    name: 'search',
    summary: 'Search the web and get ranked results with page excerpts',
    description:
      'Search the web and get a ranked list of pages: for each its title, URL, dates and an excerpt — the text of the page relevant to the query. One call takes up to five queries; their results come back as one list.',
    input: z.strictObject({
      queries: z.array(z.string().min(1)).min(1).max(5),
      maxResults: z.int().min(1).max(20).default(10).describe('Across all queries.'),
      maxTokensPerPage: z.int().min(128).max(8192).default(1024).describe('The length of each excerpt.'),
      searchType: z.enum(['web', 'fast']).default('web').describe('fast has lower latency and cost.'),
      domains: z.array(z.string()).max(200).optional().describe('Only these domains; a "-" prefix excludes a domain.'),
      languages: z.array(z.string().length(2)).max(20).optional().describe('ISO 639-1 codes: only pages in these languages.'),
      country: z.string().length(2).optional().describe('ISO 3166-1 alpha-2 code: results more relevant to the country.'),
      recency: z.enum(['hour', 'day', 'week', 'month', 'year']).optional().describe('Only pages published within this period.'),
      publishedAfter: day.optional(),
      publishedBefore: day.optional(),
      updatedAfter: day.optional(),
      updatedBefore: day.optional(),
    }),
    inputRules: [{ atMostOne: ['recency', 'publishedAfter'] }, { atMostOne: ['recency', 'publishedBefore'] }],
    output: z.strictObject({
      results: z.array(
        z.strictObject({
          title: z.string(),
          url: z.string(),
          excerpt: z.string().describe('Text of the page relevant to the query, not the whole page.'),
          publishedDate: z.string().nullable().describe('YYYY-MM-DD.'),
          updatedDate: z.string().nullable().describe('YYYY-MM-DD.'),
        }),
      ),
    }),
    async run(input, ctx) {
      const answer = await post(
        `${origin}/search`,
        {
          query: input.queries.length === 1 ? input.queries[0]! : input.queries,
          max_results: input.maxResults,
          max_tokens_per_page: input.maxTokensPerPage,
          search_type: input.searchType,
          ...(input.domains?.length ? { search_domain_filter: input.domains } : {}),
          ...(input.languages?.length ? { search_language_filter: input.languages } : {}),
          ...(input.country ? { country: input.country.toUpperCase() } : {}),
          ...(input.recency ? { search_recency_filter: input.recency } : {}),
          ...(input.publishedAfter ? { search_after_date_filter: filterDate(input.publishedAfter) } : {}),
          ...(input.publishedBefore ? { search_before_date_filter: filterDate(input.publishedBefore) } : {}),
          ...(input.updatedAfter ? { last_updated_after_filter: filterDate(input.updatedAfter) } : {}),
          ...(input.updatedBefore ? { last_updated_before_filter: filterDate(input.updatedBefore) } : {}),
        },
        SEARCH_TIMEOUT_MS,
        ctx,
      );

      return {
        results: listOf(answer, 'results').map(page => ({
          title: text(page.title) ?? '',
          url: text(page.url) ?? '',
          excerpt: text(page.snippet) ?? '',
          publishedDate: text(page.date),
          updatedDate: text(page.last_updated),
        })),
      };
    },
  });
}

// ---------------------------------------------------------------------------
// read

// The most tokens of passages the API returns for one page.
const MAX_PASSAGE_TOKENS = 32_768;

// A text cut at a number of characters, never inside a surrogate pair.
function cut(content: string, maxChars: number): { text: string; truncated: boolean } {
  if (content.length <= maxChars) {
    return { text: content, truncated: false };
  }

  const last = content.charCodeAt(maxChars - 1);

  return { text: content.slice(0, last >= 0xd800 && last <= 0xdbff ? maxChars - 1 : maxChars), truncated: true };
}

function read(origin: string) {
  return capability({
    name: 'read',
    summary: 'Read web pages by URL as Markdown text',
    description:
      'Get the text of web pages by their URLs, as Markdown. With `query`, only the passages of each page relevant to it come back. Each page has its own status: a page that could not be read comes back without text, the others keep theirs. Only public pages are reachable.',
    input: z.strictObject({
      urls: z.array(z.string()).min(1).max(10),
      query: z.string().min(1).max(1024).optional().describe('Return only the passages of each page relevant to this.'),
      inlineLinks: z.boolean().optional().describe('true: links stay in the text as [text](URL). Not with query.'),
      live: z.boolean().default(false).describe('true: fetch the page now. Otherwise a copy up to two days old may come back.'),
      maxCharsPerPage: z.int().min(1000).max(400_000).default(40_000).describe('A longer text is cut.'),
      timeoutSeconds: z.int().min(10).max(120).default(60).describe('For all the pages together.'),
    }),
    inputRules: [{ atMostOne: ['query', 'inlineLinks'] }],
    output: z.strictObject({
      pages: z.array(
        z.strictObject({
          url: z.string().describe('As it was passed.'),
          status: z.string().describe('ok, or why there is no text: bot_challenge, crawl_failed, crawl_timeout, no_text and the like.'),
          httpStatus: z.int().nullable().describe("The site's own answer, when it gave one."),
          finalUrl: z.string().nullable().describe('Where the content came from, after redirects.'),
          title: z.string().nullable(),
          publishedDate: z.string().nullable().describe('YYYY-MM-DD.'),
          fetchedAt: z.string().nullable().describe('ISO 8601: when this content was taken from the site.'),
          text: z.string().nullable().describe('null without content; with query also when no passage was found.'),
          truncated: z.boolean().describe('true: the text was cut at maxCharsPerPage.'),
        }),
      ),
    }),
    async run(input, ctx) {
      const answer = await post(
        `${origin}/v1/context`,
        {
          urls: input.urls,
          ...(input.query
            ? {
                formats: ['highlights'],
                highlights: { query: input.query, max_tokens_per_url: Math.min(MAX_PASSAGE_TOKENS, Math.ceil(input.maxCharsPerPage / 4)) },
              }
            : { formats: ['markdown'], ...(input.inlineLinks ? { markdown: { inline_links: true } } : {}) }),
          ...(input.live ? { max_age_seconds: 0 } : {}),
          timeout_ms: input.timeoutSeconds * 1000,
        },
        input.timeoutSeconds * 1000 + READ_GRACE_MS,
        ctx,
      );
      const results = listOf(answer, 'results');

      // One result per URL, in the order of the request: a URL the answer
      // has no result for was not read.
      return {
        pages: input.urls.map((url, index) => {
          const page = results[index] ?? {};
          const status = object(page.status);
          const metadata = object(page.metadata);
          const content = text(input.query ? page.highlights : page.markdown);
          const { text: kept, truncated } = content === null ? { text: null, truncated: false } : cut(content, input.maxCharsPerPage);

          return {
            url,
            status: text(status.type) ?? 'internal_error',
            httpStatus: typeof status.status_code === 'number' && Number.isInteger(status.status_code) ? status.status_code : null,
            finalUrl: text(metadata.source_url),
            title: text(metadata.title),
            publishedDate: text(metadata.published_date),
            fetchedAt: text(metadata.fetched_at),
            text: kept,
            truncated,
          };
        }),
      };
    },
  });
}

// The node over an endpoint: the API of Perplexity, or — in a test — a
// server of the test's own.
export function perplexityNode(origin: string = PERPLEXITY_API_URL): Node {
  return node({
    name: 'perplexity',
    summary: 'Perplexity: web search that returns pages with excerpts of their text, and reading web pages by URL as Markdown.',
    connection: {
      type: 'secret',
      service: SERVICE,
      summary: 'Web search and reading of web pages by Perplexity, on the API key of the installation.',
      secrets: [API_KEY],
    },
    children: [search(origin), read(origin)],
  });
}

export const perplexity = perplexityNode();
