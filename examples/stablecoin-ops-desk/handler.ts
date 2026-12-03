import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { type IncomingMessage, type ServerResponse } from 'node:http';
import { ApiError, type Client, type Fetch } from '../../src/payments/client.ts';
import { getTransfer, sendPayment } from '../../src/payments/transfers.ts';
import { address, demoAmount, formatUnits, id, note, record } from '../../src/payments/values.ts';
import { balance, type Wallet } from '../../src/payments/wallets.ts';
import { explorer } from '../../src/solana/transactions.ts';
import { chainEvidence } from '../../tools/cli/common.ts';
import { hint } from '../../tools/cli/hints.ts';
import { type Journal, type Operation } from './journal.ts';
import { review } from './policy.ts';

export interface WebDeps {
  client: Client;
  wallet: Wallet;
  journal: Journal;
  publicDir: URL;
  fetcher?: Fetch;
  now?: () => number;
  newToken?: () => string;
}
interface SendInput {
  reference: string;
  destination: string;
  amount: string;
}
interface Approval {
  input: SendInput;
  expires: number;
}

const APPROVAL_MS = 5 * 60_000;
const MAX_PENDING = 50;
const MAX_BODY = 4096;
const PAGE_FILES = new Map<string, [file: string, type: string]>([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/guide/', ['guide/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/nav.js', ['nav.js', 'text/javascript; charset=utf-8']],
  [
    '/examples/approval-workspace/',
    ['examples/approval-workspace/index.html', 'text/html; charset=utf-8'],
  ],
  ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
  ['/assets/approval-gates.png', ['assets/approval-gates.png', 'image/png']],
]);
const SECURITY_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function field<T>(label: string, parse: () => T): T {
  try {
    return parse();
  } catch (e) {
    throw new HttpError(400, `${label}: ${e instanceof Error ? e.message : 'invalid'}`);
  }
}
function parseSend(body: Record<string, unknown>): SendInput {
  return {
    reference: field('Reference', () => {
      if (typeof body.reference !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(body.reference))
        throw new Error('use 1-128 letters, numbers, - or _');
      return body.reference;
    }),
    destination: field('Recipient', () => address(body.destination)),
    amount: field('Amount', () => demoAmount(body.amount)),
  };
}
const sameInput = (operation: Operation, input: SendInput) =>
  operation.reference === input.reference &&
  operation.input.destination === input.destination &&
  operation.input.amount === input.amount;

// A browser can reach this server from any page the operator opens, so every request must
// prove it came from this server's own page.
function guard(req: IncomingMessage): void {
  const host = req.headers.host;
  const port = req.socket.localPort;
  if (host !== `localhost:${port}` && host !== `127.0.0.1:${port}`)
    throw new HttpError(403, 'Unexpected host');
  if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError(405, 'Method not allowed');
  if (req.method === 'POST') {
    if (req.headers.origin !== `http://${host}`) throw new HttpError(403, 'Unexpected origin');
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin') throw new HttpError(403, 'Unexpected origin');
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/json')
      throw new HttpError(415, 'Send JSON');
  }
}
async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    return record(JSON.parse(Buffer.concat(chunks).toString('utf8')));
  } catch {
    throw new HttpError(400, 'Send a JSON object');
  }
}
function json(res: ServerResponse, status: number, body: unknown): void {
  const bytes = Buffer.from(JSON.stringify(body));
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': bytes.length,
  });
  res.end(bytes);
}
function fail(res: ServerResponse, e: unknown): void {
  if (e instanceof HttpError) return json(res, e.status, { error: e.message });
  if (e instanceof ApiError)
    return json(res, 502, {
      error: e.message,
      advice: hint(e),
      outcomeUnknown: e.outcomeUnknown,
    });
  json(res, 400, { error: e instanceof Error ? e.message : 'Unexpected error' });
}

