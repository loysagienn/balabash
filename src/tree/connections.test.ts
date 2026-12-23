// The connections of the tree over the stand's database: the node
// `connections`, the connections port of the catalog over the app's
// connections layer, and the first node that lives on a connection —
// `perplexity`. Everything is called the way every caller reaches it:
// through a grant and the one path of a call (src/catalog).
//
// The tree of the test declares its own services next to the real nodes: an
// account service with a manual OAuth client and an identity probe
// (`mailbox`, several accounts), one the provider registers itself
// (`notes`, a single account) and Perplexity over a server of the test. The
// outside is local: an authorization server that renews tokens and an API
// that answers as Perplexity's does. No consent page is walked — an
// account becomes connected the way the callback leaves it, by its row.
//
// Run: npm test  (node:test, native type stripping — no build needed).

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { z } from 'zod';
import {
  CapabilityError,
  accountAuthority,
  buildCatalog,
  capability,
  computeGrant,
  describe as describeVertex,
  invokeCapability,
  node,
} from '../catalog/index.ts';
import type { Catalog, ConnectionsPort, ErrorKind, Grant } from '../catalog/index.ts';
import type { JsonObject } from '../core/contract.ts';
import { closeServer, listen, startStand } from '../test-support/stand.ts';
import type { Stand } from '../test-support/stand.ts';

const DOMAIN = 'console.test';

let stand: Stand;
let prisma: typeof import('../db/client.ts')['prisma'];
let layer: typeof import('../capabilities/connections/index.ts');
let secrets: typeof import('../capabilities/external-secrets.ts');
let catalog: Catalog;
let port: ConnectionsPort;
let outside: http.Server;
let origin: string;

type Value = Record<string, any>;

const caller = () => ({ workspaceId: stand.workspaceId, threadId: stand.mainThreadId, agentName: 'auth' });

// The grant as of now: what is connected decides which nodes it holds.
function grantNow(): Promise<Grant> {
  return computeGrant(catalog, { allows: () => true, actions: ['describe', 'call'] }, { caller: caller(), connections: port });
}

async function invoke(name: string, input: JsonObject = {}): Promise<Value> {
  return invokeCapability(await grantNow(), name, input, { connections: port }) as Promise<Value>;
}

async function refuses(call: Promise<unknown>, kind: ErrorKind, message: RegExp): Promise<void> {
  await assert.rejects(call, (error: unknown) => {
    assert.ok(error instanceof CapabilityError, `a CapabilityError, got ${String(error)}`);
    assert.equal(error.kind, kind, error.message);
    assert.match(error.message, message);

    return true;
  });
}

async function events(prefix: string) {
  const rows = await prisma.event.findMany({ where: { type: { startsWith: prefix } }, orderBy: { seq: 'asc' } });

  return rows.map(row => [row.type, row.targetThreadId ?? row.threadId, (row.payload as Value).account ?? (row.payload as Value).server]);
}

const requestIdOf = (url: string) => decodeURIComponent(new URL(url).pathname.split('/').pop() ?? '');

// An account as the OAuth callback leaves it: connected, with its tokens.
async function connect(service: string, account: string, tokens: Value): Promise<void> {
  await prisma.connection.update({
    where: { workspaceId_server_accountKey: { workspaceId: stand.workspaceId, server: service, accountKey: account } },
    data: { status: 'connected', tokens: { token_type: 'Bearer', obtained_at: new Date().toISOString(), ...tokens } },
  });
}

async function rowOf(service: string, account: string) {
  return prisma.connection.findUnique({
    where: { workspaceId_server_accountKey: { workspaceId: stand.workspaceId, server: service, accountKey: account } },
  });
}

// ---------------------------------------------------------------------------
// The outside: an authorization server and Perplexity's API

const seen: { refreshes: string[]; api: Array<{ authorization: string | undefined; path: string; body: Value }> } = {
  refreshes: [],
  api: [],
};
// How the API answers a request: a status with its body, or a bare status —
// a refusal in the API's own form.
let perplexity: (path: string, body: Value) => [number, Value] | number = () => 500;

async function bodyOf(request: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];

  for await (const chunk of request) {
    chunks.push(Buffer.from(chunk));
  }

  return Buffer.concat(chunks).toString('utf8');
}

function json(response: http.ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(value));
}

