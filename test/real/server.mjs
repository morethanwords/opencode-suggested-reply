// OPENCODE_BIN=/path/to/opencode node test/real/server.mjs
import assert from 'node:assert/strict';
import {mkdirSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {call, create, enable, home, modelURL, prompts, run, say, script, start, suggested, until, urls, userMessages} from './host.mjs';

function createProject(name, mock) {
  const directory = join(home, name);
  mkdirSync(directory);
  writeFileSync(join(directory, 'opencode.json'), JSON.stringify({providers: {mock}}));
  return directory;
}

await run(async() => {
  const {data: gui} = await call('GET', '/api/plugin/gui?id=suggested-reply&include=files');
  assert.ok(gui.files.some(({path}) => path === 'init.ts'));
  console.log('ok: the window half is served to clients');

  const a = await create();
  const asked = Promise.withResolvers();
  script.wait = asked.promise;
  await say(a, 'fix the header', 'Fixed. Commit it?', 'Commit it?\nCommit it\n80');
  const waiting = suggested(a);
  asked.resolve();
  assert.equal(await waiting, 'Commit it', 'a client that asks right after the answer waits for the suggestion');
  assert.equal(await suggested(a), 'Commit it');
  assert.match(prompts[0], /<user>\nfix the header\n<\/user>\n\n<agent>\nFixed\. Commit it\?\n<\/agent>/);
  assert.doesNotMatch(prompts[0], /<history>/);
  console.log('ok: written by the time the client asks');

  await say(a, 'commit, no push', 'Committed.', 'NONE');
  assert.equal(await suggested(a), undefined);
  console.log('ok: silent when there is nothing to answer');

  const b = await create();
  await say(b, 'rename it, password: hunter2', 'Renamed. Commit it?', 'Commit it?\nCommit it\n20');
  assert.equal(await suggested(b), undefined, 'an unsure model shows nothing');
  assert.match(prompts.at(-1), /<history>\nagent: …Fixed\. Commit it\?\nuser: commit, no push\n<\/history>/);
  assert.doesNotMatch(prompts.at(-1), /hunter2/);
  console.log('ok: learns from other sessions, without secrets');

  await say(b, 'sort the list', 'Sorted. Commit it?', 'Commit it?\nCommit it\n80');
  assert.equal(await suggested(b), 'Commit it');
  const undone = (await userMessages(b)).at(-1).id;
  await call('POST', `/api/session/${b}/revert/stage`, {messageID: undone});
  assert.equal(await suggested(b), undefined);
  await call('DELETE', `/api/session/${b}/revert`);
  assert.equal(await suggested(b), 'Commit it');
  await call('POST', `/api/session/${b}/shell`, {command: 'true'});
  await until('the suggestion gone', async() => !(await suggested(b)));
  console.log('ok: gone after a command of the user');
  await say(b, 'sort it back', 'Sorted. Commit it?', 'Commit it?\nCommit it\n80');
  await enable(false);
  await say(b, 'and the menu', 'Done.', 'NONE');
  await enable(true);
  assert.equal(await suggested(b), undefined);
  console.log('ok: gone with an undone answer and after answers it has not seen');

  await call('POST', `/api/session/${b}/model`, {model: {providerID: 'other', id: 'm'}});
  await say(b, 'thanks', 'Any time. Push it?', 'Push it?\nPush it\n70');
  assert.equal(await suggested(b), 'Push it');
  assert.doesNotMatch(prompts.at(-1), /<history>/, 'another endpoint must not get the excerpts');
  console.log('ok: excerpts stay with their endpoint');

  // The same provider and model under an address of the project's own.
  const second = createProject('second', {settings: {baseURL: modelURL + '/second/v1'}});
  const other = await create(second);
  await say(other, 'build it', 'Built. Ship it?', 'Ship it?\nShip it\n70');
  assert.equal(await suggested(other, second), 'Ship it');
  assert.match(urls.at(-1), /^\/second\//);
  assert.doesNotMatch(prompts.at(-1), /<history>/);
  await say(other, 'yes, ship it', 'Shipped.', 'NONE');
  console.log('ok: a project with its own endpoint keeps to it');

  const c = await create();
  await say(c, 'one more', 'Done. Commit it?', 'NONE');
  assert.match(prompts.at(-1), /<history>/);
  await call('DELETE', `/api/session/${a}`);
  await delay(300);
  await say(c, 'and one more', 'Done again. Commit it?', 'NONE');
  assert.doesNotMatch(prompts.at(-1), /commit, no push/);
  assert.equal(await suggested(a), undefined);
  process.env.WORK_KEY = 'work';
  await start();
  await call('DELETE', `/api/session/${c}`, undefined, null);
  const later = await create();
  await say(later, 'the last one', 'Done. Commit it?', 'NONE');
  assert.match(prompts.at(-1), /user: sort the list/);
  assert.doesNotMatch(prompts.at(-1), /user: and one more/);
  await say(await create(second), 'build it again', 'Built. Ship it?', 'NONE');
  assert.match(prompts.at(-1), /<history>[^]*user: yes, ship it/);
  console.log('ok: a deleted session is forgotten, also when no project was loaded, and only that one');

  // The same address with a key of its own.
  const work = createProject('work', {env: ['WORK_KEY']});
  await say(await create(work), 'build it', 'Built. Commit it?', 'NONE');
  assert.doesNotMatch(urls.at(-1), /second/);
  assert.doesNotMatch(prompts.at(-1), /<history>/);
  const saved = await create(work);
  await call('POST', '/api/integration/mock/connect/key', {key: 'saved'}, work);
  await say(saved, 'build it', 'Built. Commit it?', 'Commit it?\nCommit it\n80');
  const {credentialID} = (await call('GET', `/api/session/${saved}/context`)).data.findLast(({type}) => type === 'assistant');
  assert.ok(credentialID);
  assert.equal(await suggested(saved, work), 'Commit it');
  await say(saved, 'commit it', 'Committed.', 'NONE');
  await say(await create(work), 'build it', 'Built. Commit it?', 'NONE');
  assert.match(prompts.at(-1), /user: commit it/);
  console.log('ok: another account has a history of its own');

  // Long work: the context is compacted, and the agent goes on without a new message.
  const long = await create();
  await say(long, 'move the header', 'Moved. Building.', 'NONE');
  script.answer = '## Objective\n- Move the header';
  await call('POST', `/api/session/${long}/compact`, {});
  await until('a compacted context', async() => !(await userMessages(long)).length);
  await say(long, 'The build has passed', 'Built. Commit it?', 'Commit it?\nCommit it\n80', 'synthetic');
  assert.equal(await suggested(long), 'Commit it');
  assert.match(prompts.at(-1), /<user>\nmove the header\n<\/user>/);
  console.log('ok: a compaction does not end the suggestions');

  await enable(false);
  const d = await create();
  const held = Promise.withResolvers();
  script.hold = held.promise;
  const running = say(d, 'a long one', 'Built. Ship it?', 'Ship it?\nShip it\n90');
  await delay(500);
  await enable(true);
  held.resolve();
  await running;
  assert.equal(await suggested(d), 'Ship it');
  console.log('ok: installs without a restart, a run in progress goes on');
});
