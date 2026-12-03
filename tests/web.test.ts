import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer, request, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApiError, operationKey, type Client } from '../src/payments/client.ts';
import { USDC_MINT } from '../src/payments/values.ts';
import { createHandler, type WebDeps } from '../examples/stablecoin-ops-desk/handler.ts';
import { createJournal } from '../examples/stablecoin-ops-desk/journal.ts';

const owner = 'So11111111111111111111111111111111111111112';
const payee = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';
const other = '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin';
const sig = '1'.repeat(64);
const wallet = { custodyId: 'cwlt_1', providerId: 'privy_1', address: owner, canExecute: true };
const SECRET = 'sf_super-secret-key';

interface Call {
  route: string;
  body: unknown;
  key: string | undefined;
}
function fakeSdp(usdc = '5000000') {
  const calls: Call[] = [];
  let transferStatus = 'processing';
  let sendFails: Error | null = null;
  const client: Client = {
    async get(path) {
      calls.push({ route: `GET ${path}`, body: undefined, key: undefined });
      if (path === '/v1/payments/wallets/privy_1/balances')
        return {
          walletBalances: {
            walletId: 'privy_1',
            address: owner,
            balances: [{ mint: USDC_MINT, decimals: 6, amount: usdc }],
          },
        };
      if (path === '/v1/payments/transfers/xfr1') return { transfer: transfer(transferStatus) };
      throw new Error(`unexpected ${path}`);
    },
    async post(path, body, key) {
      calls.push({ route: `POST ${path}`, body, key });
      if (sendFails) throw sendFails;
      return { transfer: transfer('processing') };
    },
  };
  return {
    client,
    calls,
    sends: () => calls.filter((c) => c.route === 'POST /v1/payments/transfers/execute'),
    settle: () => (transferStatus = 'confirmed'),
    failNextSend: (e: Error) => (sendFails = e),
  };
}
const transfer = (status: string) => ({
  id: 'xfr1',
  status,
  signature: sig,
  error: null,
  source: owner,
  destination: payee,
  token: USDC_MINT,
  amount: '0.1',
});

interface Reply {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
  json: () => any;
}
async function harness(overrides: Partial<WebDeps> = {}, usdc?: string) {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-web-'));
  const sdp = fakeSdp(usdc);
  let tokens = 0;
  const handler = createHandler({
    client: sdp.client,
    wallet,
    journal: createJournal(dir),
    publicDir: new URL('../examples/stablecoin-ops-desk/public/', import.meta.url),
    newToken: () => `token-${++tokens}`,
    fetcher: async () => new Response(JSON.stringify({ id: 1, result: null })),
    ...overrides,
  });
  const server: Server = createServer((req, res) => void handler(req, res));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  const call = (
    method: string,
    path: string,
    options: { headers?: Record<string, string>; body?: string | object } = {},
  ) =>
    new Promise<Reply>((resolve, reject) => {
      const payload =
        options.body === undefined
          ? undefined
          : typeof options.body === 'string'
            ? options.body
            : JSON.stringify(options.body);
      const req = request(
        { host: '127.0.0.1', port, method, path, headers: options.headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              text,
              json: () => JSON.parse(text),
            });
          });
        },
      );
      req.on('error', reject);
      req.end(payload);
    });
  const post = (path: string, body: object, headers: Record<string, string> = {}) =>
    call('POST', path, {
      body,
      headers: {
        Origin: `http://127.0.0.1:${port}`,
        'Content-Type': 'application/json',
        ...headers,
      },
    });
  return {
    dir,
    sdp,
    call,
    post,
    port,
    journal: createJournal(dir),
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      await rm(dir, { recursive: true, force: true });
    },
  };
}
const send = { reference: 'demo-001', destination: payee, amount: '0.10' };

test('only the allowlisted application assets are served, under a strict policy', async () => {
  const web = await harness();
  try {
    for (const path of ['/', '/guide/', '/app.js', '/styles.css', '/assets/approval-gates.png']) {
      const reply = await web.call('GET', path);
      assert.equal(reply.status, 200, path);
      assert.match(String(reply.headers['content-security-policy']), /default-src 'none'/);
      assert.equal(reply.headers['access-control-allow-origin'], undefined);
    }
    assert.match((await web.call('GET', '/')).text, /Stablecoin Ops Desk/);
    const guide = (await web.call('GET', '/guide/')).text;
    assert.match(guide, /Build the future/);
    assert.match(guide, /Agentic payments/);
    assert.match(guide, /Commercial or deployment potential/);
    assert.match(guide, /500 USDC/);
    for (const path of ['/', '/examples/approval-workspace/']) {
      assert.match((await web.call('GET', path)).text, /href="\/guide\/"/);
    }
    for (const path of [
      '/.env',
      '/../.env',
      '/examples/stablecoin-ops-desk/server.ts',
      '//etc/passwd',
      '/api',
    ])
      assert.equal((await web.call('GET', path)).status, 404, path);
  } finally {
    await web.close();
  }
});