async function serve(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  const { pathname } = new URL(request.url ?? '/', origin);

  if (pathname === '/.well-known/oauth-authorization-server') {
    return json(response, 200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      response_types_supported: ['code'],
    });
  }

  // The identity of a key account: the key comes bare, "shop-key" is the
  // one the provider knows.
  if (pathname === '/shop/me') {
    return request.headers.authorization === 'shop-key'
      ? json(response, 200, { sid: 'shop-1', name: 'Shop One' })
      : json(response, 401, { error: 'unauthorized' });
  }

  if (pathname === '/token' && request.method === 'POST') {
    const refreshToken = new URLSearchParams(await bodyOf(request)).get('refresh_token') ?? '';

    seen.refreshes.push(refreshToken);

    if (refreshToken === 'good-refresh') {
      return json(response, 200, { access_token: `fresh-${seen.refreshes.length}`, token_type: 'Bearer', expires_in: 3600 });
    }

    // The server is down; it does not know the client; it does not honor
    // the refresh token.
    if (refreshToken === 'down-refresh') {
      response.writeHead(503).end('down');

      return;
    }

    return refreshToken === 'client-refresh'
      ? json(response, 401, { error: 'invalid_client', error_description: 'Unknown client' })
      : json(response, 400, { error: 'invalid_grant', error_description: 'Token has been revoked' });
  }

  if ((pathname === '/search' || pathname === '/v1/context') && request.method === 'POST') {
    const body = JSON.parse(await bodyOf(request)) as Value;

    seen.api.push({ authorization: request.headers.authorization, path: pathname, body });

    const answer = request.headers.authorization === 'Bearer key-1' ? perplexity(pathname, body) : 401;
    const [status, value] =
      typeof answer === 'number'
        ? [answer, { error: answer === 401 ? { message: 'Invalid API key provided.', type: 'invalid_api_key', code: 401 } : { message: 'refused', type: 'server_error', code: answer } }]
        : answer;

    return json(response, status, value);
  }

  response.writeHead(404).end();
}

// ---------------------------------------------------------------------------

before(async () => {
  stand = await startStand();
  process.env.CONSOLE_DOMAIN = DOMAIN;
  ({ prisma } = await import('../db/client.ts'));
  layer = await import('../capabilities/connections/index.ts');
  secrets = await import('../capabilities/external-secrets.ts');

  outside = http.createServer((request, response) => {
    serve(request, response).catch(error => json(response, 500, { error: String(error) }));
  });
  origin = `http://127.0.0.1:${(await listen(outside, 0, '127.0.0.1')).port}`;

  const { connections } = await import('./connections.ts');
  const { webNode } = await import('./web.ts');
  const { perplexityNode } = await import('./perplexity.ts');
  const services = await import('./services.ts');
  const token = () =>
    capability({
    name: 'token',
    summary: 'Say which access the call acts with',
    description: 'Say which access the call acts with.',
    input: z.strictObject({ rejected: z.string().optional() }),
    output: z.strictObject({ token: z.string() }),
    run: async (input, ctx) => ({ token: await accountAuthority(ctx).accessToken(input.rejected) }),
    });

  catalog = buildCatalog({
    summary: 'The tree of the test.',
    children: [
      connections,
      node({
        name: 'mailbox',
        summary: 'A mailbox of the user.',
        connection: {
          type: 'account',
          service: 'mailbox',
          summary: 'Mail of the user.',
          setup: 'Register an app at the provider.',
          oauth: {
            url: origin,
            clientRegistration: 'manual',
            scope: 'mail',
            identityProbe: { url: `${origin}/me`, idField: 'id' },
          },
        },
        children: [token()],
      }),
      node({
        name: 'notes',
        summary: 'Notes of the user.',
        connection: {
          type: 'account',
          service: 'notes',
          summary: 'Notes of the user.',
          oauth: { url: origin, clientRegistration: 'dynamic' },
        },
        children: [token()],
      }),
      node({
        name: 'shop',
        summary: 'A shop of the user.',
        connection: {
          type: 'account',
          service: 'shop',
          summary: 'Shop of the user.',
          key: {
            label: 'API token',
            instructions: 'Create it in the cabinet.',
            identityProbe: { url: `${origin}/shop/me`, idField: 'sid', labelField: 'name', authScheme: 'none' },
          },
        },
        children: [token()],
      }),
      webNode(),
      perplexityNode(origin),
    ],
  }).catalog;
  services.registerServices(catalog.root);
  port = services.connectionsPort();
});

after(async () => {
  await closeServer(outside);
  await stand.stop();
});

