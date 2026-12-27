import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {stripTypeScriptTypes} from 'node:module';
import {test} from 'node:test';

const source = stripTypeScriptTypes(readFileSync(new URL('../gui/init.ts', import.meta.url), 'utf8'))
.replace(/^import .*$/m, '').replace('export default', 'return');

// The window half over a scripted host: one composer, one routed session and a server that answers on demand.
function mount() {
  const signal = () => {
    const slots: ((...args: any[]) => void)[] = [];
    return {Connect: (slot: typeof slots[number]) => slots.push(slot), fire: (...args: unknown[]) => slots.forEach(slot => slot(...args))};
  };
  const host = {ghost: undefined as string | undefined, text: '', shell: false, ok: true, session: undefined as any, calls: [] as string[], replies: {} as Record<string, any>};
  const Composer = {
    TextChanged: signal(), FocusChanged: signal(), Quotable: () => !host.shell, Focused: () => true, Composing: () => false,
    IsEmpty: () => !host.text, SetGhostText(text: string) {host.ghost = text;}, ClearGhostText() {host.ghost = undefined;},
    InsertText(text: string) {host.text += text; host.ghost = undefined; Composer.TextChanged.fire(host.text);}
  };
  const Sessions = {Routed: () => host.session, RoutedChanged: signal(), Changed: signal()};
  const Server = {async RpcAsync(id: string, method: string, input: any) {
    host.calls.push(`${id}.${method}:${input.sessionID}`);
    return {ok: host.ok, json: {output: await host.replies[input.sessionID] ?? {}}};
  }};
  const commands: Record<string, () => unknown> = {};
  new Function('plugin', 'task', source)({defineWindow: (setup: any) => setup({
    GetService: (name: string) => ({Composer, Sessions, Server} as any)[name],
    AddCommand: ({id, run}: any) => {commands[id] = run;}
  })}, {defer: (run: () => void) => queueMicrotask(run)});
  const settle = async() => {for(let i = 0; i < 20; ++i) await Promise.resolve();};
  const open = async(id: string, extra = {}) => {
    host.session = {id, directory: '/p', busy: false, messagesVersion: 1, ...extra};
    Sessions.RoutedChanged.fire(host.session);
    await settle();
  };
  return {host, commands, Composer, settle, open, async suggest(text: string) {
    host.replies = {a: {text}};
    await open('a');
  }, pending() {
    const {promise, resolve} = Promise.withResolvers<object>();
    host.replies = {a: promise};
    return resolve;
  }, async change(extra: object) {
    Object.assign(host.session, extra);
    Sessions.Changed.fire(host.session);
    await settle();
  }};
}

test('an open session shows its suggestion, Tab fills it and leaves other Tabs alone', async() => {
  const {host, commands, suggest} = mount();
  assert.equal(commands.accept!(), false);
  await suggest('Commit it');
  assert.equal(host.ghost, 'Commit it');
  assert.notEqual(commands.accept!(), false);
  assert.deepEqual([host.text, host.ghost], ['Commit it', undefined]);
  assert.equal(commands.accept!(), false);
});

test('a run hides it, the new answer brings its own once it is written', async() => {
  const {host, suggest, pending, change, settle} = mount();
  await suggest('Commit it');
  await change({busy: true, messagesVersion: 2});
  assert.equal(host.ghost, undefined);
  const write = pending();
  await change({busy: false, messagesVersion: 3});
  assert.equal(host.ghost, undefined);
  write({text: 'Push it'});
  await settle();
  assert.equal(host.ghost, 'Push it');
});

test('a late reply never shows in another session; subagents are not asked about', async() => {
  const {host, open, pending, settle} = mount();
  const write = pending();
  await open('a');
  await open('child', {parentId: 'a'});
  write({text: 'Commit it'});
  await settle();
  assert.equal(host.ghost, undefined);
  assert.deepEqual(host.calls, ['suggested-reply.get:a']);
});

test('a draft hides it and clearing the draft brings it back; the shell mode never gets it', async() => {
  const {host, commands, Composer, suggest, settle} = mount();
  await suggest('Commit it');
  const type = async(text: string) => {host.text = text; host.ghost = undefined; Composer.TextChanged.fire(text); await settle();};
  await type('no');
  assert.equal(host.ghost, undefined);
  assert.equal(commands.accept!(), false);
  await type('');
  assert.equal(host.ghost, 'Commit it');
  host.shell = true;
  await type('');
  assert.equal(commands.accept!(), false, 'a suggestion is not a shell command');
  host.shell = false;
  commands.accept!();
  assert.deepEqual([host.text, host.ghost], ['', 'Commit it'], 'Tab never fills in what was not shown');
  commands.accept!();
  assert.equal(host.text, 'Commit it');
});

test('Tab right after a switch does not bring the suggestion of the session before', async() => {
  const {host, commands, open, suggest} = mount();
  await suggest('Commit it');
  const opened = open('b');
  assert.equal(commands.accept!(), false);
  await opened;
  assert.equal(host.text, '');
});

test('a failed request is made again on the next focus, not on every key', async() => {
  const {host, Composer, settle, suggest} = mount();
  host.ok = false;
  await suggest('Commit it');
  assert.equal(host.ghost, undefined);
  host.ok = true;
  Composer.TextChanged.fire('');
  await settle();
  assert.equal(host.calls.length, 1);
  Composer.FocusChanged.fire(true);
  await settle();
  assert.equal(host.ghost, 'Commit it');
});
