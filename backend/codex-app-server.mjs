import { createInterface } from 'node:readline';

// Transport only. A launcher must establish its own isolation before it is passed here.
export async function runAppServer({ launch, cwd, mcpToken, config, input, outputSchema, signal, tools, onActivity }) {
  signal?.throwIfAborted();
  const child = launch({ cwd, mcpToken });
  child.stderr?.resume();
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  const incoming = lines[Symbol.asyncIterator]();
  const stop = () => child.kill('SIGKILL');
  let processError;
  const fail = error => { processError ??= error; lines.close(); };
  child.on('error', fail);
  child.stdin.on('error', fail);
  child.stdout.on('error', fail);
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();

  const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
  let id = 0;
  async function receive() {
    const { done, value } = await incoming.next();
    signal?.throwIfAborted();
    if (processError) throw processError;
    if (done) throw new Error('Codex app-server closed before completing the turn.');
    const message = JSON.parse(value);
    // Never accept native approvals, tool requests or user-control operations here.
    if (message.method && message.id !== undefined) throw new Error('Unsupported Codex app-server request.');
    return message;
  }
  async function rpc(method, params) {
    const current = ++id;
    send({ id: current, method, params });
    while (true) {
      const message = await receive();
      if (message.id !== current) continue;
      if (message.error) throw new Error(message.error.message);
      return message.result;
    }
  }

  try {
    const initialized = await rpc('initialize', { clientInfo: { name: 'dotcode', version: '0.1.0' } });
    if (typeof initialized?.userAgent !== 'string') throw new Error('Incompatible Codex app-server handshake.');
    send({ method: 'initialized' });
    const start = await rpc('thread/start', { cwd, config, sandbox: 'read-only', approvalPolicy: 'never', ephemeral: true });
    const threadId = start?.thread?.id;
    if (typeof threadId !== 'string' || !threadId || start.approvalPolicy !== 'never' ||
        start.sandbox?.type !== 'readOnly' || start.sandbox.networkAccess !== false) {
      throw new Error('Codex app-server did not confirm the requested policy.');
    }
    const turn = await rpc('turn/start', { threadId, input: [{ type: 'text', text: input, text_elements: [] }], outputSchema });
    const turnId = turn?.turn?.id;
    if (typeof turnId !== 'string' || !turnId) throw new Error('Invalid Codex app-server turn.');
    let reply = '';
    const ids = new Map();
    while (true) {
      const { method, params } = await receive();
      if (params?.threadId !== threadId) continue;
      if (method === 'turn/completed' && params.turn?.id === turnId) {
        if (params.turn.status !== 'completed') throw new Error(params.turn.error?.message ?? 'Codex app-server turn did not complete.');
        return reply;
      }
      if (params.turnId !== turnId || !['item/started', 'item/completed'].includes(method)) continue;
      const { item } = params;
      if (method === 'item/completed' && item?.type === 'agentMessage' && typeof item.text === 'string') reply = item.text;
      if (onActivity && item?.type === 'mcpToolCall' && item.server === 'dotcode' && tools.includes(item.tool) && typeof item.id === 'string') {
        if (!ids.has(item.id)) ids.set(item.id, ids.size);
        const failed = item.status === 'failed' || item.result?.structuredContent?.isError === true ||
          item.result?.structuredContent?.is_error === true;
        onActivity({ id: ids.get(item.id), tool: item.tool, state: failed ? 'failed' : method === 'item/completed' ? 'done' : 'running' });
      }
    }
  } finally {
    signal?.removeEventListener('abort', stop);
    lines.close();
    stop();
    await closed;
  }
}
