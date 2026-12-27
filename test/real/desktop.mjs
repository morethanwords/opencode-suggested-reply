// OPENCODE_BIN=… OPENCODE_DESKTOP=/unpacked/opencode-desktop/usr node test/real/desktop.mjs
// Drives the real client without a window, over its own Drive endpoint (packages/protocol/src/simulation.ts in opencode).
// SHOTS=/dir also saves what it draws; that needs VULKAN, the `usr` of unpacked mesa-vulkan-drivers and libvulkan1.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {call, home, password, PORT, project, root, run, say, script, suggested, until, userMessages} from './host.mjs';

const {OPENCODE_DESKTOP, SHOTS, VULKAN} = process.env;
const registry = join(home, 'drive');
// The client takes a moment to draw what the server already has.
const DRAWN = 700;
let shots = 0;

async function open(port) {
  mkdirSync(registry, {recursive: true});
  const url = `ws://127.0.0.1:${port}`;
  writeFileSync(join(registry, 'test.json'), JSON.stringify({
    endpoints: {ui: url}, viewport: {cols: 1000, rows: 640}, display: {scale: 1.5, theme: 'dark'}
  }));
  // A server on another machine: under a name of its own, with the plugin's folder out of the client's reach.
  const hosts = join(home, 'hosts');
  writeFileSync(hosts, '127.0.0.1 localhost remote.test\n');
  const client = spawn('bwrap', [
    '--dev-bind', '/', '/', '--tmpfs', root, '--ro-bind', hosts, '/etc/hosts', '--die-with-parent',
    join(OPENCODE_DESKTOP, 'bin/opencode'), '--server', `http://remote.test:${PORT}`, '--directory', project
  ], {
    env: {
      ...process.env, OPENCODE_DRIVE: 'test', DRIVE_REGISTRY_DIR: registry, RUNE_DIRS_ROOT: join(home, 'client'), OPENCODE_SERVER_PASSWORD: password,
      ...(VULKAN && {LD_LIBRARY_PATH: join(VULKAN, 'lib/x86_64-linux-gnu'), VK_ICD_FILENAMES: join(VULKAN, 'share/vulkan/icd.d/lvp_icd.json')})
    }
  });
  let log = '';
  for(const stream of [client.stdout, client.stderr]) stream.on('data', data => log += data);
  for(let i = 0; i < 300 && !log.includes('serving'); ++i) await delay(100);
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error('No client: ' + log.slice(-2000)));
  });

  const waiting = new Map();
  socket.onmessage = ({data}) => {
    const {id, error, result} = JSON.parse(data);
    const {resolve, reject} = waiting.get(id);
    if(error) reject(new Error(JSON.stringify(error)));
    else resolve(result);
  };
  const ui = (method, params = {}) => new Promise((resolve, reject) => {
    const id = waiting.size + 1;
    waiting.set(id, {resolve, reject});
    socket.send(JSON.stringify({jsonrpc: '2.0', id, method: `ui.${method}`, params}));
  });
  const shot = async name => {
    if(!SHOTS) return;
    const image = Object.values(await ui('captureImage')).find(value => typeof value === 'string' && value.length > 1000);
    writeFileSync(join(SHOTS, `${++shots}-${name}.png`), Buffer.from(image, 'base64'));
  };
  const see = (what, check) => until(what, check, async() => {
    await shot('failed');
    return `${JSON.stringify(await ui('state'))}\n${log.slice(-1500)}`;
  });
  const click = async(what, test) => {
    const element = await see(what, async() => (await ui('state')).elements.find(({id}) => test(id)));
    await ui('click', {target: element.num, x: 5, y: 5});
  };
  const press = async key => {
    await delay(DRAWN);
    await ui('press', {key});
    await delay(300);
  };
  return {ui, shot, until: see, click, press, close: () => {
    socket.close();
    client.kill();
  }};
}

await run(async() => {
  const sessions = async() => (await call('GET', '/api/session')).data;

  const messages = (id, count) => app.until(`message ${count}`, async() => {
    const texts = (await userMessages(id)).map(({text}) => text);
    return texts.length === count && texts;
  });

  let app = await open(4200);
  await app.click('the question about the plugin', id => id === 'plugin-trust-enable');
  await delay(1000);
  Object.assign(script, {answer: 'Fixed. Shall I put it into git?', suggestion: 'Shall I put it into git?\nYes, commit it\n80'});
  await app.ui('type', {text: 'fix the header'});
  await app.ui('enter');
  const {id} = await app.until('a session', async() => (await sessions())[0]);
  await app.until('a suggestion', () => suggested(id));
  await delay(DRAWN);
  await app.shot('suggestion');
  // Shell mode: an empty field too, where a suggestion would become a command.
  await app.ui('type', {text: '!'});
  await app.press('Tab');
  await app.shot('shell');
  await app.click('the composer', element => element === 'prompt');
  await app.press('Escape');
  await app.press('Tab');
  await app.shot('back');
  Object.assign(script, {answer: 'Committed.', suggestion: 'NONE'});
  await app.press('Tab');
  await app.shot('accepted');
  await app.ui('enter');
  assert.deepEqual(await messages(id, 2), ['fix the header', 'Yes, commit it']);
  console.log('ok: shown in the composer, Tab fills it, Enter sends it, a shell command never gets it');

  await app.until('the second answer', () => app.ui('matches', {text: 'Committed.'}));
  await delay(DRAWN);
  await app.shot('silent');
  Object.assign(script, {answer: 'Pushed. Deploy now?', suggestion: 'Deploy now?\nDeploy it\n90'});
  await app.press('Tab');
  await app.ui('type', {text: 'push'});
  await app.ui('enter');
  assert.equal((await messages(id, 3)).at(-1), 'push');
  console.log('ok: Tab adds nothing when there is no suggestion');

  await app.until('the third suggestion', () => suggested(id));
  await delay(DRAWN);
  Object.assign(script, {answer: 'Waiting.', suggestion: 'NONE'});
  await app.ui('type', {text: 'wait'});
  await app.ui('enter');
  assert.equal((await messages(id, 4)).at(-1), 'wait');
  console.log('ok: own words replace it');
  app.close();

  await delay(500);
  await say(id, 'any news', 'Ready. Merge it?', 'Merge it?\nMerge it\n90');
  app = await open(4201);
  await delay(2000);
  await app.click('the home button', element => element === 'home');
  await app.click('the session on the home screen', element => element === `r-${id}`);
  await app.until('its last answer', () => app.ui('matches', {text: 'Ready. Merge it?'}));
  await app.click('the composer', element => element === 'prompt');
  await delay(DRAWN);
  await app.shot('reopened');
  Object.assign(script, {answer: 'Merged.', suggestion: 'NONE'});
  await app.press('Tab');
  await app.ui('enter');
  assert.equal((await messages(id, 6)).at(-1), 'Merge it');
  console.log('ok: written while the client was closed, there when it opens');
  app.close();
});