describe('connections: what can be connected', () => {
  test('lists the services of the tree with their state; a node waits for its connection', async () => {
    assert.deepEqual(await invoke('connections_list'), {
      accountServices: [
        { service: 'mailbox', summary: 'Mail of the user.', authorizedBy: 'oauth', oauthClient: 'missing', multipleAccounts: true, accounts: [] },
        { service: 'notes', summary: 'Notes of the user.', authorizedBy: 'oauth', oauthClient: 'dynamic', multipleAccounts: false, accounts: [] },
        { service: 'shop', summary: 'Shop of the user.', authorizedBy: 'key', oauthClient: 'none', multipleAccounts: true, accounts: [] },
      ],
      installationServices: [
        {
          service: 'perplexity',
          summary: 'Web search and reading of web pages by Perplexity, on the API key of the installation.',
          secretNames: ['PERPLEXITY_API_KEY'],
          status: 'secrets_missing',
          error: null,
        },
      ],
    });

    const grant = await grantNow();

    assert.equal(grant.vertices.has('connections'), true);
    assert.equal(grant.vertices.has('mailbox'), false);
    assert.equal(grant.vertices.has('perplexity'), false);
    assert.equal(grant.vertices.has('web_get'), true);
  });

  test('a service authorized by key: the link is the form of the account’s row, the node appears with the account and its calls act with the key', async () => {
    await refuses(invoke('connections_request_oauth_client', { service: 'shop' }), 'invalid_input', /is authorized by a key the user enters: there is no OAuth client/);
    assert.equal((await grantNow()).vertices.has('shop'), false);

    const link = await invoke('connections_authorize', { service: 'shop' });
    const id = requestIdOf(link.url);

    assert.match(link.url, /^https:\/\/console\.test\/secrets\/[^?]+\?ws=/);
    assert.deepEqual(link.account, { account: 'default', name: 'shop', identity: null, status: 'pending' });
    assert.deepEqual(await layer.getAccountKeyRequest(stand.workspaceId, id), { id, server: 'shop', label: 'API token', instructions: 'Create it in the cabinet.' });

    await assert.rejects(layer.provisionAccountKey(stand.workspaceId, id, 'not-the-key'), /shop refused the key \(HTTP 401\)/);
    await layer.provisionAccountKey(stand.workspaceId, id, 'shop-key');

    assert.deepEqual((await invoke('connections_list')).accountServices[2].accounts, [{ account: 'default', name: 'shop', identity: 'Shop One', status: 'connected' }]);
    assert.equal((await grantNow()).vertices.has('shop'), true);
    assert.deepEqual(await invoke('shop_token', { account: 'default' }), { token: 'shop-key' });

    // The provider refuses the key on a call: the account waits for a new one.
    await refuses(invoke('shop_token', { account: 'default', rejected: 'shop-key' }), 'auth_required', /can no longer act: shop no longer accepts the key of the account/);
    assert.equal((await rowOf('shop', 'default'))?.status, 'reauthorization_required');

    const again = await invoke('connections_authorize', { service: 'shop' });

    assert.equal(requestIdOf(again.url), id, 're-authorized in its own row');
    await layer.provisionAccountKey(stand.workspaceId, id, 'shop-key');
    assert.deepEqual(await invoke('shop_token', { account: 'default' }), { token: 'shop-key' });
    assert.deepEqual((await events('connection.')).filter(event => event[2] === 'default' && event[0] !== 'connection.pending').slice(-3), [
      ['connection.completed', stand.mainThreadId, 'default'],
      ['connection.reauthorization_required', stand.mainThreadId, 'default'],
      ['connection.completed', stand.mainThreadId, 'default'],
    ]);
  });

  test('the OAuth client of the installation is asked for through a link; a service without one authorizes nobody', async () => {
    await refuses(invoke('connections_authorize', { service: 'mailbox' }), 'conflict', /needs installation OAuth client credentials/);
    await refuses(invoke('connections_request_oauth_client', { service: 'drive' }), 'not_found', /^There is no account service "drive"\. Account services: mailbox, notes, shop\.$/);
    await refuses(invoke('connections_request_oauth_client', { service: 'notes' }), 'invalid_input', /registers its OAuth client at the provider itself/);

    const asked = await invoke('connections_request_oauth_client', { service: 'mailbox' });

    assert.match(asked.url, /^https:\/\/console\.test\/secrets\/[^?]+\?ws=/);
    assert.deepEqual([asked.replacing, asked.setup], [false, 'Register an app at the provider.']);

    await layer.provisionOauthClient(stand.workspaceId, requestIdOf(asked.url), 'client-1', 'secret-1');

    assert.equal((await invoke('connections_request_oauth_client', { service: 'mailbox' })).replacing, true);
    assert.equal((await invoke('connections_list')).accountServices[0].oauthClient, 'provisioned');
    assert.deepEqual(await events('oauth_client.'), [
      ['oauth_client.requested', stand.mainThreadId, 'mailbox'],
      ['oauth_client.provisioned', stand.mainThreadId, 'mailbox'],
      ['oauth_client.requested', stand.mainThreadId, 'mailbox'],
    ]);
  });
});

