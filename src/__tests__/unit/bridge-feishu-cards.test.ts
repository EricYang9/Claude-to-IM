import { it } from 'node:test';
import assert from 'node:assert/strict';
import { FeishuAdapter } from '../../lib/bridge/adapters/feishu-adapter.js';

it('accepts only authorized permission actions with chat and original message IDs', async () => {
  const a = new FeishuAdapter() as any;
  a.isAuthorized = (user: string) => user === 'owner';
  const event = {
    action: { value: { callback_data: 'perm:allow:id', chatId: 'chat' } },
    operator: { open_id: 'owner' },
    context: { open_chat_id: 'chat', open_message_id: 'msg' },
  };
  await a.handleCardAction({ ...event, operator: { open_id: 'other' } });
  await a.handleCardAction({ ...event, context: { open_chat_id: 'chat' } });
  await a.handleCardAction({ ...event, context: { open_message_id: 'msg' } });
  await a.handleCardAction({ ...event, action: { value: { callback_data: 'perm:other:id' } } });
  assert.equal(a.queue.length, 0);
  await a.handleCardAction(event);
  assert.equal(a.queue.length, 1);
  assert.equal(a.queue[0].callbackMessageId, 'msg');
});

it('uses CardKit v1 with schema 2.0 and falls back on application errors', async () => {
  const a = new FeishuAdapter() as any;
  const calls: any[] = [];
  let code = 0;
  a.restClient = {
    im: { message: { create: async () => ({ data: { message_id: 'msg' } }) } },
    cardkit: { v1: {
      card: {
        create: async (p: any) => { calls.push(p); return { data: { card_id: 'card' } }; },
        settings: async (p: any) => { calls.push(p); return { code: 0 }; },
        update: async (p: any) => { calls.push(p); return { code }; },
      },
      cardElement: { content: async (p: any) => { calls.push(p); return { code: 0 }; } },
    } },
  };
  for (code of [0, 400]) {
    calls.length = 0;
    a.onStreamText('chat', 'first');
    a.onToolEvent('chat', [{ id: 't', name: 'Bash', status: 'complete' }]);
    assert.equal(await a.onStreamEnd('chat', 'completed', 'last'), code === 0);
    a.onMessageEnd('chat');
    assert.equal(JSON.parse(calls[0].data.data).schema, '2.0');
    assert.equal(calls[1].path.element_id, 'streaming_content');
    assert.equal(JSON.parse(calls[2].data.settings).config.streaming_mode, false);
    assert.match(calls[3].data.card.data, /last.*Bash/);
    assert.deepEqual(calls.slice(1).map(p => p.data.sequence), [1, 2, 3]);
  }
});

it('attempts card creation only once per turn on failure', async () => {
  const a = new FeishuAdapter() as any;
  let count = 0;
  a.restClient = { cardkit: { v1: { card: { create: async () => { count++; return {}; } } } } };
  for (let i = 0; i < 2; i++) {
    a.onStreamText('chat', 'one');
    await a.cardCreatePromises.get('chat');
    a.onStreamText('chat', 'two');
    assert.equal(await a.onStreamEnd('chat', 'completed', 'two'), false);
    a.onMessageEnd('chat');
  }
  assert.equal(count, 2);
});

for (const reason of ['expired', 'sdk-rejection', 'long', 'history']) {
  it('continues on the original card after ' + reason, async () => {
    const a = new FeishuAdapter() as any;
    const writes: any[] = [];
    const sequences: number[] = [];
    let streamCalls = 0;
    const record = (p: any) => {
      assert.equal(p.path.card_id, 'same');
      sequences.push(p.data.sequence);
    };
    a.restClient = {
      im: { message: { create: async () => ({ data: { message_id: 'msg' } }) } },
      cardkit: { v1: {
        card: {
          create: async () => ({ data: { card_id: 'same' } }),
          settings: async (p: any) => { record(p); return {code: 0}; },
          update: async (p: any) => { record(p); writes.push(p.data.card.data); return {code: 0}; },
        },
        cardElement: { content: async (p: any) => {
          record(p);
          streamCalls++;
          if (reason === 'sdk-rejection') throw { response: {data: {code: 300309}} };
          return {code: 300309};
        } },
      } },
    };
    await a.createStreamingCard('chat');
    const state = a.activeCards.get('chat');
    if (reason === 'long') state.startTime -= 12 * 60_000;
    if (reason === 'history') state.toolCalls = Array.from({length: 8}, (_, i) => ({
      id: String(i), name: 'step-' + i, status: 'complete',
    }));
    a.onStreamText('chat', 'first');
    await state.inFlight;
    assert.equal(streamCalls, ['long', 'history'].includes(reason) ? 0 : 1);
    assert.match(writes[0], /first/);
    if (reason === 'history') assert.match(writes[0], /collapsible_panel/);
    state.lastUpdateAt = 0;
    a.onStreamText('chat', 'second');
    assert.equal(await a.onStreamEnd('chat', 'completed', 'done'), true);
    assert.match(writes[1], /second/);
    assert.match(writes[2], /done/);
    assert.deepEqual(sequences, [1,2,3,4]);
    assert.equal(a.hasActiveCard('chat'), false);
  });
}
