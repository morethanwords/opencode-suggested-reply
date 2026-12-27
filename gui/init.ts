import plugin from '@opencode/plugin';

export default plugin.defineWindow(ctx => {
  const Composer = ctx.GetService('Composer');
  const Server = ctx.GetService('Server');
  const Sessions = ctx.GetService('Sessions');

  // The suggestion for one state of the open session's messages; a new message makes it another state.
  type Suggestion = {key: string, text?: string};
  let current: Suggestion | undefined;
  let shown = false;

  function routedKey(session = Sessions.Routed()) {
    return session && !session.busy && !session.parentId ? `${session.id} ${session.messagesVersion}` : undefined;
  }

  // Quotable: not in the shell mode, where a suggestion would become a command.
  function suggestion() {
    if(!current || current.key !== routedKey()) return;
    return Composer.Quotable() && Composer.IsEmpty() && !Composer.Composing() ? current.text : undefined;
  }

  function render() {
    const text = suggestion();
    if(text) Composer.SetGhostText(text, {kind: 'suggestion'});
    else if(shown) Composer.ClearGhostText();
    shown = !!text;
  }

  async function update() {
    const session = Sessions.Routed();
    const key = routedKey(session);
    if(current?.key === key) return render();
    const state: Suggestion | undefined = current = key === undefined ? undefined : {key};
    render();
    if(!session || !state) return;
    // Right after an answer the server replies once the suggestion is written.
    const response = await Server.RpcAsync('suggested-reply', 'get', {sessionID: session.id}, {directory: session.directory, timeout: 60});
    if(current !== state) return;
    if(response.ok) state.text = response.json?.output?.text;
    // The next change of the session or the focus asks again.
    else current = undefined;
    render();
  }

  // Host signals can fire in the middle of an edit.
  const refresh = () => {task.defer(() => {void update();});};
  Sessions.RoutedChanged.Connect(refresh);
  Sessions.Changed.Connect(session => {
    if(session.id === Sessions.Routed()?.id) refresh();
  });
  Composer.FocusChanged.Connect(refresh);
  Composer.TextChanged.Connect(() => {task.defer(render);});

  ctx.AddCommand({
    id: 'accept', title: 'Suggested reply: Accept', section: 'prompt', bind: 'tab', editable: true, hidden: true,
    run() {
      const text = suggestion();
      if(!text || !Composer.Focused()) return false;
      // The shell mode ends without a signal, so the text may be back in reach before it is back on the screen.
      if(!shown) return render();
      Composer.InsertText(text);
    }
  });

  refresh();
});
