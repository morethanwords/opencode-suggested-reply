import {Plugin} from '@opencode/plugin';
import {ID, SuggestedReply} from './rpc.ts';
import {answerExcerpt, buildPrompt, mask, onlyTunes, parseReply, replyExcerpt, route, type Moment} from './suggest.ts';

const EARLIER_MESSAGES = 8;
const MAX_HISTORY = 2000;
const HISTORY = 'history/';
const ANSWERED = 'answered/';
const REPLY = 'reply/';

type Answered = {route: string, userID: string, answer: string};
type StoredMoment = Moment & {sessionID: string};
// `run` is when the session's last run began: once another begins, the reply is out of date.
type Reply = {run?: number, text: string};

export default Plugin.define({
  id: ID,
  async setup(ctx) {
    const {storage} = ctx;
    // What is being written now, by session. A client that asks meanwhile waits for it.
    const runs = new Map<string, {controller: AbortController, done: Promise<void>}>();
    // The user's latest messages before a compaction, which takes them out of the context: [id, text] by session.
    const compacted = new Map<string, [string, string][]>();
    const events = new AbortController();
    const warnUnless = (signal: AbortSignal) => (error: unknown) => {
      if(!signal.aborted) console.warn(`[${ID}]`, error instanceof Error ? error.message : error);
    };

    const warn = warnUnless(events.signal);

    async function* scan(prefix: string) {
      let after: string | undefined;
      do {
        const page = await storage.scan({prefix, ...(after !== undefined && {after})});
        yield* page.entries;
        after = page.next;
      } while(after !== undefined);
    }

    // Leaves room for the one that is about to be added.
    async function moments(prefix: string) {
      const rows: {key: string, value: StoredMoment}[] = [];
      for await(const row of scan(prefix)) rows.push(row as unknown as typeof rows[number]);
      for(const {key} of rows.splice(0, rows.length + 1 - MAX_HISTORY)) await storage.remove(key);
      return rows.map(({value}) => value);
    }

    // The active context: what a revert took out is not here.
    async function read(sessionID: string) {
      const messages = await ctx.session.context({sessionID});
      const users = new Map(compacted.get(sessionID));
      for(const message of messages) if(message.type === 'user') users.set(message.id, message.text);
      return {messages, users: [...users].slice(-1 - EARLIER_MESSAGES)};
    }

    async function suggest(sessionID: string, signal: AbortSignal) {
      await storage.remove(REPLY + sessionID);
      const session = await ctx.session.get({sessionID});
      if(session.parentID) return;
      const {messages, users: latest} = await read(sessionID);
      const answer = messages.findLast(message => message.type === 'assistant');
      const users = latest.map(([id, text]) => ({id, text: mask(text)}));
      const user = users.pop();
      if(answer?.type !== 'assistant' || !user) return;
      const text = mask(answer.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n')).trim();
      if(!text) return;

      const {providerID, id} = answer.model;
      const model = (await ctx.model.list()).data.find(item => item.providerID === providerID && item.id === id);
      // An excerpt never goes to an endpoint that has not seen it, and a variant can name one of its own.
      if(!model || !(model.variants ?? []).every(variant => onlyTunes(variant))) return;
      const {data: provider} = await ctx.provider.get({providerID});
      const account = await ctx.integration.connection.active(provider.integrationID ?? providerID);
      // Another sign-in was chosen while the answer was being written.
      if(answer.credentialID && answer.credentialID !== (account?.type === 'credential' ? account.id : undefined)) return;
      const to = route(provider, model, account);
      const prefix = `${HISTORY}${to}/`;
      await reconciled;
      const history = await moments(prefix);
      signal.throwIfAborted();

      // The message that began this run is the reply to the answer before it, unless a stopped run came between.
      const last = await storage.get(ANSWERED + sessionID) as Answered | undefined;
      if(last?.route === to && last.userID === users.at(-1)?.id && user.text.trim()) {
        const moment: StoredMoment = {sessionID, answer: last.answer, next: replyExcerpt(user.text)};
        await storage.set(`${prefix}${Date.now()}-${sessionID}`, moment);
        history.push(moment);
      }
      const answered: Answered = {route: to, userID: user.id, answer: answerExcerpt(text)};
      await storage.set(ANSWERED + sessionID, answered);

      const {text: raw} = await ctx.experimental.generate.text({
        prompt: buildPrompt({earlier: users.map(message => message.text), user: user.text, answer: text, history}),
        model: {providerID, id, ...(model.variants?.some(variant => variant.id === 'low') && {variant: 'low'})}
      }, {signal});
      const next = parseReply(raw, text);
      signal.throwIfAborted();
      if(!next) return;
      const reply: Reply = {run: session.time.busy, text: next};
      await storage.set(REPLY + sessionID, reply);
    }

    function stop(sessionID: string) {
      const run = runs.get(sessionID);
      run?.controller.abort();
      runs.delete(sessionID);
      return run?.done;
    }

    async function forget(sessionIDs: ReadonlySet<string>) {
      if(!sessionIDs.size) return;
      for await(const {key, value} of scan(HISTORY)) {
        if(sessionIDs.has((value as unknown as StoredMoment).sessionID)) await storage.remove(key);
      }
      // Last: it is what `forgetGone` finds a session by, should the server stop halfway.
      for(const sessionID of sessionIDs) {
        await storage.remove(REPLY + sessionID);
        await storage.remove(ANSWERED + sessionID);
      }
    }

    // Events have no replay, and a session can be deleted while no project, and so no copy of this plugin, is loaded.
    async function forgetGone() {
      const gone = new Set<string>();
      for await(const {key} of scan(ANSWERED)) {
        const sessionID = key.slice(ANSWERED.length);
        await ctx.session.get({sessionID}).catch(error => {
          if(error?._tag === 'SessionNotFoundError') gone.add(sessionID);
        });
      }
      await forget(gone);
    }

    // The session waits for its hooks and fails with them, so they start the work and never wait for it.
    const registrations = await Promise.all([
      ctx.rpc.register(SuggestedReply, {
        async get(input) {
          const {sessionID} = input as {sessionID: string};
          await runs.get(sessionID)?.done;
          const reply = await storage.get(REPLY + sessionID) as Reply | undefined;
          if(!reply) return {};
          // An undone answer stays in the session until the next message.
          const {revert, time} = await ctx.session.get({sessionID});
          return revert || time.busy !== reply.run ? {} : {text: reply.text};
        }
      }),
      // Every step, not only a run's first: another plugin's idle hook can continue the run after a suggestion.
      ctx.session.hook('experimental.step', ({sessionID}) => {
        stop(sessionID);
        void storage.remove(REPLY + sessionID).catch(warn);
      }),
      ctx.session.hook('compaction', async({sessionID}) => {
        await read(sessionID).then(({users}) => compacted.set(sessionID, users)).catch(warn);
      }),
      ctx.session.hook('experimental.idle', ({sessionID}) => {
        stop(sessionID);
        const controller = new AbortController();
        const done = suggest(sessionID, controller.signal).catch(warnUnless(controller.signal)).finally(() => {
          if(runs.get(sessionID)?.controller === controller) runs.delete(sessionID);
        });
        runs.set(sessionID, {controller, done});
      })
    ]);

    void (async() => {
      for await(const {type, data: {sessionID}} of ctx.event.subscribe({
        types: ['session.deleted', 'session.revert.committed', 'session.shell.started'], signal: events.signal
      })) {
        await stop(sessionID);
        // The user's own command may have done what the suggestion asks for, and it starts no run.
        if(type === 'session.shell.started') {
          await storage.remove(REPLY + sessionID).catch(warn);
          continue;
        }
        compacted.delete(sessionID);
        // Subagents go with their session and have nothing here.
        await storage.get(ANSWERED + sessionID).then(async answered => {
          if(answered) await forget(new Set([sessionID]));
        }).catch(warn);
      }
    })().catch(warn);
    const reconciled = forgetGone().catch(warn);

    return async() => {
      events.abort();
      for(const {controller} of runs.values()) controller.abort();
      await Promise.all(registrations.map(registration => registration.dispose()));
    };
  }
});
