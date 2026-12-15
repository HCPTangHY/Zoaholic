import type { PlaygroundAttachment } from '../../lib/playgroundAttachments';

export const endpoint = '/v1/chat/completions';
export const maxOutput = 65536;
export const defaults = { temperature: 0.7, max_tokens: maxOutput, stream: true };
export const pretty = (value: unknown) => JSON.stringify(value, null, 2);
export const byteSize = (value: string) => new Blob([value]).size;
export type Header = [string, string];
export type Body = Record<string, unknown>;
export interface Message extends Body { role: string; content?: unknown }
export interface Turn { message: Message; files?: PlaygroundAttachment[]; log?: Exchange }
export interface Exchange {
  body: Body;
  headers: Header[];
  key: number | null;
  identity: string;
  model: string;
  stamp: string;
  stream: boolean;
  status: number;
  responseHeaders: Header[];
  raw: string;
  text: string;
  reasoning: string;
  error?: string;
  stopped?: boolean;
  requestId?: string;
  input?: number;
  output?: number;
  total?: number;
  first?: number;
  ms: number;
}

export function messages(body: Body): Message[] {
  return Array.isArray(body.messages) ? body.messages.filter(m => typeof m?.role === 'string') : [];
}
export const modelOf = (body: Body) => typeof body.model === 'string' ? body.model : '';
export const promptOf = (body: Body) => messages(body).find(m => m.role === 'system');
export function setPrompt(body: Body, text: string) {
  const next = messages(body).slice();
  const index = next.findIndex(m => m.role === 'system');
  if (index < 0 && text) next.unshift({ role: 'system', content: text });
  if (index >= 0) next.splice(index, 1, ...(text ? [{ ...next[index], content: text }] : []));
  return { ...body, messages: next };
}
export function userTurn(text: string, files: PlaygroundAttachment[]): Turn {
  const content = files.length ? [
    ...(text ? [{ type: 'text', text }] : []),
    ...files.map(f => f.kind === 'image'
      ? { type: 'image_url', image_url: { url: f.dataUrl } }
      : { type: 'file', file: { url: f.dataUrl, mime_type: f.mimeType, filename: f.name } }),
  ] : text;
  return { message: { role: 'user', content }, files };
}
export function turnText({ message, files }: Turn) {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map(part => {
    if (typeof part?.text === 'string') return part.text;
    if (files?.length) return '';
    return `[${String(part?.file?.filename || part?.type || '附件')}]`;
  }).filter(Boolean).join('\n');
  return pretty(content ?? message.tool_calls ?? '');
}
export function chatBody(body: Body, turns: Turn[]) {
  const instructions = messages(body).filter(m => m.role === 'system' || m.role === 'developer');
  // 本地诊断独立于线上消息；重试不会把错误或空回复加入上下文。
  const history = turns.filter(t => t.message.role !== 'error').map(t => t.message);
  return { ...body, messages: [...instructions, ...history] };
}
export function replyTurns(log: Exchange): Turn[] {
  const result: Turn[] = [];
  if (log.text || log.reasoning) result.push({ message: { role: 'assistant', content: log.text }, log });
  if (log.error || log.stopped) result.push({ message: { role: 'error', content: log.stopped ? '已停止' : `请求失败：${log.error}` }, log });
  return result;
}
export function validate(body: Body) {
  if (!modelOf(body).trim()) return '请选择模型或填写 model。';
  if (!messages(body).length || messages(body).length !== (body.messages as unknown[]).length) return '请填写有效的 messages 数组。';
  const n = body.max_tokens;
  if (n !== undefined && (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > maxOutput)) return `max_tokens 应为 1 至 ${maxOutput} 之间的整数。`;
  if ('stream' in body && typeof body.stream !== 'boolean') return 'stream 应为布尔值。';
  if ('temperature' in body && (typeof body.temperature !== 'number' || body.temperature < 0 || body.temperature > 2)) return 'temperature 应在 0 至 2 之间。';
}

