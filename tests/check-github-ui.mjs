// Run against a local app in an Orca browser: node tests/check-github-ui.mjs <browserPageId> [width] [height].
// GitHub search, Add and subsequent catalog reads use browser fixtures; no Cards are written.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const page = process.argv[2];
assert.ok(page, 'Pass an Orca browserPageId.');
const cli = process.env.ORCA_CLI_COMMAND || 'orca-ide';
function command(...args) {
  const response = JSON.parse(execFileSync(cli, [...args, '--page', page, '--json'], { encoding: 'utf8' }));
  assert.equal(response.ok, true, JSON.stringify(response.error));
  return response.result;
}
function evaluate(source) {
  return JSON.parse(command('eval', '--expression', `(async () => JSON.stringify(await (async () => { ${source} })()))()`).result);
}
const url = new URL(evaluate('return location.href;'));
assert.equal(url.hostname, '127.0.0.1');
command('goto', '--url', url.origin);
command('wait', '--selector', '.library-heading .button');
if (process.argv[3]) command('exec', '--command', `set viewport ${Number(process.argv[3])} ${Number(process.argv[4] || 844)}`);
evaluate(`
  window.__composer = document.querySelector('#assistant .chat-composer');
  const trigger = document.querySelector('.library-heading .button');
  trigger.focus();
  trigger.click();
  return true;
`);
command('wait', '--selector', '[aria-label="Search GitHub"]');
assert.equal(evaluate(`
  const search = document.querySelector('[aria-label="Search GitHub"]');
  document.querySelector('.library-heading .button').focus();
  return search.closest('dialog:modal') !== null && document.activeElement === search;
`), true, 'Search focuses its input and makes the Library inert');
evaluate(`
  window.__searchOriginalFetch = window.fetch;
  window.__searchCalls = [];
  window.__savedCards = [];
  window.__installRequests = [];
  window.__chatRequests = [];
  window.__pendingPlans = [];
  window.__serviceRequests = [];
  const receipts = [];
  const planReceipts = new Map();
  window.__slowSearch = null;
  window.__catalogReads = 0;
  window.__refreshAttempts = 0;
  window.__staleRefresh = false;
  window.__refreshRequests = [];
  const card = { id: 'fixture-review', name: 'review', repo: 'example/review', githubUrl: 'https://github.com/example/review', category: 'Skills', categoryLabel: 'Skills',
    description: 'UI test fixture: review code.', tags: ['review'], primaryLanguage: 'Go', stars: 42, latestReleaseAt: '2026-11-20T12:00:00Z',
    defaultInstallCommand: '', customNotes: '', customCommand: '', detection: { source: 'github-detector', checkedAt: new Date().toISOString(), commit: 'a'.repeat(40), badges: ['Skill'], skillPaths: ['skills/review'] } };
  const references = [['review-hook', 'Hook', 'Hooks'], ['review-library', 'Library', 'Libraries']].map(([name, badge, category]) => ({
    ...card, id: 'fixture-' + name, name, repo: 'example/' + name, githubUrl: 'https://github.com/example/' + name, category, categoryLabel: category,
    latestReleaseAt: badge === 'Hook' ? null : undefined,
    detection: { ...card.detection, badges: [badge], skillPaths: [] },
  }));
  const legacy = { ...references[0], id: 'fixture-legacy', name: 'review-legacy', repo: 'example/review-legacy', githubUrl: 'https://github.com/example/review-legacy' };
  const updated = { ...references[1], detection: { ...references[1].detection, commit: 'b'.repeat(40), badges: ['npm CLI'] } };
  const verified = { ...card, detection: { ...card.detection, badges: ['Skill', 'npm CLI'] } };
  const mixed = { ...card, detection: { ...card.detection, nixpkgsCli: true, badges: ['Skill', 'AppImage'] } };
  const skill = { id: 'review-skill', name: 'review', kind: 'skill', status: 'enabled', version: 'a'.repeat(40),
    recipe: { backend: 'files', source: { githubUrl: card.githubUrl, subpath: 'skills/review', ref: 'HEAD' } },
    activations: { codex: { enabled: true }, claude: { enabled: true } } };
  const cliReceipt = { id: 'review-cli', name: 'review', kind: 'cli', status: 'disabled', version: 'b'.repeat(40),
    recipe: { backend: 'nix', binary: 'review', source: { githubUrl: card.githubUrl, type: 'nixpkgs', attribute: 'review', subpath: '', ref: 'HEAD' } },
    activations: { cli: { path: '/fixture/bin/review', enabled: false } } };
  const miseReceipt = { id: 'library-cli', name: 'review-library', kind: 'cli', status: 'enabled', version: '12.34.56-beta.1',
    recipe: { backend: 'mise', binary: 'review-library', version: '12.34.56-beta.1', requirements: ['nodejs'],
      source: { githubUrl: updated.githubUrl, type: 'npm', package: 'review-library', subpath: '', ref: 'HEAD' } },
    activations: { cli: { path: '/fixture/bin/review-library', enabled: true } } };
  window.fetch = async (input, options) => {
    const url = new URL(String(input), location.href);
    if (url.pathname === '/api/ai/chat') {
      if (options.headers.authorization !== 'Bearer ' + 'p'.repeat(43)) throw new Error('Chat must send the pairing token.');
      const request = JSON.parse(options.body);
      window.__chatRequests.push(request);
      if (request.installCardId) {
        if (window.__chatRequests.filter(turn => turn.installCardId).length === 1) {
          await new Promise(resolve => { window.__finishInstall = resolve; });
        }
        if (request.message.startsWith('Install')) return Response.json({ reply: 'Which setup do you need?', choices: [
          { label: 'Default', description: 'Uses the default package or skill.' }, { label: 'Alternative', description: 'Uses the alternative setup.' },
        ] });
        const id = 'fixture-plan-' + window.__chatRequests.length;
        const receipt = request.installCardId === updated.id ? miseReceipt : receipts.includes(skill) ? cliReceipt : skill;
        const description = receipt === miseReceipt ? 'Install review-library via mise.' : receipt === cliReceipt ? 'Install CLI review from nixpkgs.' : 'Install review from skills/review for Codex and Claude.';
        const plan = { id, link: '/#plan-' + id, status: 'pending', action: 'install', description, version: receipt.version, expiresAt: Date.now() + 3600000 };
        planReceipts.set(id, receipt);
        window.__pendingPlans.push(plan);
        return Response.json({ reply: 'Plan ready for approval.', plans: [plan] });
      }
      if (request.message === 'Compare these repositories.') return Response.json({ reply: 'The README describes a code review library.', choices: [{ label: 'Compare setup', description: 'Review installation instructions for both repositories.' }] });
      if (request.message === 'Describe the remaining repository.') return Response.json({ reply: 'This repository contains a review skill.' });
      if (request.message === 'Describe the queued repository.') return Response.json({ reply: 'This repository contains a review library.' });
      if (window.__chatRequests.length === 2) return Response.json({ error: 'Codex sign-in failed. Run codex login.' }, { status: 502 });
      throw new TypeError('Network error');
    }
    if (url.pathname === '/api/installer/search') {
      window.__searchCalls.push(url.searchParams.get('q'));
      const q = url.searchParams.get('q');
      if (q === 'slow') await new Promise(resolve => { window.__slowSearch = resolve; });
      if (q === 'limited') return Response.json({ error: 'GitHub rate limit. Retry later.' }, { status: 429 });
      if (q.startsWith('https://example.com')) return Response.json({ error: 'Use a GitHub repository URL.' }, { status: 400 });
      return Response.json({ results: q === 'empty' ? [] : q === 'references' ? [...references, legacy] : q === 'update' ? [updated] : q === 'verified' ? [verified] : q === 'mixed' ? [mixed] : [card], warning: 'No GitHub token found. Anonymous limits apply.' });
    }
    if (url.pathname === '/api/catalog/cards') {
      const request = JSON.parse(options.body);
      if (request.refreshDetection) {
        window.__refreshRequests.push(request.refreshDetection);
        const evidence = request.refreshDetection;
        const searchResult = ({ mixed, verified, update: updated })[window.__searchCalls.at(-1)];
        if (JSON.stringify(evidence) !== JSON.stringify(searchResult.detection)) throw new Error('Refresh did not send the displayed evidence.');
        if (window.__staleRefresh) return Response.json({ error: 'This detection result is out of date. Search again before refreshing the Card.' }, { status: 409 });
        const index = window.__savedCards.findIndex(item => item.id === searchResult.id);
        if (searchResult !== updated) window.__savedCards[index] = { ...window.__savedCards[index], detection: evidence };
        else if (++window.__refreshAttempts === 1) {
          window.__savedCards[index] = { ...window.__savedCards[index], detection: evidence };
          throw new Error('Connection lost after saving.');
        }
        return Response.json({ item: window.__savedCards[index] });
      }
      const item = [card, ...references, legacy].find(item => item.githubUrl === request.githubUrl);
      window.__savedCards.push(item);
      return Response.json({ item }, { status: 201 });
    }
    if (url.pathname === '/api/installer/plans') return Response.json({ plans: window.__pendingPlans });
    if (['plan', 'execute', 'approve', 'reject'].some(route => url.pathname === '/api/installer/' + route)) {
      const body = JSON.parse(options.body);
      if (url.pathname.endsWith('/plan') && body.action === 'create-service') {
        window.__serviceRequests.push(body);
        return Response.json({ id: 'create-service-fixture' });
      }
      if (url.pathname.endsWith('/execute') && body.planId === 'create-service-fixture') {
        const create = window.__serviceRequests[0];
        window.__createdService = { id: 'created-service', name: 'review-library.service', kind: 'service', status: 'enabled', version: '1',
          recipe: { backend: 'systemd', cliId: create.componentId, args: create.args, source: miseReceipt.recipe.source },
          activations: { unit: { enabled: true } }, service: { state: 'inactive', port: create.port, listening: false, autostart: true } };
        window.__serviceRequests.push(body);
        return Response.json({ ok: true });
      }
      if (url.pathname.endsWith('/plan') && body.action === 'uninstall' && body.componentId === 'created-service') {
        window.__serviceRequests.push(body);
        return Response.json({ id: 'remove-service-fixture', action: 'uninstall', description: 'Keep the CLI and service data.' });
      }
      if (url.pathname.endsWith('/execute') && body.planId === 'remove-service-fixture') {
        window.__serviceRequests.push(body);
        window.__createdService = undefined;
        return Response.json({ ok: true });
      }
      window.__installRequests.push([url.pathname, body]);
      if (options.headers.authorization !== 'Bearer ' + 'p'.repeat(43)) throw new Error('Decisions must send the pairing token.');
      window.__pendingPlans = window.__pendingPlans.filter(plan => plan.id !== body.planId);
      const receipt = planReceipts.get(body.planId);
      planReceipts.delete(body.planId);
      if (url.pathname.endsWith('/approve')) {
        if (!receipt) throw new Error('Unknown fixture Plan.');
        receipts.push(receipt);
        if (receipt !== miseReceipt) window.__savedCards = window.__savedCards.map(item => item.id === card.id ? { ...item, githubUrl: card.githubUrl + '.GIT/',
          ...(receipt === skill && { detection: { ...verified.detection, source: undefined } }),
        } : item);
      }
      return Response.json({ ok: true });
    }
    if (url.pathname === '/api/catalog' && window.__savedCards.length) {
      window.__catalogReads++;
      return Response.json({ items: window.__savedCards });
    }
    const services = [window.__service, window.__createdService].filter(Boolean);
    if (url.pathname === '/api/installer') return Response.json({ receipts: [...receipts, ...services] });
    if (url.pathname === '/api/installer/services') return Response.json({ services: services.map(service => ({ componentId: service.id, ...service.service })) });
    if (url.pathname === '/api/installer/models') return Response.json({ models: [] });
    if (url.pathname === '/api/inventory') {
      return Response.json({ installations: [{ githubUrl: legacy.githubUrl, installed: true, version: '1.2.3', method: 'legacy', location: '/fixture/review' }] });
    }
    if (url.pathname === '/api/installer/unmanaged') {
      return Response.json({ items: [{ kind: 'service', name: 'dotcode-9router.service', path: '/fixture/systemd/user/dotcode-9router.service', ports: [20128] }],
        warnings: ['Port 20128 is declared by dotcode-9router.service, other-9router.service.'] });
    }
    return window.__searchOriginalFetch(input, options);
  };
  return true;
`);
const input = value => evaluate(`
  const node = document.querySelector('[aria-label="Search GitHub"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, ${JSON.stringify(value)});
  node.dispatchEvent(new Event('input', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 50)); return true;
`);
const submit = () => evaluate(`document.querySelector('[aria-label="Add from GitHub"] form').requestSubmit(); return true;`);
const addButton = name => `[aria-label="Add example/${name} to Library"]`;
const cardSelector = name => `.tool-card[aria-label="${name}"]`;
const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return true;`);
const close = () => click('.discovery > footer button');
const open = () => click('.library-heading .button');
const attach = repo => `[aria-label="Attach ${repo} to chat"]`;
const activateAttachment = selector => {
  assert.equal(evaluate(`
    const button = document.querySelector(${JSON.stringify(selector)});
    button.focus();
    return button instanceof HTMLButtonElement && button === document.activeElement;
  `), true, 'Attachments must have a focusable native keyboard control');
  // Some Orca hosts acknowledge keypress without delivering a DOM event.
  if (process.env.DOTCODE_UI_CLICK_ATTACH) click(selector);
  else command('keypress', '--key', 'Enter');
};
const dragRepo = (source, target) => evaluate(`
  const from = document.querySelector(${JSON.stringify(source)});
  const to = document.querySelector(${JSON.stringify(target)});
  from.scrollIntoView({ block: 'nearest' });
  const hit = (node, offset = 0) => {
    const {left, width, top, height} = node.getBoundingClientRect();
    const x = left + width / 2, y = top + (offset || height / 2);
    const element = document.elementFromPoint(x, y);
    if (!node.contains(element)) throw new Error(node.className + ' is not hit-testable at ' + x + ', ' + y + '; hit ' + element?.outerHTML.slice(0, 150));
    return element;
  };
  const start = hit(from, 5);
  const end = hit(to);
  const dataTransfer = new DataTransfer();
  const event = type => new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
  start.dispatchEvent(event('dragstart'));
  if (end.dispatchEvent(event('dragover'))) throw new Error('The target does not accept repository drags.');
  end.dispatchEvent(event('drop'));
  from.dispatchEvent(event('dragend'));
  return true;
