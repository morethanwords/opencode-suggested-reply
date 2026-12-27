# opencode-suggested-reply

The message you are likely to send next, in grey in the empty composer of [OpenCode](https://opencode.ai) Desktop.
**Tab** fills it in, **Enter** sends it, your own text replaces it.

![The agent asks whether to commit, "Yes, commit it" appears in grey in the composer, Tab fills it in and Enter sends it](https://raw.githubusercontent.com/morethanwords/opencode-suggested-reply/HEAD/demo.gif)

- **Ready before you look.** The server writes the suggestion the moment an answer ends, even with no client open.
- **Learns from you.** It looks at how you replied to similar answers before, in any project: which steps you really ask
  for and how you word them.
- **Quiet.** When the answer leaves nothing obvious to say, or the model is not sure, nothing is shown.

## Install

```sh
opencode plugin add opencode-suggested-reply
```

The Desktop app asks once whether to enable it. It needs OpenCode 2.6.7 or later, both the server and the app; with a
remote server, install it there. The terminal and mobile clients show nothing, and the server would still make its
requests, so with those alone there is no reason to install it.

To turn it off, remove it from `plugins` in `opencode.json`, or add `"-suggested-reply"` after it.

## What it costs

One extra request after every answer in a main session, about 3k tokens, to the model that wrote the answer, at its
`low` effort when it has one. The session itself does not change.

## What it sends and keeps

- A request holds the end of the answer, your last message, the beginnings of up to eight messages before it, and the
  ten most similar past moments: the end of an answer and the beginning of what you said next.
- **Past moments come from all your projects.** They only go back to the same provider set up in the same way: one with
  another address, header, key or sign-in counts as another. Not told apart are the models of a provider, the
  accounts it rotates by itself, and where a gateway such as OpenRouter passes a request on.
- The moments, up to 2000 for each such provider, and the end of the last answer of every session stay in OpenCode's own
  storage on the server and are deleted together with their session. The plugin has to be there for that: what it misses
  while it is off it deletes at its next start, and removing the plugin leaves the moments where they are.
- What looks like a password, a key or a token is masked first. That is a pattern match, not a guarantee.
- The request goes straight to the model's configured provider. Plugins that reroute the requests of a session, or cut
  something out of them, do not see this one: with such a plugin, do not install this one. A sign-in that works only
  inside a session, such as the Azure CLI's, gets no suggestions, nor does a model with a variant that changes the
  address, the key or the headers.

## How it stays quiet

The model has to quote the sentence of the answer it reacts to and say how sure it is. A quote that is not in the
answer, a question, a long reply or less than 45% shows nothing.

## Other clients

Any client of the server can ask for the suggestion:

```
POST /api/rpc/suggested-reply/get?location[directory]=<the session's directory>
{"input": {"sessionID": "…"}}
```

The answer is `{"output": {"text": "…"}}`, or an empty `output` when there is none. Right after an answer of the agent it
waits until the suggestion is written.

## Development

With Node 24, `npm install` is enough for `npm test` and `npm run typecheck`. `npm run test:server` and
`npm run test:desktop` run a real OpenCode on Linux, offline in a sandbox; what they need is at the top of
`test/real/*.mjs`.

## License

MIT