// 身份只在发送时注入，不进入可编辑字段、历史快照和剪贴板。
const reserved = /^(?:authorization|content-type|cookie|origin|host|referer|content-length|connection|transfer-encoding|set-cookie|x-api-key|api-key|forwarded|x-real-ip|x-forwarded-.*|proxy-.*|sec-.*)$/i;
export function requestHeaders(extra: Header[], credential: string) {
  if (!credential) throw new Error('身份已失效，请重新选择密钥。');
  const headers = new Headers({ 'Content-Type': 'application/json', Authorization: `Bearer ${credential}` });
  for (const [name, value] of extra) {
    if (!/^[\w!#$%&'*+.^`|~-]+$/.test(name) || /[\r\n]/.test(value) || reserved.test(name) || headers.has(name)) {
      throw new Error('请求头无效、重复或属于受保护字段，请检查请求头。');
    }
    headers.set(name, value);
  }
  return headers;
}
export function masked(headers: Header[]): Header[] {
  return headers.map(([k, v]) => [k, /key|token|authorization|cookie|secret|credential|password|signature/i.test(k) ? 'REDACTED' : v]);
}
export const displayHeaders = (extra: Header[]): Header[] => [['Content-Type', 'application/json'], ['Authorization', 'Bearer ••••••••'], ...extra];
export function curl(source: string, extra: Header[]) {
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  return [`curl -X POST ${quote(location.origin + endpoint)}`, ...masked(displayHeaders(extra)).map(h => '-H ' + quote(h.join(': '))), '--data-raw ' + quote(source)].join(' \\\n  ');
}
export function statusText(a: Exchange) {
  if (a.stopped) return '已停止';
  if (!a.status) return '请求失败';
  if (a.error && a.status < 400) return `${a.status} · 响应错误`;
  return ({ 200: '200 OK', 400: '400 Bad Request', 401: '401 未授权', 403: '403 拒绝访问', 429: '429 限流' } as Record<number, string>)[a.status] || String(a.status);
}
export const speed = (a: Exchange) => a.stream && a.output && a.first !== undefined && a.ms > a.first
  ? Math.round(a.output * 1000 / (a.ms - a.first)) : undefined;

export function newExchange(body: Body, headers: Header[], key: number | null, identity: string): Exchange {
  return { body, headers, key, identity, model: modelOf(body), stamp: new Date().toTimeString().slice(0, 8),
    stream: !!body.stream, status: 0, responseHeaders: [], raw: '', text: '', reasoning: '', ms: 0 };
}

// 只向当前站点的对话端点发送鉴权信息，拒绝重定向。逐块读取，原文与解析结果分开保留。
export async function runRequest(initial: Exchange, headers: Headers, signal: AbortSignal, progress: (log: Exchange) => void) {
  const log = { ...initial };
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  let lastPaint = -100;
  let complete = false;
  let seenChoice = false;
  function packet(source: string) {
    const data = JSON.parse(source);
    const choice = data?.choices?.[0];
    if (!log.requestId && typeof (data?.request_id ?? data?.id) === 'string') log.requestId = data.request_id ?? data.id;
    if (data?.error || choice?.error) throw new Error(pretty(data));
    if (data?.usage) {
      const usage = data.usage;
      if (Number.isFinite(usage.prompt_tokens)) log.input = usage.prompt_tokens;
      if (Number.isFinite(usage.completion_tokens)) log.output = usage.completion_tokens;
      if (Number.isFinite(usage.total_tokens)) log.total = usage.total_tokens;
      else if (log.input !== undefined && log.output !== undefined) log.total = log.input + log.output;
    }
    if (!choice) return;
    seenChoice = true;
    const msg = choice.delta ?? choice.message;
    if (typeof msg?.reasoning_content === 'string') log.reasoning += msg.reasoning_content;
    if (typeof msg?.content === 'string') log.text += msg.content;
    if (!log.stream && !log.text && msg?.tool_calls) log.text = pretty(msg.tool_calls);
    if (log.first === undefined && (log.text || log.reasoning)) log.first = elapsed();
  }
  try {
    const res = await fetch(endpoint, { method: 'POST', signal, headers, redirect: 'error', body: JSON.stringify(log.body) });
    log.status = res.status;
    log.responseHeaders = masked(Array.from(res.headers));
    log.requestId = res.headers.get('x-request-id') || undefined;
    const type = res.headers.get('content-type') || '';
    log.stream = res.ok && (type.includes('text/event-stream') || (log.stream && !type.includes('json')));
    if (!log.stream || !res.body) {
      log.raw = await res.text();
      if (!res.ok) {
        let detail = log.raw;
        try {
          const data = JSON.parse(detail);
          detail = pretty(data);
          if (typeof data?.request_id === 'string') log.requestId ??= data.request_id;
        } catch { /* 代理也可能返回纯文本或 HTML。 */ }
        throw new Error([`HTTP ${res.status} ${res.statusText}`.trim(), detail].filter(Boolean).join('\n\n'));
      }
      packet(log.raw);
    } else {
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      try {
        while (!complete) {
          const { value, done } = await reader.read();
          const chunk = decoder.decode(value, { stream: !done });
          log.raw += chunk;
          const lines = (buffer + chunk).split('\n');
          buffer = done ? '' : lines.pop()!;
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const payload = line.slice(5).trim();
            if (payload === '[DONE]') { complete = true; break; }
            if (payload) packet(payload);
          }
          if (done) break;
          if (elapsed() - lastPaint >= 50) {
            lastPaint = elapsed();
            progress({ ...log });
          }
        }
      } finally {
        void reader.cancel().catch(() => undefined);
      }
      if (!seenChoice && log.raw.trimStart().startsWith('{')) { log.stream = false; packet(log.raw); }
    }
    if (!seenChoice) throw new Error('没有可解析的回复，请查看原始响应。');
    if (!log.text && !log.reasoning) log.text = '（无文本内容，请查看原始响应）';
  } catch (err) {
    if (signal.aborted) log.stopped = true;
    else log.error = err instanceof Error ? err.message : String(err);
  }
  log.ms = elapsed();
  return log;
}