test('other hosts, origins and content types are refused', async () => {
  const web = await harness();
  try {
    const rebound = await web.call('GET', '/api/state', { headers: { Host: 'evil.example' } });
    assert.equal(rebound.status, 403);
    const endpoint = '/api/send/preview';
    const noOrigin = await web.call('POST', endpoint, {
      body: send,
      headers: { 'Content-Type': 'application/json' },
    });
    assert.equal(noOrigin.status, 403);
    assert.equal((await web.post(endpoint, send, { Origin: 'http://evil.example' })).status, 403);
    assert.equal((await web.post(endpoint, send, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
    assert.equal((await web.post(endpoint, send, { 'Content-Type': 'text/plain' })).status, 415);
    assert.equal((await web.call('DELETE', '/api/state')).status, 405);
    const huge = await web.call('POST', endpoint, {
      body: JSON.stringify({ filler: 'x'.repeat(10_000) }),
      headers: { Origin: `http://127.0.0.1:${web.port}`, 'Content-Type': 'application/json' },
    });
    assert.equal(huge.status, 413);
    assert.equal(web.sdp.calls.length, 0);
  } finally {
    await web.close();
  }
});

test('state shows the wallet and never the key', async () => {
  const web = await harness();
  try {
    const reply = await web.call('GET', '/api/state');
    assert.deepEqual(reply.json().wallet, { address: owner, usdc: '5.000000' });
    assert.equal(reply.json().network, 'devnet');
    assert.ok(!reply.text.includes(SECRET));
  } finally {
    await web.close();
  }
});

test('a preview sends nothing and issues one approval', async () => {
  const web = await harness();
  try {
    const reply = await web.post('/api/send/preview', send);
    assert.equal(reply.status, 200);
    assert.equal(reply.json().token, 'token-1');
    assert.deepEqual(reply.json().preview, {
      reference: 'demo-001',
      destination: payee,
      amount: '0.100000',
      from: owner,
      available: '5.000000',
      ok: true,
      notes: [],
      repeat: false,
    });
    assert.equal(web.sdp.sends().length, 0);
    assert.deepEqual(await readdir(web.dir), []);
    const bad = await web.post('/api/send/preview', { ...send, destination: 'nope' });
    assert.equal(bad.status, 400);
    assert.match(bad.json().error, /^Recipient:/);
    assert.match(
      (await web.post('/api/send/preview', { ...send, amount: '1e3' })).json().error,
      /^Amount:/,
    );
    assert.match(
      (await web.post('/api/send/preview', { ...send, reference: '../x' })).json().error,
      /^Reference:/,
    );
  } finally {
    await web.close();
  }
});

test('approval sends the previewed payment once and records it first', async () => {
  const web = await harness();
  try {
    const { token } = (await web.post('/api/send/preview', send)).json();
    const reply = await web.post('/api/send/execute', {
      token,
      destination: other,
      amount: '99',
      reference: 'swapped',
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.json().operation.reference, 'demo-001');
    assert.equal(web.sdp.sends().length, 1);
    assert.deepEqual(web.sdp.sends()[0], {
      route: 'POST /v1/payments/transfers/execute',
      body: {
        sourceCustodyWalletId: 'cwlt_1',
        destination: payee,
        token: USDC_MINT,
        amount: '0.100000',
        memo: 'demo-001',
      },
      key: operationKey('transfer', 'cwlt_1', 'demo-001'),
    });
    const record = await web.journal.read('demo-001');
    assert.equal(record?.status, 'accepted');
    assert.equal(record?.transfer?.signature, sig);
    const again = await web.post('/api/send/execute', { token });
    assert.equal(again.status, 400);
    assert.match(again.json().error, /expired or was already used/);
    assert.equal(web.sdp.sends().length, 1);
    assert.equal((await web.post('/api/send/execute', { token: 'made-up' })).status, 400);
  } finally {
    await web.close();
  }
});

test('an approval expires', async () => {
  let clock = 1_000_000;
  const web = await harness({ now: () => clock });
  try {
    const { token } = (await web.post('/api/send/preview', send)).json();
    clock += 6 * 60_000;
    assert.equal((await web.post('/api/send/execute', { token })).status, 400);
    assert.equal(web.sdp.sends().length, 0);
  } finally {
    await web.close();
  }
});

test('a reference cannot be reused for a different payment', async () => {
  const web = await harness();
  try {
    const { token } = (await web.post('/api/send/preview', send)).json();
    await web.post('/api/send/execute', { token });
    const clash = await web.post('/api/send/preview', { ...send, amount: '0.20' });
    assert.equal(clash.status, 409);
    assert.match(clash.json().error, /different payment/);
    const repeat = await web.post('/api/send/preview', send);
    assert.equal(repeat.json().preview.repeat, true);
  } finally {
    await web.close();
  }
});

test('a retry after a crash repeats the original operation key', async () => {
  const web = await harness();
  try {
    const at = '2026-12-01T10:00:00.000Z';
    await web.journal.write({
      reference: 'demo-001',
      input: { destination: payee, amount: '0.100000' },
      status: 'submitted',
      transfer: null,
      failure: null,
      createdAt: at,
      updatedAt: at,
    });
    const { token } = (await web.post('/api/send/preview', send)).json();
    assert.equal((await web.post('/api/send/execute', { token })).status, 200);
    assert.equal(web.sdp.sends()[0]?.key, operationKey('transfer', 'cwlt_1', 'demo-001'));
    assert.equal((await web.journal.read('demo-001'))?.createdAt, at);
  } finally {
    await web.close();
  }
});

test('a failed send keeps the reference and says the outcome is unknown', async () => {
  const web = await harness();
  try {
    web.sdp.failNextSend(
      new ApiError('403 INSUFFICIENT_PERMISSIONS', 403, true, {
        code: 'INSUFFICIENT_PERMISSIONS',
        action: 'transfers.execute',
      }),
    );
    const { token } = (await web.post('/api/send/preview', send)).json();
    const reply = await web.post('/api/send/execute', { token });
    assert.equal(reply.status, 502);
    assert.equal(reply.json().outcomeUnknown, true);
    assert.match(reply.json().advice, /"execute" for "transfers"/);
    const record = await web.journal.read('demo-001');
    assert.equal(record?.status, 'error');
    assert.match(record?.failure?.message ?? '', /INSUFFICIENT_PERMISSIONS/);
    const state = (await web.call('GET', '/api/state')).json();
    assert.equal(state.operations[0].progress, 'unknown');
    assert.ok(!JSON.stringify(state).includes(SECRET));

    web.sdp.failNextSend(new Error('Transfer response differs from request'));
    const second = (await web.post('/api/send/preview', send)).json();
    const mismatch = await web.post('/api/send/execute', { token: second.token });
    assert.equal(mismatch.status, 502);
    assert.equal(mismatch.json().outcomeUnknown, true);
  } finally {
    await web.close();
  }
});

test('the policy can refuse a payment before any approval exists', async () => {
  const web = await harness({}, '50000');
  try {
    const reply = await web.post('/api/send/preview', send);
    assert.equal(reply.status, 200);
    assert.equal(reply.json().token, undefined);
    assert.equal(reply.json().preview.ok, false);
    assert.match(reply.json().preview.notes[0], /enough test USDC/);
    const self = await web.post('/api/send/preview', { ...send, destination: owner });
    assert.match(self.json().preview.notes.join(' '), /this wallet/);
  } finally {
    await web.close();
  }
});

test('checking a payment updates its record and reports chain evidence', async () => {
  const web = await harness();
  try {
    const { token } = (await web.post('/api/send/preview', send)).json();
    await web.post('/api/send/execute', { token });
    web.sdp.settle();
    const reply = await web.call('GET', '/api/operations/demo-001');
    assert.equal(reply.status, 200);
    assert.equal(reply.json().operation.progress, 'done');
    assert.match(reply.json().operation.explorer, /explorer\.solana\.com\/tx\//);
    assert.equal(reply.json().evidence.status, 'not-finalized-or-unavailable');
    assert.equal((await web.journal.read('demo-001'))?.transfer?.status, 'confirmed');
    assert.equal((await web.call('GET', '/api/operations/missing')).status, 404);
  } finally {
    await web.close();
  }
});

test('the journal round-trips and refuses unsafe or damaged entries', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'alfrd-journal-'));
  try {
    const journal = createJournal(dir);
    const at = '2026-12-01T10:00:00.000Z';
    const entry = {
      reference: 'Demo_1',
      input: { destination: payee, amount: '1.000000' },
      status: 'submitted' as const,
      transfer: null,
      failure: null,
      createdAt: at,
      updatedAt: at,
    };
    await journal.write(entry);
    await journal.write({ ...entry, reference: 'later', updatedAt: '2026-12-01T11:00:00.000Z' });
    assert.deepEqual(await journal.read('demo_1'), entry);
    assert.deepEqual(
      (await journal.list(10)).map((o) => o.reference),
      ['later', 'Demo_1'],
    );
    assert.deepEqual((await journal.list(1)).length, 1);
    assert.equal(await journal.read('absent'), null);
    await assert.rejects(journal.read('../escape'), /Invalid resource/);
    await assert.rejects(journal.write({ ...entry, reference: 'a/b' }), /Invalid resource/);
    await writeFile(join(dir, 'transfer-broken.json'), '{ not json');
    await assert.rejects(journal.read('broken'));
    assert.equal((await journal.list(10)).length, 2);
    assert.ok((await readdir(dir)).every((name) => !name.endsWith('.tmp')));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