describe('connections: the accounts of a service', () => {
  test('a link for the first account, for one more by its name, for an existing one by its address', async () => {
    const first = await invoke('connections_authorize', { service: 'mailbox' });

    assert.match(first.url, /^https:\/\/console\.test\/connect\/mailbox\?nonce=/);
    assert.ok(Date.parse(first.expiresAt) > Date.now());
    assert.deepEqual(first.account, { account: 'default', name: 'mailbox', identity: null, status: 'pending' });

    const mailbox = await describeVertex(await grantNow(), { name: 'mailbox' }, { connections: port });
    assert.ok(mailbox.kind === 'node');
    assert.deepEqual(mailbox.accounts, [first.account]);
    await refuses(invoke('mailbox_token', { account: 'default' }), 'auth_required', /is not connected \(pending\)/);

    // The only account is the one a link without an address is for.
    assert.equal((await invoke('connections_authorize', { service: 'mailbox' })).account.account, 'default');

    const second = await invoke('connections_authorize', { service: 'mailbox', name: ' Work mail ' });

    assert.deepEqual(second.account, { account: 'work-mail', name: 'Work mail', identity: null, status: 'pending' });
    assert.deepEqual((await invoke('connections_authorize', { service: 'mailbox', account: 'work-mail' })).account, second.account);
    assert.deepEqual(
      (await port.accounts(stand.workspaceId, 'mailbox')).map(account => account.account),
      ['default', 'work-mail'],
    );
    assert.deepEqual((await events('connection.')).at(-1), ['connection.pending', stand.mainThreadId, 'work-mail']);
  });

  test('refuses a link nobody can tell the account of', async () => {
    const call = (input: JsonObject) => invoke('connections_authorize', { service: 'mailbox', ...input });

    await refuses(call({}), 'invalid_input', /^"mailbox" has several accounts: pass account .* Accounts: default — "mailbox", pending; work-mail — "Work mail", pending\.$/);
    await refuses(call({ account: 'home' }), 'not_found', /^No account "home" in "mailbox"\. Accounts: default/);
    await refuses(call({ account: 'default', name: 'Home' }), 'invalid_input', /at most one of: account, name/i);
    await refuses(call({ name: '  ' }), 'invalid_input', /^name is blank/);
    await refuses(call({ name: 'work MAIL' }), 'conflict', /Name "work MAIL" is already used by account "work-mail"/);
    await refuses(invoke('connections_authorize', { service: 'drive' }), 'not_found', /^There is no account service "drive"/);

    // A service without an identity probe holds one account.
    await invoke('connections_authorize', { service: 'notes' });
    await refuses(invoke('connections_authorize', { service: 'notes', name: 'Second' }), 'conflict', /holds at most one connected account/);
  });

  test('renames an account and disconnects it; the address stays, then becomes free', async () => {
    const renamed = await invoke('connections_rename', { service: 'mailbox', account: 'work-mail', name: 'Office' });

    assert.deepEqual(renamed, {
      account: { account: 'work-mail', name: 'Office', identity: null, status: 'pending' },
      previousName: 'Work mail',
    });
    await refuses(invoke('connections_rename', { service: 'mailbox', account: 'work-mail', name: 'MAILBOX' }), 'conflict', /Name "MAILBOX" is already used by account "default"/);
    await refuses(invoke('connections_rename', { service: 'mailbox', account: 'home', name: 'Home' }), 'not_found', /No account "home" of "mailbox"/);
    await refuses(invoke('connections_rename', { service: 'mailbox', account: 'default', name: ' ' }), 'invalid_input', /^name is blank/);

    assert.deepEqual(await invoke('connections_disconnect', { service: 'notes', account: 'default' }), { name: 'notes' });
    await refuses(invoke('connections_disconnect', { service: 'notes', account: 'default' }), 'not_found', /No account "default" of "notes"/);
    assert.deepEqual(await port.accounts(stand.workspaceId, 'notes'), []);
    assert.deepEqual((await events('connection.')).slice(-2), [
      ['connection.renamed', stand.mainThreadId, 'work-mail'],
      ['connection.disconnected', stand.mainThreadId, 'default'],
    ]);
  });
});

