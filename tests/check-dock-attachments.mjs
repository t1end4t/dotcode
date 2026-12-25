// Open the sample dock (/?variant=dock, prototype mode) in Orca, then pass its browserPageId.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const [page] = process.argv.slice(2);
assert.ok(page, 'Pass an Orca browserPageId.');
function command(...args) {
  const response = JSON.parse(execFileSync(process.env.ORCA_CLI_COMMAND || 'orca-ide', [...args, '--page', page, '--json'], { encoding: 'utf8' }));
  assert.equal(response.ok, true, JSON.stringify(response.error));
  return response.result;
}
const inspect = expression => JSON.parse(command('eval', '--expression', `JSON.stringify(${expression})`).result);
const url = new URL(inspect('location.href'));
assert.ok(['127.0.0.1', 'localhost'].includes(url.hostname) && url.searchParams.get('variant') === 'dock');
const click = selector => assert.ok(inspect(`(() => { const node = document.querySelector(${JSON.stringify(selector)}); if (!node?.getClientRects().length || node.disabled) return false; node.click(); return true; })()`), `Unavailable: ${selector}`);
const labels = selector => inspect(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(node => node.textContent)`);
const navigate = view => inspect(`(location.hash = ${JSON.stringify(view)})`);
const drag = (source, target) => {
  command('wait', '--selector', source);
  assert.deepEqual(inspect(`(() => {
  const from = document.querySelector(${JSON.stringify(source)}), to = document.querySelector(${JSON.stringify(target)});
  if (!from?.draggable || !to?.getClientRects().length) return null;
  const dataTransfer = new DataTransfer();
  const {left, top} = from.getBoundingClientRect();
  const clientX = Math.ceil(left) + 20, clientY = Math.ceil(top) + 12;
  let preview = null;
  dataTransfer.setDragImage = (element, x, y) => { preview = [element === from, x === clientX - left, y === clientY - top]; };
  (from.querySelector('h2, h3, img') ?? from).dispatchEvent(new DragEvent('dragstart', {dataTransfer, bubbles: true, clientX, clientY}));
  const accepted = !to.dispatchEvent(new DragEvent('dragover', {dataTransfer, bubbles: true, cancelable: true}));
  if (accepted) to.dispatchEvent(new DragEvent('drop', {dataTransfer, bubbles: true, cancelable: true}));
  return {accepted, preview};
  })()`), {accepted: true, preview: [true, true, true]}, `Full card preview and drop: ${source}`);
};
const draft = '.ap-composer .ap-attachments li';
const composer = '.ap-composer';

command('viewport', '--width', '1280', '--height', '900');
command('goto', '--url', `${url.origin}${url.pathname}${url.search}`);
command('wait', '--selector', '.preview-workspace .ap-docked');
const turns = labels('.ap-thread .ap-user');
const repo = '.repository-card[aria-label="ripgrep"]';
drag(repo, composer);
drag(repo, composer);
assert.deepEqual(labels(draft), ['BurntSushi/ripgrep']);
navigate('services');
drag('.service-preview-card[aria-label="llama-server.service"]', composer);
navigate('models');
drag('.model-files li[draggable]', composer);
navigate('unmanaged');
drag('.workspace-row[draggable]', composer);
assert.equal(labels(draft).length, 4);
assert.deepEqual(labels('.ap-thread .ap-user'), turns, 'Dropping does not send a message');
assert.deepEqual(labels('.ap-composer input[type=search], .ap-composer [aria-expanded]'), []);
click('.ap-session:nth-child(2)');
assert.deepEqual(labels(draft), [], 'Attachments stay in their originating draft');
click('.ap-session:first-child');
click('.ap-composer button[aria-label="Remove llama-server.service"]');
assert.equal(labels(draft).length, 3);
command('fill', '--selector', `${composer} textarea`, '--value', 'Fixture follow-up');
click(`${composer} [aria-label="Send message"]`);
assert.deepEqual(labels(draft), []);
assert.equal(labels('.ap-thread [aria-label="Message attachments"] li').length, 3);

command('viewport', '--width', '390', '--height', '844');
command('goto', '--url', `${url.origin}${url.pathname}${url.search}`);
command('wait', '--selector', repo);
assert.equal(inspect('document.querySelector("#assistant").hidden'), true);
drag(repo, '.assistant-toggle');
assert.deepEqual(labels(draft), ['BurntSushi/ripgrep'], 'Dropping on the toggle opens the dock');
click('.ap-dock-header [aria-label="Close assistant"]');
click(`${repo} button[aria-label*="to chat"]`);
command('wait', '--selector', '#assistant:not([hidden]) .ap-composer');
assert.deepEqual(labels(draft), ['BurntSushi/ripgrep']);
assert.deepEqual(labels('.ap-thread .ap-user'), turns, 'The source button does not send');
command('viewport', '--reset');
console.log('Dock attachments: full drag image, desktop drops, and narrow-screen drop and source button passed');