export function createHandler(deps: WebDeps) {
  const { client, wallet, journal } = deps;
  const now = deps.now ?? Date.now;
  const newToken = deps.newToken ?? (() => randomBytes(24).toString('hex'));
  const approvals = new Map<string, Approval>();
  const stamp = () => new Date(now()).toISOString();

  function view(operation: Operation) {
    const transfer = operation.transfer;
    const label =
      operation.status === 'accepted' && transfer
        ? transfer.status
        : operation.status === 'error'
          ? 'not confirmed'
          : 'no answer recorded';
    const progress =
      transfer?.status === 'confirmed'
        ? 'done'
        : transfer?.status === 'failed'
          ? 'failed'
          : operation.status === 'accepted'
            ? 'pending'
            : 'unknown';
    return {
      reference: operation.reference,
      destination: operation.input.destination,
      amount: operation.input.amount,
      progress,
      label,
      signature: transfer?.signature ?? null,
      explorer: transfer?.signature ? explorer(transfer.signature) : null,
      note: transfer?.error ?? operation.failure?.message ?? null,
      advice: operation.failure?.advice ?? null,
      updatedAt: operation.updatedAt,
    };
  }
  async function clash(input: SendInput): Promise<Operation | null> {
    const existing = await journal.read(input.reference);
    if (existing && !sameInput(existing, input))
      throw new HttpError(
        409,
        'That reference already belongs to a different payment. Choose a new reference.',
      );
    return existing;
  }
  async function reviewed(input: SendInput) {
    const available = formatUnits(await balance(client, wallet));
    const verdict = await review({ ...input, from: wallet.address, available });
    return { available, verdict };
  }

  async function state() {
    const [available, operations] = await Promise.all([balance(client, wallet), journal.list(15)]);
    return {
      network: 'devnet',
      wallet: { address: wallet.address, usdc: formatUnits(available) },
      operations: operations.map(view),
    };
  }
  async function preview(body: Record<string, unknown>) {
    const input = parseSend(body);
    const existing = await clash(input);
    const { available, verdict } = await reviewed(input);
    const summary = {
      ...input,
      from: wallet.address,
      available,
      ok: verdict.ok,
      notes: verdict.notes,
      repeat: existing !== null,
    };
    if (!verdict.ok) return { preview: summary };
    for (const [token, approval] of approvals)
      if (approval.expires < now() || approvals.size >= MAX_PENDING) approvals.delete(token);
    const token = newToken();
    approvals.set(token, { input, expires: now() + APPROVAL_MS });
    return { preview: summary, token };
  }
  async function execute(body: Record<string, unknown>) {
    const token = typeof body.token === 'string' ? body.token : '';
    const approval = approvals.get(token);
    approvals.delete(token);
    if (!approval || approval.expires < now())
      throw new HttpError(400, 'This approval has expired or was already used. Preview again.');
    const { input } = approval;
    const existing = await clash(input);
    const { verdict } = await reviewed(input);
    if (!verdict.ok) throw new HttpError(409, verdict.notes.join(' '));
    const base: Operation = {
      reference: input.reference,
      input: { destination: input.destination, amount: input.amount },
      status: 'submitted',
      transfer: null,
      failure: null,
      createdAt: existing?.createdAt ?? stamp(),
      updatedAt: stamp(),
    };
    await journal.write(base);
    try {
      const transfer = await sendPayment(client, wallet, input);
      const accepted = await journal.write({
        ...base,
        status: 'accepted',
        transfer,
        updatedAt: stamp(),
      });
      return { operation: view(accepted) };
    } catch (e) {
      const failure =
        e instanceof ApiError
          ? e
          : new ApiError(e instanceof Error ? e.message : 'Unexpected error', null, true);
      await journal.write({
        ...base,
        status: 'error',
        failure: { message: note(failure.message) ?? 'Failed', advice: hint(failure) },
        updatedAt: stamp(),
      });
      throw failure;
    }
  }
  async function refresh(reference: string) {
    const operation = await journal.read(id(reference));
    if (!operation) throw new HttpError(404, 'No such payment');
    if (operation.status !== 'accepted' || !operation.transfer)
      return { operation: view(operation), evidence: null };
    const transfer = await getTransfer(client, operation.transfer.id);
    const updated = await journal.write({ ...operation, transfer, updatedAt: stamp() });
    const evidence = transfer.signature
      ? await chainEvidence(
          transfer.signature,
          { destination: operation.input.destination, amount: operation.input.amount },
          deps.fetcher,
        )
      : null;
    return { operation: view(updated), evidence };
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    guard(req);
    const path = (req.url ?? '/').split('?')[0] ?? '/';
    const page = PAGE_FILES.get(path);
    if (req.method === 'GET' && page) {
      const bytes = await readFile(new URL(page[0], deps.publicDir));
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        'Content-Type': page[1],
        'Content-Length': bytes.length,
      });
      res.end(bytes);
      return;
    }
    if (req.method === 'GET' && path === '/api/state') return json(res, 200, await state());
    const operationPath = /^\/api\/operations\/([A-Za-z0-9_-]{1,128})$/.exec(path);
    if (req.method === 'GET' && operationPath)
      return json(res, 200, await refresh(operationPath[1] ?? ''));
    if (req.method === 'POST' && path === '/api/send/preview')
      return json(res, 200, await preview(await readBody(req)));
    if (req.method === 'POST' && path === '/api/send/execute')
      return json(res, 200, await execute(await readBody(req)));
    throw new HttpError(404, 'Not found');
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    try {
      await route(req, res);
    } catch (e) {
      res.setHeader('Connection', 'close');
      fail(res, e);
    }
  };
}