describe('the authority of an account', () => {
  test('a call acts with the access of the account it names, renewed when the provider refuses it', async () => {
    await connect('mailbox', 'default', { access_token: 'home-1', refresh_token: 'good-refresh', expires_in: 3600 });
    await connect('mailbox', 'work-mail', { access_token: 'work-1', refresh_token: 'good-refresh', expires_in: 3600 });

    assert.equal((await grantNow()).vertices.has('mailbox_token'), true);
    assert.deepEqual(await invoke('mailbox_token', { account: 'default' }), { token: 'home-1' });
    assert.deepEqual(await invoke('mailbox_token', { account: 'work-mail' }), { token: 'work-1' });
    assert.deepEqual(seen.refreshes, []);

    // The provider has just refused the token: the answer is a new one, and
    // it is the one stored. A token another call has renewed meanwhile is
    // answered without a second exchange.
    assert.deepEqual(await invoke('mailbox_token', { account: 'default', rejected: 'home-1' }), { token: 'fresh-1' });
    assert.deepEqual(await invoke('mailbox_token', { account: 'default', rejected: 'home-1' }), { token: 'fresh-1' });
    assert.deepEqual(await invoke('mailbox_token', { account: 'default' }), { token: 'fresh-1' });
    assert.deepEqual(seen.refreshes, ['good-refresh']);
    assert.deepEqual(await invoke('mailbox_token', { account: 'work-mail' }), { token: 'work-1' });

    // A token about to expire is renewed before it is handed out.
    await connect('mailbox', 'work-mail', {
      access_token: 'work-old',
      refresh_token: 'good-refresh',
      expires_in: 3600,
      obtained_at: new Date(Date.now() - 3_590_000).toISOString(),
    });
    assert.deepEqual(await invoke('mailbox_token', { account: 'work-mail' }), { token: 'fresh-2' });
  });

  test('an account whose authorization is gone answers auth_required and waits for the user', async () => {
    await connect('mailbox', 'work-mail', { access_token: 'work-2', refresh_token: 'dead-refresh', expires_in: 3600 });

    await refuses(
      invoke('mailbox_token', { account: 'work-mail', rejected: 'work-2' }),
      'auth_required',
      /^The account "work-mail" of "mailbox" can no longer act: the provider no longer honors the refresh token \(Token has been revoked\)\. The user has to authorize it again\.$/,
    );
    assert.equal((await rowOf('mailbox', 'work-mail'))?.status, 'reauthorization_required');
    assert.deepEqual((await events('connection.')).at(-1), ['connection.reauthorization_required', stand.mainThreadId, 'work-mail']);

    // The path of a call refuses the account from now on, before any action.
    await refuses(invoke('mailbox_token', { account: 'work-mail' }), 'auth_required', /is not connected \(reauthorization_required\)/);
    assert.deepEqual(await invoke('mailbox_token', { account: 'default' }), { token: 'fresh-1' });
  });

  test('a token that could not be renewed goes out only while it lives; a refused client of the installation is not the account', async () => {
    const aged = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
    const stored = (refresh: string, age: number) =>
      connect('mailbox', 'default', { access_token: 'home-2', refresh_token: refresh, expires_in: 3600, obtained_at: aged(age) });
    const call = (input: JsonObject = {}) => invoke('mailbox_token', { account: 'default', ...input });
    const exchanges = () => seen.refreshes.length;
    let before = exchanges();

    // About to expire and the authorization server is down: the token still
    // lives and goes out, and the next call does not ask the server again.
    await stored('down-refresh', 3590);
    assert.deepEqual(await call(), { token: 'home-2' });
    assert.deepEqual(await call(), { token: 'home-2' });
    assert.equal(exchanges(), before + 1);

    // Expired: no token to act with, and the account is not judged.
    await stored('down-refresh', 3700);
    await refuses(call(), 'unavailable', /^The access token of the account "default" of "mailbox" could not be renewed: /);
    assert.equal(exchanges(), before + 2);
    assert.equal((await rowOf('mailbox', 'default'))?.status, 'connected');

    // The provider refuses the client of the installation — ahead of the
    // expiry and after a refused token alike: the account stays connected.
    const journal = await events('connection.');

    await stored('client-refresh', 3700);
    await refuses(call(), 'auth_required', /^No account of "mailbox" can renew its access: the provider refused the OAuth client of the installation \(Unknown client\)\. The operator has to put the OAuth client of the installation right; the account "default" stays connected\.$/);
    await refuses(call({ rejected: 'home-2' }), 'auth_required', /the provider refused the OAuth client of the installation/);
    assert.equal((await rowOf('mailbox', 'default'))?.status, 'connected');
    assert.deepEqual(await events('connection.'), journal);

    // An expired token whose refresh token is dead: the authorization is
    // gone, without a call to the provider's API in between.
    before = exchanges();
    await stored('dead-refresh', 3700);
    await refuses(call(), 'auth_required', /^The account "default" of "mailbox" can no longer act: the provider no longer honors the refresh token/);
    assert.equal(exchanges(), before + 1);
    assert.equal((await rowOf('mailbox', 'default'))?.status, 'reauthorization_required');
    assert.deepEqual((await events('connection.')).at(-1), ['connection.reauthorization_required', stand.mainThreadId, 'default']);
  });
});

