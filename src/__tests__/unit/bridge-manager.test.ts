/**
 * Unit tests for bridge-manager.
 *
 * Tests cover:
 * - Session lock concurrency: same-session serialization
 * - Session lock concurrency: different-session parallelism
 * - Bridge start/stop lifecycle
 * - Auto-start idempotency
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { initBridgeContext } from '../../lib/bridge/context';
import type { BridgeStore, LifecycleHooks } from '../../lib/bridge/host';
import type { ChannelBinding } from '../../lib/bridge/types';

// ── Test the session lock mechanism directly ────────────────
// We test the processWithSessionLock pattern by extracting its logic.

function createSessionLocks() {
  const locks = new Map<string, Promise<void>>();

  function processWithSessionLock(sessionId: string, fn: () => Promise<void>): Promise<void> {
    const prev = locks.get(sessionId) || Promise.resolve();
    const current = prev.then(fn, fn);
    locks.set(sessionId, current);
    // Suppress unhandled rejection on the cleanup chain — callers handle the error on `current` directly
    current.finally(() => {
      if (locks.get(sessionId) === current) {
        locks.delete(sessionId);
      }
    }).catch(() => {});
    return current;
  }

  return { locks, processWithSessionLock };
}

describe('bridge-manager session locks', () => {
  it('serializes same-session operations', async () => {
    const { processWithSessionLock } = createSessionLocks();
    const order: number[] = [];

    const p1 = processWithSessionLock('session-1', async () => {
      await new Promise(r => setTimeout(r, 50));
      order.push(1);
    });

    const p2 = processWithSessionLock('session-1', async () => {
      order.push(2);
    });

    await Promise.all([p1, p2]);
    assert.deepStrictEqual(order, [1, 2], 'Same-session operations should be serialized');
  });

  it('allows different-session operations to run concurrently', async () => {
    const { processWithSessionLock } = createSessionLocks();
    const started: string[] = [];
    const completed: string[] = [];

    const p1 = processWithSessionLock('session-A', async () => {
      started.push('A');
      await new Promise(r => setTimeout(r, 50));
      completed.push('A');
    });

    const p2 = processWithSessionLock('session-B', async () => {
      started.push('B');
      await new Promise(r => setTimeout(r, 10));
      completed.push('B');
    });

    await Promise.all([p1, p2]);
    // Both should start before either completes (concurrent)
    assert.equal(started.length, 2);
    // B should complete first since it has shorter delay
    assert.equal(completed[0], 'B');
    assert.equal(completed[1], 'A');
  });

  it('continues after errors in locked operations', async () => {
    const { processWithSessionLock } = createSessionLocks();
    const order: number[] = [];

    const p1 = processWithSessionLock('session-1', async () => {
      order.push(1);
      throw new Error('test error');
    });

    const p2 = processWithSessionLock('session-1', async () => {
      order.push(2);
    });

    await p1.catch(() => {});
    await p2;
    assert.deepStrictEqual(order, [1, 2], 'Should continue after error');
  });

  it('cleans up completed locks', async () => {
    const { locks, processWithSessionLock } = createSessionLocks();

    await processWithSessionLock('session-1', async () => {});

    // Allow microtask to complete for finally() cleanup
    await new Promise(r => setTimeout(r, 0));
    assert.equal(locks.size, 0, 'Lock should be cleaned up after completion');
  });
});

// ── Lifecycle tests ─────────────────────────────────────────

describe('bridge-manager lifecycle', () => {
  beforeEach(() => {
    // Clear bridge manager state
    delete (globalThis as Record<string, unknown>)['__bridge_manager__'];
    delete (globalThis as Record<string, unknown>)['__bridge_context__'];
  });

  it('getStatus returns not running when bridge has not started', async () => {
    const store = createMinimalStore({ remote_bridge_enabled: 'false' });
    initBridgeContext({
      store,
      llm: { streamChat: () => new ReadableStream() },
      permissions: { resolvePendingPermission: () => false },
      lifecycle: {},
    });

    // Import dynamically to get fresh module state
    const { getStatus } = await import('../../lib/bridge/bridge-manager');
    const status = getStatus();
    assert.equal(status.running, false);
    assert.equal(status.adapters.length, 0);
  });
});

describe('bridge-manager status formatting', () => {
  it('includes full sdk session id in /status output', async () => {
    const { formatStatusResponse } = await import('../../lib/bridge/bridge-manager');
    const binding: ChannelBinding = {
      id: 'binding-1',
      channelType: 'feishu',
      chatId: 'chat-1',
      codepilotSessionId: '55e0bd95-3b21-4fcf-b81b-f4d9310b462e',
      sdkSessionId: '019caea8-e67f-73d0-84b2-10191ed1a005',
      workingDirectory: '/opt/projects/DcMonitor',
      model: '',
      mode: 'code',
      active: true,
      createdAt: '2026-03-08T10:51:55.671Z',
      updatedAt: '2026-03-10T02:57:17Z',
    };

    const output = formatStatusResponse(binding);
    assert.match(output, /Session: <code>55e0bd95\.\.\.<\/code>/);
    assert.match(output, /Code Session ID: <code>019caea8-e67f-73d0-84b2-10191ed1a005<\/code>/);
    assert.doesNotMatch(output, /Code Session ID: <code>019caea8\.\.\.<\/code>/);
  });
});

function createMinimalStore(settings: Record<string, string> = {}): BridgeStore {
  return {
    getSetting: (key: string) => settings[key] ?? null,
    getChannelBinding: () => null,
    upsertChannelBinding: () => ({} as any),
    updateChannelBinding: () => {},
    listChannelBindings: () => [],
    getSession: () => null,
    createSession: () => ({ id: '1', working_directory: '', model: '' }),
    updateSessionProviderId: () => {},
    addMessage: () => {},
    getMessages: () => ({ messages: [] }),
    acquireSessionLock: () => true,
    renewSessionLock: () => {},
    releaseSessionLock: () => {},
    setSessionRuntimeStatus: () => {},
    updateSdkSessionId: () => {},
    updateSessionModel: () => {},
    syncSdkTasks: () => {},
    getProvider: () => undefined,
    getDefaultProviderId: () => null,
    insertAuditLog: () => {},
    checkDedup: () => false,
    insertDedup: () => {},
    cleanupExpiredDedup: () => {},
    insertOutboundRef: () => {},
    insertPermissionLink: () => {},
    getPermissionLink: () => null,
    markPermissionLinkResolved: () => false,
    listPendingPermissionLinksByChat: () => [],
    getChannelOffset: () => '0',
    setChannelOffset: () => {},
  };
}

it('routes model and effort to the bound session and includes settings in status', async () => {
  const { _testOnly } = await import('../../lib/bridge/bridge-manager');
  const store = createMinimalStore();
  store.getChannelBinding = () => ({
    codepilotSessionId: 'session-1', sdkSessionId: 'thread-1', mode: 'code',
  } as ChannelBinding);
  store.getSession = id => ({ id, working_directory: '/tmp', model: '' });
  const responses: string[] = [];
  const adapter = {
    channelType: 'feishu',
    send: async (msg: { text: string }) => {
      responses.push(msg.text);
      return { ok: true, messageId: 'sent' };
    },
  };
  initBridgeContext({
    store,
    llm: {
      streamChat: () => { throw new Error('command should not start a turn'); },
      sessionControls: {
        help: ['/model test-model', '/effort high', '/model default', '/effort default'],
        describe: () => ({ model: 'test-model', effort: 'high' }),
        command: (binding, cmd, arg) => [binding.codepilotSessionId, cmd, arg].join(' '),
      },
    },
    permissions: {} as any, lifecycle: {} as any,
  });
  for (const text of ['/model test-model', '/effort high', '/status', '/help']) {
    await _testOnly.handleMessage(adapter as any, {
      address: { channelType: 'feishu', chatId: 'settings' }, text, messageId: text, timestamp: Date.now(),
    });
  }
  assert.equal(responses[0], 'session-1 /model test-model');
  assert.equal(responses[1], 'session-1 /effort high');
  assert.match(responses[2], /thread-1[\s\S]*test-model[\s\S]*high/);
  assert.match(responses[3], /model test-model[\s\S]*effort high[\s\S]*model default[\s\S]*effort default/);
});
