import type { ToolCallInfo } from './types.js';

// Construct labels from known operations, never by truncating arbitrary arguments.
function sourceFile(value: unknown): string {
  if (typeof value !== 'string' || /[:?&#=$%]|secret|credential|passwd|password|token|api[-_]?key|private|\.env|\.ssh/i.test(value)) return '';
  const base = value.split('/').pop() || '';
  return /^[a-z0-9_.-]{1,45}\.(?:tsx?|jsx?|py|rs|go|java|vue|css|html|md|sh|sql|cpp|h)$/i.test(base)
    && !/[a-z0-9]{20}/i.test(base) ? ' · ' + base : '';
}

function shellLabel(command: unknown): string {
  const line = typeof command === 'string' ? command.slice(0, 2000)
    .replace(/^(?:\/\S+\/)?(?:ba|z)?sh\s+-[lc]+\s+['"]?/, '')
    .replace(/^(?:(?:cd\s+[^;&\n]+|set\s+-[a-z]+)\s*(?:&&|;|\n)\s*)+/, '').trim() : '';
  const [bin, sub, action] = line.replace(/['"]$/, '').split(/[\s;|&]+/, 3);
  if (['npm','pnpm','yarn'].includes(bin)) {
    const task = sub === 'run' ? action : sub;
    if (task === 'test') return '运行测试 · ' + bin + (sub === 'run' ? ' run test' : ' test');
    if (['build','lint','typecheck'].includes(task)) return '项目检查 · ' + bin + (sub === 'run' ? ' run ' : ' ') + task;
    if (['install','ci','i'].includes(sub)) return '安装依赖 · ' + bin;
  }
  if (bin === 'git' && ['status','diff','log','show','fetch','merge','commit','push','branch'].includes(sub)) return '版本控制 · git ' + sub;
  if (['ps','pgrep','top','lsof','ss'].includes(bin)) return '检查进程或端口 · ' + bin;
  if (['docker','kubectl'].includes(bin)) return '容器管理 · ' + bin;
  if (['cp','mv','mkdir','chmod','touch','rm'].includes(bin)) return '文件操作 · ' + bin;
  if (['rg','grep','find','git'].includes(bin)) return bin === 'git' ? '版本控制 · git' : '搜索文件或代码 · ' + bin;
  if (['cat','head','tail','less'].includes(bin)) return '读取文件' + sourceFile(sub);
  if (bin === 'sed' || bin === 'awk') return '处理文本 · ' + bin;
  if (['ls','pwd','stat','du','df'].includes(bin)) return '检查目录或文件 · ' + bin;
  if (['curl','wget'].includes(bin)) return '网络请求 · ' + bin;
  if (['systemctl','supervisorctl','journalctl'].includes(bin)) return '服务管理 · ' + bin;
  if (['pytest','jest','vitest'].includes(bin)) return '运行测试 · ' + bin;
  if (['python','python3','node','bash','sh'].includes(bin)) return '执行脚本 · ' + bin + sourceFile(sub);
  return '执行命令 · Bash';
}

function operation(name: string, raw: unknown): string {
  const input = raw as { command?: unknown; files?: { path?: string }[]; file_path?: string } | undefined;
  if (name === 'Bash') return shellLabel(input?.command);
  if (['Read','Write','Edit','MultiEdit'].includes(name)) {
    const files = input?.files;
    const count = Array.isArray(files) && files.length > 1 ? ' 等 ' + files.length + ' 个文件' : '';
    return (name === 'Read' ? '读取文件' : '修改文件') + sourceFile(input?.file_path ?? files?.[0]?.path) + count;
  }
  if (name === 'Grep' || name === 'Glob') return '搜索文件或代码';
  if (name === 'WebSearch' || name === 'WebFetch') return '查询网页';
  return name.startsWith('mcp__') ? '调用 MCP 工具' : '调用工具';
}

function failure(raw: unknown): string {
  const result = raw as { content?: string; exit_code?: number } | undefined;
  const text = typeof result?.content === 'string' ? result.content.slice(-4096) : '';
  const code = result?.exit_code;
  const suffix = Number.isInteger(code) && code !== 0 ? '（退出码 ' + code + '）' : '';
  const rules: [RegExp, string][] = [
    [/permission denied|EACCES|forbidden|权限不足/i, '权限不足'],
    [/not found|no such file|ENOENT/i, '命令或文件不存在'],
    [/timed? ?out|ETIMEDOUT/i, '请求超时'],
    [/unauthorized|authentication failed/i, '认证失败'],
    [/ECONNREFUSED|connection refused/i, '连接被拒绝'],
    [/ENOSPC|no space left/i, '磁盘空间不足'],
    [/assertionerror|tests? failed/i, '测试未通过'],
    [/syntaxerror|syntax error/i, '语法错误'],
    [/error TS\d+/, '类型检查未通过'],
  ];
  return (rules.find(([pattern]) => pattern.test(text))?.[1] ?? '执行失败') + suffix;
}

export function recordTool(tools: Map<string, ToolCallInfo>, id: string, name: string,
  status: ToolCallInfo['status'], data: unknown, now = Date.now()): void {
  const previous = tools.get(id);
  if (status === 'running') {
    if (previous && previous.status !== 'running') return;
    tools.set(id, { id, name: operation(name, data), status, startedAt: previous?.startedAt ?? now });
  } else if (previous) {
    tools.set(id, { ...previous, status, endedAt: previous.endedAt ?? now,
      error: status === 'error' ? failure(data) : undefined });
  }
}

// For approval prompts and runtime errors, omit the entire affected value.
// Truncate only after checking it, including multi-line/quoted credentials.
export function containsSensitiveParameter(text: string): boolean {
  return /(?:password|passwd|passphrase|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|authorization|cookie|bearer|client[_-]?key|--user\b|(?:^|\s)-[up]\s|:\/\/[^\s/]+@|https?:\/\/[^\s]+\?|-----BEGIN .*PRIVATE KEY|\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{8,})/i.test(text);
}