`);
const capture = (name, states) => {
  const dimensions = evaluate('await document.fonts.ready; return { width: innerWidth, height: innerHeight, overflow: document.documentElement.scrollWidth > innerWidth };');
  assert.equal(dimensions.overflow, false);
  if (process.env.DOTCODE_UI_EVIDENCE_DIR) {
    const directory = process.env.DOTCODE_UI_EVIDENCE_DIR;
    mkdirSync(directory, { recursive: true });
    const prefix = path.join(directory, `github-${dimensions.width}-${name}`);
    writeFileSync(prefix + '.png', Buffer.from(command('screenshot').data, 'base64'));
    writeFileSync(prefix + '.json', JSON.stringify({ ...dimensions, fixture: true, states }, null, 2));
  }
};
try {
  input('limited'); submit(); command('wait', '--text', 'GitHub rate limit');
  input('https://example.com/repo'); submit(); command('wait', '--text', 'Use a GitHub repository URL');
  input('empty'); submit(); command('wait', '--text', 'No repositories found');
  input('slow'); submit(); command('wait', '--text', 'Searching GitHub and detecting');
  input('empty'); submit(); command('wait', '--text', 'No repositories found');
  evaluate('window.__slowSearch(); return true;');
  assert.equal(evaluate('return document.querySelectorAll(\'[aria-label="GitHub results"] article\').length;'), 0, 'Old searches must not replace newer results');
  input('https://github.com/example/review'); submit(); command('wait', '--selector', '[aria-label="Add example/review to Library"]');
  assert.match(evaluate('return document.querySelector(\'[aria-label="GitHub results"]\').textContent;'), /42 stars.*Go.*2026-11-20.*Skill/s);
  evaluate('document.querySelector(\'[aria-label="Add example/review to Library"]\').click(); return true;');
  command('wait', '--text', 'In Library');
  assert.equal(evaluate('return document.querySelector(\'[aria-label="example/review is in Library"]\').disabled;'), true);
  assert.equal(evaluate('return window.__savedCards.length;'), 1);
  input('references'); submit(); command('wait', '--selector', '[aria-label="example/review-hook"] .kind-label');
  assert.match(evaluate('return document.querySelector(\'[aria-label="example/review-hook"]\').textContent;'), /Latest release: No releases/);
  assert.match(evaluate('return document.querySelector(\'[aria-label="example/review-library"]\').textContent;'), /Latest release: Unavailable/);
  const showAssistant = 'dialog:modal button[aria-label="Open Assistant"]';
  assert.equal(evaluate(`return !!document.querySelector(${JSON.stringify(showAssistant)});`), true,
    'Search must let users reveal the Assistant drop target without attaching a repository first');
  click(showAssistant);
  assert.equal(evaluate('return document.querySelector("dialog:modal")?.contains(window.__composer);'), true,
    'Search includes the actual Assistant in the native modal');
  activateAttachment(attach('example/review-hook'));
  dragRepo('[aria-label="example/review-library"].discovery-result', '#assistant .chat-composer');
  assert.equal(evaluate('return document.querySelectorAll("#assistant .chat-attachments li").length;'), 2);
  assert.deepEqual(evaluate('return [window.__savedCards.length, window.__installRequests.length, window.__chatRequests.length];'), [1, 0, 0], 'Attaching unsaved results does not Add, Install or send');
  for (const [name, badge] of [['review-hook', 'Hook'], ['review-library', 'Library']]) {
    const selector = `[aria-label="example/${name}"]`;
    assert.equal(evaluate(`return document.querySelector('${selector} .kind-label').textContent;`), badge);
    assert.deepEqual(evaluate(`return Array.from(document.querySelectorAll('${selector} button'), button => button.textContent.trim());`), ['Add', 'Attach to chat']);
    click(addButton(name));
    command('wait', '--selector', `[aria-label="example/${name} is in Library"]`);
  }
  click(addButton('review-legacy'));
  command('wait', '--selector', '[aria-label="example/review-legacy is in Library"]');
  capture('search', ['rate limit', 'invalid URL', 'empty', 'loading', 'stale response', 'results', 'Add', 'In Library', 'Hook', 'Library', 'drop onto Assistant composer']);
  if (process.env.DOTCODE_UI_CLICK_ATTACH) close();
  else command('keypress', '--key', 'Escape');
  assert.equal(evaluate(`
    const composer = document.querySelector('#assistant .chat-composer');
    return composer === window.__composer && !composer.closest('dialog') && document.activeElement.textContent === 'Open Settings';
  `), true, 'Closing Search after attaching restores the same Assistant and focuses its composer');
  for (const [name, badge] of [['review-hook', 'Hook'], ['review-library', 'Library']]) {
    const selector = `.tool-card[aria-label="${name}"]`;
    command('wait', '--selector', selector);
    assert.equal(evaluate(`return document.querySelector('${selector} .kind-label').textContent;`), badge);
    assert.equal(evaluate(`return document.querySelector('${selector} .status').textContent;`), 'Not installable');
    assert.deepEqual(evaluate(`return Array.from(document.querySelectorAll('${selector} footer button'), button => button.textContent.trim());`), ['Attach to chat']);
  }
  const attachedRepos = () => evaluate(`return Array.from(document.querySelectorAll('.chat-context li'), chip => chip.querySelector('span').textContent);`);
  assert.deepEqual(attachedRepos(), ['example/review-hook', 'example/review-library']);
  activateAttachment(attach('example/review-library')); // A saved Card and its Search result remain one attachment.
  assert.deepEqual(attachedRepos(), ['example/review-hook', 'example/review-library']);
  command('wait', '--selector', attach('example/review-legacy'));
  activateAttachment(attach('example/review-legacy'));
  assert.deepEqual(attachedRepos(), ['example/review-hook', 'example/review-library', 'example/review-legacy']);
  click('[aria-label="Remove example/review-hook from chat"]');
  click('[aria-label="Remove example/review-legacy from chat"]');
  if (evaluate('return matchMedia("(max-width: 800px)").matches;')) {
    // The narrow layout overlays the Library; a Card can still reach the Assistant toggle.
    click('[aria-label="Close assistant"]');
    evaluate('window.scrollTo(0, 0); return true;');
    dragRepo(cardSelector('review'), '.assistant-toggle');
  } else dragRepo(cardSelector('review'), '#assistant .chat-composer');
  assert.deepEqual(attachedRepos(), ['example/review-library', 'example/review']);
  assert.deepEqual(evaluate('return [window.__savedCards.length, window.__installRequests.length, window.__chatRequests.length];'), [4, 0, 0]);
  const sendChat = value => evaluate(`
    const node = document.querySelector('#chat-input');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(node, ${JSON.stringify(value)});
    node.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
    node.form.requestSubmit(); return true;
  `);
  assert.equal(evaluate('return !!document.querySelector("#chat-input");'), false, 'Chat must stay locked until the page is paired');
  assert.equal(evaluate('return !!document.querySelector("#assistant #assistant-token");'), false);
  click('#assistant .chat-connect button');
  command('wait', '--selector', 'dialog:modal #assistant-token');
  assert.match(evaluate('return document.querySelector("#assistant-token-help").textContent;'), /^Paste the token from DOTCODE_HOME\/assistant-token /, 'The pairing hint must respect DOTCODE_HOME');
  evaluate(`
    const node = document.querySelector('#assistant-token');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(node, ${JSON.stringify('p'.repeat(43))});
    node.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(resolve => setTimeout(resolve, 50));
    node.form.requestSubmit(); return true;
  `);
  command('wait', '--selector', '#chat-input');
  assert.equal(evaluate('return document.body.textContent.includes(' + JSON.stringify('p'.repeat(43)) + ');'), false, 'The pairing token must not be rendered');
  sendChat('Compare these repositories.');
  command('wait', '--text', 'The README describes a code review library.');
  assert.equal(evaluate(`
    const log = document.querySelector('.chat-messages');
    // Background Orca tabs can suspend animation frames.
    await Promise.race([
      new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      new Promise(resolve => setTimeout(resolve, 150)),
    ]);
    const reply = log.querySelector('.chat-message.assistant p').getBoundingClientRect();
    const viewport = log.getBoundingClientRect();
    return reply.height > 0 && reply.top >= viewport.top && reply.bottom <= viewport.bottom;
  `), true, 'The first reply must be visible inside the conversation viewport');
  assert.deepEqual(evaluate('return window.__chatRequests[0];'), {
    message: 'Compare these repositories.', githubUrls: ['https://github.com/example/review-library', 'https://github.com/example/review'], history: [],
  });
  sendChat('How do I use it?');
  command('wait', '--text', 'Codex sign-in failed.');
  assert.equal(evaluate('return document.querySelector("#chat-input").value;'), 'How do I use it?');
  click('[aria-label="Send message"]');
  command('wait', '--text', 'Could not reach DotCode.');
  assert.equal(evaluate('return window.__chatRequests[2].history.length;'), 2);
  const suggested = '[aria-label="Suggested answers"]';
  command('wait', '--selector', `${suggested} button`);
  click('[aria-label="Remove example/review-library from chat"]');
  assert.deepEqual(attachedRepos(), ['example/review']);
  assert.equal(evaluate(`return !!document.querySelector('${suggested} button:not(:disabled)');`), false, 'Changing attachments invalidates the old suggested answer');
  assert.equal(evaluate('return window.__chatRequests.length;'), 3, 'Removing an attachment does not send');
  sendChat('Describe the remaining repository.');
  command('wait', '--text', 'This repository contains a review skill.');
  assert.deepEqual(evaluate('return window.__chatRequests[3];'), {
    message: 'Describe the remaining repository.', githubUrls: ['https://github.com/example/review'], history: [],
  });
  assert.match(evaluate('return document.querySelector(".chat-messages").textContent;'), /Compare these repositories\./, 'Changing attachments must not erase the visible conversation');
  click('[aria-label="Close assistant"]');
  const legacyCard = cardSelector('review-legacy');
  command('wait', '--selector', `${legacyCard} .status.unmanaged`);
  assert.match(evaluate(`return document.querySelector('${legacyCard}').textContent;`), /Installed · Unmanaged.*1\.2\.3/s);
  assert.deepEqual(evaluate(`return Array.from(document.querySelectorAll('${legacyCard} footer button'), button => button.textContent.trim());`), ['Attach to chat']);
  assert.equal(evaluate('return !!document.querySelector(".unmanaged-warnings");'), false);
  const navigate = (view, heading) => {
    click(`.workspace-nav a[href="#${view}"]`);
    command('wait', '--text', heading);
    assert.equal(evaluate('return document.querySelector("main h1").textContent;'), heading);
    assert.equal(evaluate('return document.querySelector(".workspace-nav [aria-current=page]").hash;'), `#${view}`);
  };
  navigate('services', 'Services');
  command('wait', '--text', 'No services configured');
  navigate('models', 'Models');
  command('wait', '--selector', '[aria-labelledby="model-files"]');
  navigate('unmanaged', 'Unmanaged');
  command('wait', '--selector', '.unmanaged-warnings');
  assert.match(evaluate('return document.querySelector(".unmanaged-warnings").textContent;'), /Port 20128 is declared by/);
  assert.match(evaluate('return document.querySelector(".workspace-row").textContent;'), /dotcode-9router\.service.*20128/s);
  evaluate('document.querySelector(".workspace-list").scrollIntoView({ block: "end" }); return true;');
  capture('unmanaged', ['service and declared port', 'port conflict warning']);
  navigate('library', 'Library');
  assert.ok(evaluate('return Array.from(document.querySelectorAll(".kind-filter option"), option => option.value).includes("desktop-app");'));
  const reads = evaluate('return window.__catalogReads;');
  const refresh = '[aria-label="Refresh detection for example/review-library"]';
  open();
  input('update'); submit(); command('wait', '--selector', refresh);
  assert.equal(evaluate('return window.__catalogReads;'), reads, 'Search must not refresh the catalog');
  capture('refresh', ['Search reports npm CLI for a saved Library', 'In Library and Refresh detection both visible']);
  close();
  assert.equal(evaluate('return document.activeElement === document.querySelector(".library-heading .button");'), true, 'Closing Search without attaching returns focus to the opener');
  assert.equal(evaluate(`return document.querySelector('${cardSelector('review-library')} .status').textContent;`), 'Not installable');
  open();
  input('update'); submit(); command('wait', '--selector', refresh);
  evaluate('window.__staleRefresh = true; return true;');
  click(refresh); command('wait', '--text', 'Search again');
  assert.equal(evaluate('return window.__refreshAttempts;'), 0);
  evaluate('window.__staleRefresh = false; return true;');
  submit(); command('wait', '--selector', refresh);
  click(refresh); command('wait', '--text', 'Connection lost after saving');
  click(refresh); command('wait', '--selector', '[aria-label="example/review-library is in Library"]');
  assert.equal(evaluate('return window.__refreshAttempts;'), 2);
  assert.equal(evaluate('return new Set(window.__refreshRequests.map(request => JSON.stringify(request))).size;'), 1);
  close();
  assert.match(evaluate(`return document.querySelector('${cardSelector('review-library')}').textContent;`), /CLI.*Not installed.*Install/s);
  capture('library', ['Cancel read-only search', 'Reject stale refresh', 'Retry after losing a save response', 'Updated CLI Card', 'Legacy installed controls']);
  assert.deepEqual(evaluate('return window.__installRequests;'), []);
  command('wait', '--selector', '.tool-card[aria-label="review"]');
  assert.match(evaluate('return document.querySelector(\'.tool-card[aria-label="review"]\').textContent;'), /Skill.*Not installed.*Install/s);
  assert.doesNotMatch(evaluate('return document.querySelector(\'.tool-card[aria-label="review"]\').textContent;'), /Skill directory/);
  const reviewCard = cardSelector('review');
  const install = `${reviewCard} .rt-primary`;
  const choice = '[aria-label="Suggested answers"] .chat-choice';
  const lastRequest = () => evaluate('return window.__chatRequests.at(-1);');
  const pendingPlan = () => evaluate('return window.__pendingPlans.at(-1).id;');
  const assertAnswer = message => {
    assert.equal(lastRequest().message, message);
    assert.equal(lastRequest().installCardId, 'fixture-review');
    assert.equal(lastRequest().history.at(-1).text, 'Which setup do you need?');
  };
  click('[aria-label="Remove example/review from chat"]');
  click(install);
  command('wait', '--text', 'Waiting for Codex');
  activateAttachment(attach('example/review-library'));
  assert.deepEqual(attachedRepos(), ['example/review-library']);
  assert.deepEqual(evaluate('return [window.__savedCards.length, window.__installRequests.length, window.__chatRequests.length];'), [4, 0, 5], 'Attaching during Install does not Add, Install or send');
  evaluate('window.__finishInstall(); return true;');
  command('wait', '--text', 'Which setup do you need?');
  assert.equal(evaluate(`return !!document.querySelector('${suggested} button:not(:disabled)');`), false, 'Switching to attachments hides stale Install choices');
  assert.equal(evaluate('return !!document.querySelector(\'[aria-label="Remove repository context"]\');'), false);
  sendChat('Describe the queued repository.');
  command('wait', '--text', 'This repository contains a review library.');
  assert.deepEqual(evaluate('return window.__chatRequests.at(-1);'), {
    message: 'Describe the queued repository.', githubUrls: ['https://github.com/example/review-library'], history: [],
  });
  click(install);
  command('wait', '--selector', choice);
  assert.equal(lastRequest().installCardId, 'fixture-review');
  click(`${choice}:first-child`);
  command('wait', '--text', 'Plan ready for approval.');
  assertAnswer('Default');
  assert.deepEqual(evaluate('return window.__installRequests;'), [], 'Install and choices must only start or continue chat');
  const rejected = pendingPlan();
  navigate('services', 'Services');
  click(`a[href="/#plan-${rejected}"]`);
  command('wait', '--selector', `#plan-${rejected} button`);
  assert.equal(evaluate('return document.querySelector("main h1").textContent;'), 'Library');
  capture('plan', ['Install opened the selected Card in chat', 'Plan details', 'Approval and rejection controls']);
  click(`#plan-${rejected} button:last-child`);
  command('wait', '--text', 'Plan rejected.');
  click(install);
  command('wait', '--selector', choice);
  sendChat('Use the default skill');
  command('wait', '--selector', '.pending-plans li button');
  assertAnswer('Use the default skill');
  const approvedSkill = pendingPlan();
  click(`#plan-${approvedSkill} button:first-child`);
  command('wait', '--selector', `${reviewCard} [aria-label="Enable review for Codex"]`);
  assert.doesNotMatch(evaluate(`return document.querySelector('${reviewCard}').textContent;`), /Install CLI/);
  open();
  const refreshReview = '[aria-label="Refresh detection for example/review"]';
  input('verified'); submit(); command('wait', '--selector', refreshReview);
  click(refreshReview); command('wait', '--selector', '[aria-label="example/review is in Library"]');
  close();
  command('wait', '--text', 'Install CLI');
  open();
  input('mixed'); submit(); command('wait', '--selector', refreshReview);
  click(refreshReview); command('wait', '--selector', '[aria-label="example/review is in Library"]');
  close();
  const desktopApps = '.library-quick-filters button';
  click(desktopApps);
  assert.deepEqual(evaluate('return [...document.querySelectorAll(".card-grid article")].map(card => card.getAttribute("aria-label"));'), ['review']);
  command('wait', '--text', 'Install desktop app');
  click(desktopApps);
  command('wait', '--text', 'Install CLI');
  click(install);
  command('wait', '--selector', choice);
  assert.equal(lastRequest().message, 'Install a CLI from review.');
  click(`${choice}:last-of-type`);
  command('wait', '--selector', '.pending-plans li button');
  assertAnswer('Alternative');
  const approvedCli = pendingPlan();
  click(`#plan-${approvedCli} button:first-child`);
  command('wait', '--selector', `${reviewCard} .status.disabled`);
  assert.match(evaluate(`return document.querySelector('${reviewCard}').textContent;`), /CLI.*Installed · Disabled.*bbbbbbbbbbbbnix.*nixpkgs#review · bbbbbbbbbbbb · disabled/s);
  assert.equal(evaluate(`return document.querySelector('${reviewCard} [aria-label="Enable review for Codex"]').getAttribute('aria-checked');`), 'true');
  const miseCard = cardSelector('review-library');
  click(`${miseCard} .rt-primary`);
  command('wait', '--selector', choice);
  click(`${choice}:first-child`);
  command('wait', '--text', 'Install review-library via mise.');
  const approvedMise = pendingPlan();
  command('wait', '--selector', `#plan-${approvedMise} button`);
  assert.equal(evaluate(`return document.querySelector('#plan-${approvedMise} code').textContent;`), '12.34.56-beta.1');
  click(`#plan-${approvedMise} button:first-child`);
  command('wait', '--selector', `${miseCard} [aria-label="Enable review-library on PATH"]`);
  assert.match(evaluate(`return document.querySelector('${miseCard}').textContent;`), /mise \(npm:review-library\) · 12\.34\.56-beta\.1/);
  assert.deepEqual(evaluate('return window.__installRequests;'), [
    ['/api/installer/reject', { planId: rejected }],
    ['/api/installer/approve', { planId: approvedSkill }],
    ['/api/installer/approve', { planId: approvedCli }],
    ['/api/installer/approve', { planId: approvedMise }],
  ]);
  capture('mixed-cli', ['Skill and CLI receipts matched a saved .GIT URL', 'CLI revision and disabled status', 'Skill remains enabled']);
  evaluate(`window.__service = { id: 'review-service', name: 'review.service', kind: 'service', status: 'enabled', version: '1',
    recipe: { backend: 'systemd', cliId: 'review-cli', source: { githubUrl: 'https://github.com/example/review' } },
    activations: { unit: { enabled: true } }, service: { state: 'active', port: 20128, listening: true, autostart: true } }; return true;`);
  click('[aria-label="Close assistant"]');
  open(); input('verified'); submit(); command('wait', '--selector', refreshReview);
  click(refreshReview); command('wait', '--selector', '[aria-label="example/review is in Library"]'); close();
  navigate('services', 'Services');
  const service = '[aria-label="review.service"]';
  command('wait', '--selector', service);
  assert.match(evaluate(`return document.querySelector(${JSON.stringify(service)}).textContent;`), /TCP 20128 · listening.*Remove.*Stop/s);
  click('[aria-label="Logs for review.service"]');
  assert.match(evaluate('return document.querySelector("dialog:modal").textContent;'), /journalctl --user -u review\.service/);
  click('dialog:modal header button');
  click('[aria-label="Attach review.service to chat"]');
  command('wait', '--text', 'review.service');
  assert.match(evaluate('return document.querySelector(".workspace-attachments").textContent;'), /Service.*review\.service/s);
  click('[aria-label="Close assistant"]');
  click('main .library-heading .primary');
  evaluate(`const form = document.querySelector('dialog:modal form');
    form.elements.cli.value = 'library-cli'; form.elements.port.value = '8123';
    form.elements.args.value = 'serve'; form.elements.secretKeys.value = 'APP_KEY';
    form.requestSubmit(); return true;`);
  command('wait', '--selector', '[aria-label="review-library.service"]');
  assert.deepEqual(evaluate('return window.__serviceRequests;'), [
    { action: 'create-service', componentId: 'library-cli', args: ['serve'], secretKeys: ['APP_KEY'], port: 8123 },
    { planId: 'create-service-fixture' },
  ]);
  assert.match(evaluate('return document.querySelector(\'[aria-label="review-library.service"]\').textContent;'), /Stopped.*TCP 8123/s);
  const remove = '[aria-label="Remove review-library.service"]';
  assert.ok(evaluate(`return document.querySelector(${JSON.stringify(remove)}).getClientRects().length;`), 'Remove must be visible without opening Configuration');
  click(remove);
  const approval = '[aria-label="Review service removal"]';
  command('wait', '--selector', approval);
  assert.deepEqual(evaluate('return window.__serviceRequests.slice(2);'), [{ action: 'uninstall', componentId: 'created-service' }]);
  click(`${approval} button[type="submit"]`);
  assert.equal(evaluate(`
    for (let attempt = 0; attempt < 30; attempt++) {
      if (!document.querySelector(${JSON.stringify(remove)})) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return false;
  `), true, 'Confirmed removal must remove the service card');
  assert.deepEqual(evaluate('return window.__serviceRequests.at(-1);'), { planId: 'remove-service-fixture', approvedRemovals: [] });
  console.log('GitHub and workspace UI checks passed.');
} finally {
  evaluate('window.fetch = window.__searchOriginalFetch; return true;');
}
