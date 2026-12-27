import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {buildPrompt, mask, onlyTunes, parseReply, route, similarMoments} from '../src/suggest.ts';

test('a reply counts only under a sentence the agent really wrote, sure enough and as one short message', () => {
  const answer = 'Fixed `a.ts`, not committed (none of it).\n\n**Run** the full test suite?';
  const question = 'Run the full test suite?';
  const cases: [string, string | undefined][] = [
    [`${question}\nYes, run it\n45`, 'Yes, run it'],
    ['Line 1: **Run** the full test suite?\n\nLine 2: «Yes, run it»\nLine 3: 80', 'Yes, run it'],
    [`${question}\nYes, run it\n44`, undefined], [`${question}\nYes, run it`, undefined],
    ['Commit it?\nYes, commit it\n90', undefined], ['NONE', undefined], ['None\nYes, commit it\n90', undefined],
    [`${question}\nNONE\n90`, undefined], [`${question}\n/undo\n90`, undefined], [`${question}\n!ls\n90`, undefined],
    [`${question}\nRun it?\n90`, undefined], [`${question}\n要运行吗？\n90`, undefined],
    ['un the full test suite?\nYes, run it\n90', undefined],
    [`${question}\nWait. Then start\n90`, undefined], [`${question}\n${'x'.repeat(81)}\n90`, undefined], ['', undefined]
  ];
  for(const [raw, expected] of cases) assert.equal(parseReply(raw, answer), expected, raw);
  assert.equal(parseReply('要提交吗？\n提交\n90', '已修复。要提交吗？'), '提交');
});

test('similar moments come first, whatever the word endings', () => {
  const history = [
    ...Array.from({length: 12}, (_, i) => ({answer: `Fixed test number ${i}.`, next: 'ok'})),
    {answer: 'Uploaded the archive.', next: 'Delete the old one'}
  ];
  const answer = 'Uploading archives finished.';
  assert.equal(similarMoments(history, answer)[0]?.next, 'Delete the old one');
  assert.equal(similarMoments(history, answer).length, 10);
  assert.doesNotMatch(buildPrompt({earlier: [], user: 'upload it', answer, history: []}), /history/);
});

test('secrets are masked', () => {
  const cases: [string, string][] = [
    ['use this\npassword: hunter2\nBearer abc.def then', 'use this\npassword: […]\n[…] then'],
    ['push with ghp_' + 'a'.repeat(36) + ' please', 'push with […] please'],
    ['[default]\naws_secret_access_key = abc/def\nAWS_SECRET_ACCESS_KEY=abc', '[default]\naws_secret_access_key = […]\nAWS_SECRET_ACCESS_KEY=[…]'],
    ['{\n  "accessToken": "abc",\n  "clientSecret": "abc"\n}', '{\n  "accessToken": […]\n  "clientSecret": […]\n}'],
    ['the key is npm_' + 'a'.repeat(36), 'the key is […]'],
    ['connect to postgres://admin:hunter2@db/app', 'connect to postgres://admin:[…]@db/app'],
    ['-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----\nuse it', '[…]\nuse it'],
    ['open http://localhost:8080/a and mail a@b.c', 'open http://localhost:8080/a and mail a@b.c']
  ];
  for(const [text, masked] of cases) assert.equal(mask(text), masked);
});

test('any difference in the setup is another route', () => {
  const provider = {id: 'azure', settings: {resourceName: 'home'}};
  const model = {package: 'azure/responses', settings: {apiKey: 'k', resourceName: 'home'}};
  const own = route(provider, model);
  assert.match(own, /^[0-9a-f]{64}$/);
  assert.equal(route({...provider}, {...model}), own);
  for(const other of [{id: 'mine'}, {settings: {region: 'eu'}}, {experimental: {identity: 'work'}}]) {
    assert.notEqual(route({...provider, ...other}, model), own);
  }
  for(const other of [{package: 'azure/messages'}, {settings: undefined}, {settings: {apiKey: 'new', resourceName: 'home'}}, {headers: {'x-config': 'a'}}]) {
    assert.notEqual(route(provider, {...model, ...other}), own);
  }
  process.env.SUGGESTED_REPLY_KEY = 'a';
  const accounts = [undefined, {id: 'a'}, {id: 'b'}, {name: 'SUGGESTED_REPLY_KEY'}].map(account => route(provider, model, account));
  process.env.SUGGESTED_REPLY_KEY = 'b';
  accounts.push(route(provider, model, {name: 'SUGGESTED_REPLY_KEY'}));
  assert.equal(new Set(accounts).size, 5);
  const template = {settings: {baseURL: 'https://${suggested-reply.host}/v1'}};
  process.env['suggested-reply.host'] = 'a';
  const a = route(provider, template);
  process.env['suggested-reply.host'] = 'b';
  assert.notEqual(route(provider, template), a);
});

test('a variant that changes more than the thinking may go to another address', () => {
  assert.equal(onlyTunes({settings: {reasoningEffort: 'low', thinking: {type: 'enabled'}, include: [], maxOutputTokens: 1}}), true);
  for(const settings of [{baseURL: 'https://a'}, {region: 'eu'}, {workspaceID: 'w'}, {apiKey: 'k'}, {reasoningBaseURL: 'https://a'}]) assert.equal(onlyTunes({settings}), false);
  assert.equal(onlyTunes({headers: {'x-config': 'a'}}), false);
});

test('both manifests name one version', () => {
  const read = (file: string) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  assert.equal(/^version = "(.+)"$/m.exec(read('gui/plugin.toml'))?.[1], JSON.parse(read('package.json')).version);
});
