import { it } from 'node:test';
import assert from 'node:assert/strict';
import { recordTool, containsSensitiveParameter } from '../../lib/bridge/tool-progress.js';
import { buildFinalCardJson, buildStreamingContent } from '../../lib/bridge/markdown/feishu.js';
import type { ToolCallInfo } from '../../lib/bridge/types.js';

it('preserves timing on duplicate start and never echoes arbitrary arguments or output', () => {
  const tools = new Map<string, ToolCallInfo>();
  recordTool(tools, '1', 'Bash', 'running', {}, 100);
  recordTool(tools, '1', 'Bash', 'running', {command: "/bin/bash -lc 'npm test --password PRIVATE_VALUE'"}, 200);
  recordTool(tools, '1', '', 'error', { content: 'Permission denied: PRIVATE_VALUE', exit_code: 2 }, 3600);
  recordTool(tools, '2', 'Read', 'running', {file_path: '/home/private/.env'}, 200);
  recordTool(tools, '3', 'Edit', 'running', {files:[{path:'/src/main.ts'}]}, 300);
  recordTool(tools, '4', 'Bash', 'running', {command:'curl https://example.org/?key=PRIVATE_VALUE'}, 300);
  recordTool(tools, '5', 'mcp__PRIVATE_VALUE', 'running', {key:'PRIVATE_VALUE'}, 300);
  const steps = [...tools.values()];
  const json = buildFinalCardJson('ok', steps, null);
  assert.doesNotMatch(json + buildStreamingContent('', steps), /PRIVATE_VALUE|example.org|password|\.env|\/home/);
  assert.match(json, /npm test.*3\.5s.*权限不足.*退出码 2/);
  assert.match(json, /main\.ts/);
  assert.equal(JSON.parse(json).body.elements.at(-1).expanded, false);
});

it('keeps recent progress and bounds history on large tasks', () => {
  const tools: ToolCallInfo[] = Array.from({length: 500}, (_,i) => ({
    id:String(i), name:'step-' + i, status: i === 0 ? 'running' : 'complete',
  }));
  const json = buildFinalCardJson('ok', tools, null);
  const panel = JSON.parse(json).body.elements.at(-1);
  assert.match(json, /step-0\b/);
  assert.match(json, /step-499/);
  assert.doesNotMatch(panel.elements[0].content, /step-499/);
  assert.ok(panel.elements[0].content.split('\n').length <= 60);
  assert.ok(Buffer.byteLength(json) < 30000);
});

it('flags sensitive parameters before approval and error truncation', () => {
  for (const value of ['--password="multi word"', 'Authorization: Bearer test', 'https://host/file?sign=x',
    'https://user:p@host/', '{"api_key":"value"}', 'X-Access-Token: sample', 'curl -u user:pass']) {
    assert.ok(containsSensitiveParameter(value));
  }
  assert.equal(containsSensitiveParameter('npm run build'), false);
});