test('a refused dynamic client is discarded so the next sign-in registers it anew', async () => {
  await invoke('connections_authorize', { service: 'notes' });
  await connect('notes', 'default', { access_token: 'old', refresh_token: 'client-refresh' });
  await prisma.oauthClient.create({ data: { server: 'notes', clientInformation: { client_id: 'forgotten' } } });
  await refuses(invoke('notes_token', { account: 'default', rejected: 'old' }), 'auth_required', /new sign-in registers it/);
  assert.equal((await rowOf('notes', 'default'))?.status, 'reauthorization_required');
  assert.equal(await prisma.oauthClient.count({ where: { server: 'notes' } }), 0);
  const link = await invoke('connections_authorize', { service: 'notes', account: 'default' });
  assert.match(link.url, /connect\/notes/);
});

describe('the secrets of the installation and perplexity', () => {
  test('the secrets are entered through a link; the node appears with them and acts with them', async () => {
    await refuses(invoke('connections_request_secret', { service: 'mailbox' }), 'not_found', /^There is no installation service "mailbox" that takes secrets\. Installation services: perplexity\.$/);

    const asked = await invoke('connections_request_secret', { service: 'perplexity' });

    assert.match(asked.url, /^https:\/\/console\.test\/secrets\/[^?]+\?ws=/);
    await secrets.provisionExternalServerSecrets(stand.workspaceId, requestIdOf(asked.url), { PERPLEXITY_API_KEY: 'key-1' });

    assert.equal((await invoke('connections_list')).installationServices[0].status, 'connected');
    assert.equal((await grantNow()).vertices.has('perplexity_search'), true);

    // A search: the results are data, a date the API leaves out is null, a
    // date of a filter goes out the way the API takes it.
    perplexity = () => [200, { id: 'r1', results: [{ title: 'A page', url: 'https://a.test', snippet: 'An excerpt', date: '2026-01-02' }] }];

    assert.deepEqual(await invoke('perplexity_search', { queries: ['kites'], recency: 'week', updatedAfter: '2026-01-31', country: 'de' }), {
      results: [{ title: 'A page', url: 'https://a.test', excerpt: 'An excerpt', publishedDate: '2026-01-02', updatedDate: null }],
    });
    assert.deepEqual(seen.api.at(-1), {
      authorization: 'Bearer key-1',
      path: '/search',
      body: {
        query: 'kites',
        max_results: 10,
        max_tokens_per_page: 1024,
        search_type: 'web',
        country: 'DE',
        search_recency_filter: 'week',
        last_updated_after_filter: '01/31/2026',
      },
    });

    // Several queries go out as a list, in one request.
    await invoke('perplexity_search', { queries: ['kites', 'kite spots'], maxResults: 20, domains: ['a.test', '-b.test'], publishedBefore: '2026-02-01' });
    assert.deepEqual(seen.api.at(-1)?.body, {
      query: ['kites', 'kite spots'],
      max_results: 20,
      max_tokens_per_page: 1024,
      search_type: 'web',
      search_domain_filter: ['a.test', '-b.test'],
      search_before_date_filter: '02/01/2026',
    });
    await refuses(invoke('perplexity_search', { queries: ['kites'], maxResults: 50 }), 'invalid_input', /maxResults/);
    await refuses(invoke('perplexity_search', { queries: ['kites'], recency: 'week', publishedAfter: '2026-01-01' }), 'invalid_input', /at most one of: recency, publishedAfter/);
    await refuses(invoke('perplexity_search', { queries: ['kites'], publishedAfter: '01/31/2026' }), 'invalid_input', /publishedAfter/);

    // A read: one page per URL in the order asked; a page the site did not
    // give has its status and no text, a long text is cut.
    perplexity = () => [
      200,
      {
        request_id: 'r2',
        results: [
          {
            url: 'https://a.test',
            markdown: 'x'.repeat(1200),
            metadata: { source_url: 'https://a.test/', title: 'A page', published_date: '2026-01-02', fetched_at: '2026-01-03T00:00:00Z', origin: 'cached' },
            status: { type: 'ok', status_code: 200 },
          },
          { url: 'https://b.test', status: { type: 'bot_challenge', status_code: 403 } },
        ],
        usage: { fetched_urls: 1 },
      },
    ];

    assert.deepEqual(await invoke('perplexity_read', { urls: ['https://a.test', 'https://b.test'], maxCharsPerPage: 1000, live: true, inlineLinks: true }), {
      pages: [
        {
          url: 'https://a.test',
          status: 'ok',
          httpStatus: 200,
          finalUrl: 'https://a.test/',
          title: 'A page',
          publishedDate: '2026-01-02',
          fetchedAt: '2026-01-03T00:00:00Z',
          text: 'x'.repeat(1000),
          truncated: true,
        },
        {
          url: 'https://b.test',
          status: 'bot_challenge',
          httpStatus: 403,
          finalUrl: null,
          title: null,
          publishedDate: null,
          fetchedAt: null,
          text: null,
          truncated: false,
        },
      ],
    });
    assert.deepEqual(seen.api.at(-1), {
      authorization: 'Bearer key-1',
      path: '/v1/context',
      body: { urls: ['https://a.test', 'https://b.test'], formats: ['markdown'], markdown: { inline_links: true }, max_age_seconds: 0, timeout_ms: 60000 },
    });

    // With a query the passages about it come back instead of the page.
    perplexity = () => [200, { request_id: 'r3', results: [{ url: 'https://a.test', highlights: 'The wind', metadata: { source_url: 'https://a.test/' }, status: { type: 'ok', status_code: 200 } }] }];

    const [passages] = (await invoke('perplexity_read', { urls: ['https://a.test'], query: 'wind', timeoutSeconds: 30 })).pages;

    assert.deepEqual([passages.status, passages.text, passages.truncated], ['ok', 'The wind', false]);
    assert.deepEqual(seen.api.at(-1)?.body, {
      urls: ['https://a.test'],
      formats: ['highlights'],
      highlights: { query: 'wind', max_tokens_per_url: 10000 },
      timeout_ms: 30000,
    });
    await refuses(invoke('perplexity_read', { urls: ['https://a.test'], query: 'wind', inlineLinks: true }), 'invalid_input', /at most one of: query, inlineLinks/);
    await refuses(invoke('perplexity_read', { urls: [] }), 'invalid_input', /urls/);
  });

  test('a refusal of the API, a refused key and a silent API are different errors', async () => {
    const search = () => invoke('perplexity_search', { queries: ['x'] });

    perplexity = () => [429, { error: { message: 'Rate limit exceeded, please try again later.', type: 'rate_limit_exceeded', code: 429 } }];
    await refuses(search(), 'external_error', /^Perplexity refused the request \(HTTP 429\): Rate limit exceeded, please try again later\.$/);

    // A request the API calls malformed is the caller's to change.
    perplexity = () => [400, { error: { message: 'invalid country code', type: 'invalid_country_code', code: 400 } }];
    await refuses(search(), 'invalid_input', /^Perplexity refused the request: invalid country code$/);

    perplexity = () => [200, { id: 'r' }];
    await refuses(search(), 'external_error', /^Perplexity answered without `results`\.$/);
    await refuses(invoke('perplexity_read', { urls: ['https://a.test'] }), 'external_error', /^Perplexity answered without `results`\.$/);

    perplexity = () => 401;
    await refuses(search(), 'auth_required', /^Perplexity refused the API key of the installation \(HTTP 401\): the operator has to enter it again\.$/);

    perplexity = () => 403;
    await refuses(search(), 'external_error', /^Perplexity refused the request \(HTTP 403\)/);

    perplexity = () => 500;
    await refuses(search(), 'external_error', /^Perplexity refused the request \(HTTP 500\)/);

    const cancelled = AbortSignal.abort();

    await refuses(
      invokeCapability(await grantNow(), 'perplexity_search', { queries: ['x'] }, { connections: port, signal: cancelled }),
      'unavailable',
      /^The call to Perplexity was cancelled/,
    );
  });

  test('a key the server refused shows in the list until a call is let in or the key is entered again', async () => {
    const state = async () => {
      const { status, error } = (await invoke('connections_list')).installationServices[0];

      return [status, error];
    };
    const refuse = async () => {
      perplexity = () => 401;
      await refuses(invoke('perplexity_search', { queries: ['x'] }), 'auth_required', /refused the API key/);
    };

    await refuse();
    assert.deepEqual(await state(), ['failed', 'Perplexity refused the API key (HTTP 401)']);
    assert.equal((await grantNow()).vertices.has('perplexity_search'), true);

    // A refusal of another kind says nothing about the key: a failed
    // server, and an account without credit, which the API refuses with 401
    // as well.
    perplexity = () => 500;
    await refuses(invoke('perplexity_search', { queries: ['x'] }), 'external_error', /HTTP 500/);
    assert.deepEqual((await state())[0], 'failed');

    perplexity = () => [200, { id: 'r', results: [] }];
    assert.deepEqual(await invoke('perplexity_search', { queries: ['x'] }), { results: [] });
    assert.deepEqual(await state(), ['connected', null]);

    perplexity = () => [401, { error: { message: 'You exceeded your current quota.', type: 'insufficient_quota', code: 401 } }];
    await refuses(invoke('perplexity_search', { queries: ['x'] }), 'external_error', /^Perplexity refused the request \(HTTP 401\): You exceeded your current quota\.$/);
    assert.deepEqual(await state(), ['connected', null]);

    await refuse();
    assert.deepEqual(await state(), ['failed', 'Perplexity refused the API key (HTTP 401)']);

    const asked = await invoke('connections_request_secret', { service: 'perplexity' });

    await secrets.provisionExternalServerSecrets(stand.workspaceId, requestIdOf(asked.url), { PERPLEXITY_API_KEY: 'key-1' });
    assert.deepEqual(await state(), ['connected', null]);
  });

  test('forgotten secrets disconnect the service for everyone: the node is cut, a call under an older grant is refused', async () => {
    const before = await grantNow();
    const calls = seen.api.length;

    assert.deepEqual(await invoke('connections_forget_secret', { service: 'perplexity' }), { deleted: 1 });
    assert.equal((await invoke('connections_list')).installationServices[0].status, 'secrets_missing');
    assert.equal((await grantNow()).vertices.has('perplexity'), false);
    await refuses(
      invokeCapability(before, 'perplexity_search', { queries: ['x'] }, { connections: port }),
      'auth_required',
      /^The installation secrets of "perplexity" are not entered \(PERPLEXITY_API_KEY\): the operator has to enter them\.$/,
    );
    assert.equal(seen.api.length, calls);
    await refuses(invoke('connections_forget_secret', { service: 'unknown-service' }), 'not_found', /^There is no installation service "unknown-service"/);
  });
});

test('a credential request projects the issuing task into the snapshot and clears it on reissue by an agent', async () => {
  const { readOpenSecretRequests } = await import('../capabilities/secret-requests.ts');
  const input = { service: 'mailbox' };
  const task = { task: 'setup', runId: 'setup-run', ended: new AbortController().signal };
  await invokeCapability(await grantNow(), 'connections_request_oauth_client', input, { connections: port, program: task });
  const [request] = (await readOpenSecretRequests(stand.workspaceId)).filter(row => row.server === 'mailbox');
  const record = await prisma.event.findFirstOrThrow({ where: { type: 'oauth_client.requested' }, orderBy: { seq: 'desc' } });
  assert.deepEqual([request?.taskSlug, request?.agent, record.actor, record.taskRunId], ['setup', null, 'task', task.runId]);
  await invoke('connections_request_oauth_client', input);
  const renewed = (await readOpenSecretRequests(stand.workspaceId)).find(row => row.id === request?.id);
  assert.deepEqual([renewed?.taskSlug, renewed?.agent], [undefined, 'coordinator']);
});
