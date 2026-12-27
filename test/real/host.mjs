// A real OpenCode server with this plugin and a scripted model, for `server.mjs` and `desktop.mjs`. It all runs under
// bwrap with a throwaway HOME and its own loopback, so it is offline and never touches a real OpenCode.
// PLUGIN=/path/to/node_modules/opencode-suggested-reply takes an installed package instead of this checkout.
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import http from 'node:http';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const root = process.env.PLUGIN ?? resolve(import.meta.dirname, '../..');
const env = ['OPENCODE_BIN', 'OPENCODE_DESKTOP', 'PLUGIN', 'VULKAN', 'SHOTS'].filter(name => process.env[name]);
const bin = process.env.OPENCODE_BIN;
// The sandbox names its own HOME here; anything else is a real one, which must not be written to.
if(!process.env.HOME || process.env.SUGGESTED_REPLY_HOME !== process.env.HOME) {
  if(!bin) throw new Error('Set OPENCODE_BIN');
  const home = mkdtempSync(join(tmpdir(), 'suggested-reply-'));
  const binds = env.flatMap(name => [name === 'SHOTS' ? '--bind' : '--ro-bind', process.env[name], process.env[name]]);
  const {status} = spawnSync('bwrap', [
    '--unshare-all', '--die-with-parent', '--clearenv', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    '--bind', home, home, ...binds, '--setenv', 'HOME', home, '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin',
    '--setenv', 'SUGGESTED_REPLY_HOME', home, ...env.flatMap(name => ['--setenv', name, process.env[name]]),
    '--chdir', home, process.execPath, process.argv[1]
  ], {stdio: 'inherit'});
  rmSync(home, {recursive: true, force: true});
  process.exit(status ?? 1);
}

export const PORT = 4999;
const MODEL_PORT = 4100;
export const modelURL = `http://127.0.0.1:${MODEL_PORT}`;
export const home = process.env.HOME;
export const project = join(home, 'project');
mkdirSync(join(home, '.config/opencode'), {recursive: true});
mkdirSync(project);
const model = (baseURL) => ({
  name: 'Mock', package: 'aisdk:@ai-sdk/openai-compatible', settings: {baseURL, apiKey: 'none'},
  models: {m: {name: 'M', limit: {context: 100000, output: 1000}}}
});
const configure = (plugins) => writeFileSync(join(home, '.config/opencode/opencode.json'), JSON.stringify({
  plugins, model: 'mock/m', providers: {mock: model(modelURL + '/v1'), other: model(modelURL + '/other/v1')}
}));
configure([root]);

// The scripted model: `answer` for the agent, `suggestion` for the plugin, the rest (titles) is noise.
export const script = {answer: '', suggestion: '', wait: Promise.resolve(), hold: Promise.resolve()};
export const prompts = [];
export const urls = [];
http.createServer(async(req, res) => {
  let body = '';
  for await(const chunk of req) body += chunk;
  const {messages, model} = JSON.parse(body);
  const last = messages.at(-1).content;
  const text = typeof last === 'string' ? last : last.map(part => part.text ?? '').join('\n');
  const own = text.includes('one-tap suggestion');
  if(own) {
    prompts.push(text);
    urls.push(req.url);
    await script.wait;
  } else await script.hold;
  res.writeHead(200, {'content-type': 'text/event-stream'});
  const chunk = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({id: 'x', object: 'chat.completion.chunk', created: 1, model, choices: [{index: 0, delta, finish_reason}]})}\n\n`);
  chunk({role: 'assistant', content: own ? script.suggestion : script.answer});
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
}).listen(MODEL_PORT, '127.0.0.1');

let output, server;
export let password;
export async function start() {
  if(server) {
    server.kill();
    await once(server, 'exit');
  }
  output = '';
  server = spawn(bin, ['serve', '--port', String(PORT)], {cwd: project, env: process.env});
  for(const stream of [server.stdout, server.stderr]) stream.on('data', data => output += data);
  password = undefined;
  for(let i = 0; i < 200 && !password; ++i) {
    await delay(50);
    password = /password (\S+)/.exec(output)?.[1];
  }
}
await start();

// Without a directory the server answers with no project, and so no plugin, loaded.
export async function call(method, path, body, directory = project) {
  const url = new URL(path, `http://127.0.0.1:${PORT}`);
  if(directory) url.searchParams.set('location[directory]', directory);
  const authorization = 'Basic ' + Buffer.from('opencode:' + password).toString('base64');
  const res = await fetch(url, {method, headers: {authorization, 'content-type': 'application/json'}, body: body && JSON.stringify(body)});
  const text = await res.text();
  if(!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : undefined;
}
export const suggested = async(sessionID, directory) =>
  (await call('POST', '/api/rpc/suggested-reply/get', {input: {sessionID}}, directory)).output.text;
export async function say(sessionID, text, answer, suggestion, as = 'prompt') {
  Object.assign(script, {answer, suggestion});
  const {idle = 0} = (await call('GET', `/api/session/${sessionID}`)).data.time;
  await call('POST', `/api/session/${sessionID}/${as}`, {text});
  for(let i = 0; i < 200; ++i) {
    const {time} = (await call('GET', `/api/session/${sessionID}`)).data;
    if((time.idle ?? 0) > idle && time.idle >= time.busy) return;
    await delay(25);
  }
  throw new Error('The run did not end');
}
export const userMessages = async sessionID =>
  (await call('GET', `/api/session/${sessionID}/context`)).data.filter(({type}) => type === 'user');
export const create = async(directory = project) => (await call('POST', '/api/session', {location: {directory}})).data.id;

export async function until(what, check, details = () => '') {
  for(let i = 0; i < 100; ++i) {
    const value = await check();
    if(value) return value;
    await delay(100);
  }
  throw new Error(`Never: ${what}\n${await details()}`);
}
const loaded = expected => until(`the plugin ${expected ? 'on' : 'off'}`, async() =>
  (await call('GET', '/api/plugin')).data.some(plugin => plugin.id === 'suggested-reply') === expected);
export async function enable(enabled) {
  configure(enabled ? [root] : []);
  await loaded(enabled);
}

export async function run(scenario) {
  try {
    await loaded(true);
    await scenario();
  } catch(error) {
    console.error(error);
    console.error(output.split('\n').filter(line => /suggested|error|plugin/i.test(line)).slice(-15).join('\n').slice(0, 3000));
    process.exitCode = 1;
  }
  server.kill();
  process.exit();
}
