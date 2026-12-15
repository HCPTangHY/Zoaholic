type Fields = Record<string, unknown>;
type Call = { id: string; name: string; args: string };
type Message = { role: string; text: string; name?: string; id?: string; calls?: Call[]; thinking?: string };
export type Payload = { meta: string[]; messages: Message[] };

const object = (value: unknown): Fields => value && typeof value === 'object' ? value as Fields : {};
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const print = (value: unknown) => typeof value === 'string' ? value : JSON.stringify(value, null, 2) ?? '';

export function pretty(raw: string) {
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== 'string') return print(parsed);
    try { return print(JSON.parse(parsed)); } catch { return parsed; }
  } catch { return raw; }
}

// 日志可能被截断。仅为解析视图补齐括号，原文始终保留接口返回值。
function parseJson(raw: string): unknown {
  try { return JSON.parse(raw); } catch { /* 继续尝试恢复已记录的部分 */ }
  let input = raw.replace(/\.{3}\s*\[(?:截断|truncat)[^\]]*\]\s*$/i, '').replace(/,\s*"[^"]*$/, '').replace(/,\s*$/, '');
  const ends: string[] = [];
  let quoted = false, escaped = false;
  for (const char of input) {
    if (escaped) { escaped = false; continue; }
    if (quoted && char === '\\') { escaped = true; continue; }
    if (char === '"') { quoted = !quoted; continue; }
    if (quoted) continue;
    if (char === '{') ends.push('}');
    else if (char === '[') ends.push(']');
    else if (char === ends[ends.length - 1]) ends.pop();
  }
  if (quoted) input += '"';
  try { return JSON.parse(input + ends.reverse().join('')); } catch { return null; }
}

function content(value: unknown) {
  if (!Array.isArray(value)) return value == null ? '' : print(value);
  return value.map(part => {
    const p = object(part);
    if (p.type === 'image_url' || p.inlineData || p.type === 'image') return '[图片]';
    if (p.type === 'tool_use') return `[工具 ${text(p.name)}]\n${print(p.input)}`;
    if (p.type === 'tool_result') return `[工具结果]\n${print(p.content)}`;
    return text(p.text) || print(part);
  }).join('\n');
}

function call(value: unknown): Call {
  const item = object(value), fn = object(item.function);
  return { id: text(item.id), name: text(fn.name ?? item.name), args: print(fn.arguments ?? item.input ?? {}) };
}

function meta(values: Fields) {
  return Object.entries(values).flatMap(([label, value]) =>
    ['string', 'number', 'boolean'].includes(typeof value) && value !== '' ? [`${label} ${value}`] : []);
}

function request(body: Fields): Payload | null {
  const items = body.messages ?? body.contents;
  if (!Array.isArray(items)) return null;
  const messages: Message[] = [];
  const system = body.system ?? object(body.systemInstruction).parts;
  if (system) messages.push({ role: 'system', text: content(system) });
  for (const item of items) {
    if (typeof item === 'string') {
      const omitted = item.match(/^\[(?:\.{3}|…)\s*(\d+)\s*更多项\]$/);
      messages.push({ role: 'info', text: omitted ? `已省略 ${omitted[1]} 条消息` : item });
      continue;
    }
    const m = object(item);
    messages.push({ role: text(m.role) || 'user', text: content(m.content ?? m.parts), name: text(m.name),
      id: text(m.tool_call_id), calls: list(m.tool_calls).map(call) });
  }
  const config = object(body.generationConfig);
  return { messages, meta: meta({ 模型: body.model, 消息: messages.length, 温度: body.temperature ?? config.temperature,
    最大输出: body.max_tokens ?? config.maxOutputTokens, 流式: body.stream, 工具: Array.isArray(body.tools) ? body.tools.length : undefined }) };
}

function response(body: Fields, stream: string): Payload | null {
  const calls = new Map<number, Call>();
  let answer = '', thinking = '', model = '', usage: Fields = {};
  let native: Fields | undefined;
  function consume(event: Fields) {
    if (event.type === 'response.output_text.delta') answer += text(event.delta);
    if (event.type === 'response.completed' || event.type === 'response.incomplete') native = object(event.response);
    else if (event.object === 'response' || event.object === 'response.compaction' || Array.isArray(event.output)
      || (!event.object && !event.choices && 'input_tokens_details' in object(event.usage))) native = event;
    const message = object(event.message);
    model ||= text(event.model ?? event.modelVersion ?? message.model);
    usage = { ...usage, ...object(message.usage), ...object(event.usage), ...object(event.usageMetadata) };
    const choice = object(list(event.choices)[0]);
    const delta = object(choice.delta ?? choice.message);
    answer += content(delta.content);
    thinking += text(delta.reasoning_content);
    list(delta.tool_calls).forEach((entry, index) => {
      const part = object(entry), fn = object(part.function);
      const key = typeof part.index === 'number' ? part.index : index;
      const prev = calls.get(key);
      calls.set(key, { id: text(part.id) || prev?.id || '', name: text(fn.name) || prev?.name || '',
        args: (prev?.args || '') + print(fn.arguments) });
    });
    const blocks = event.type === 'message' ? list(event.content) : list(object(object(list(event.candidates)[0]).content).parts);
    for (const entry of blocks) {
      const part = object(entry);
      if (part.type === 'tool_use') calls.set(calls.size, call(part));
      else if (part.type === 'thinking' || part.thought) thinking += text(part.thinking ?? part.text);
      else answer += text(part.text);
    }
    const idx = typeof event.index === 'number' ? event.index : 0;
    if (event.type === 'content_block_start') {
      const block = object(event.content_block);
      if (block.type === 'tool_use') calls.set(idx, { ...call(block), args: '' });
      else if (block.type === 'thinking') thinking += text(block.thinking);
      else answer += text(block.text);
    } else if (event.type === 'content_block_delta') {
      const d = object(event.delta), tool = calls.get(idx);
      if (tool) tool.args += text(d.partial_json);
      else if (d.type === 'thinking_delta') thinking += text(d.thinking);
      else answer += text(d.text);
    }
  }
  if (stream) {
    for (const line of stream.split('\n')) {
      const match = line.match(/^\s*data:\s*(\{.*)$/);
      if (!match) continue;
      try { consume(object(JSON.parse(match[1]))); } catch { /* 不完整的事件不影响其他片段 */ }
    }
  } else consume(body);
  if (native) {
    model = text(native.model) || model;
    usage = { ...usage, ...object(native.usage) };
    // 终止事件会重复完整输出。已有增量文本时只读取用量和工具调用。
    const readText = !answer;
    for (const raw of list(native.output)) {
      const item = object(raw);
      if (item.type === 'function_call') calls.set(calls.size, call({ ...item, id: item.call_id ?? item.id }));
      if (readText && item.type === 'message') {
        for (const block of list(item.content)) {
          const part = object(block);
          if (part.type === 'output_text') answer += text(part.text);
        }
      }
    }
  }
  const hasMessage = Boolean(answer || thinking || calls.size);
  const input = (native ? usage.input_tokens ?? usage.prompt_tokens : usage.prompt_tokens ?? usage.input_tokens) ?? usage.promptTokenCount;
  const output = (native ? usage.output_tokens ?? usage.completion_tokens : usage.completion_tokens ?? usage.output_tokens) ?? usage.candidatesTokenCount;
  const inputCache = object(usage.input_tokens_details).cached_tokens;
  const chatCache = object(usage.prompt_tokens_details).cached_tokens;
  const cached = (native ? inputCache ?? chatCache : chatCache ?? inputCache) ?? usage.cached_tokens
    ?? usage.prompt_cache_hit_tokens ?? usage.cachedContentTokenCount ?? usage.cache_read_input_tokens;
  if (!hasMessage && (!native || (input == null && output == null && cached == null))) return null;
  return {
    messages: hasMessage ? [{ role: 'assistant', text: answer, thinking, calls: [...calls.values()] }] : [],
    meta: meta({ 模型: model, 输入: input, 输出: output, 缓存命中: cached }),
  };
}

export function parsePayload(raw: string, variant: 'request' | 'response'): Payload | null {
  try {
    let input = raw.trim();
    if (input.startsWith('"')) input = text(parseJson(input)) || input;
    if (!input.includes('\n') && input.includes('\\n') && !input.startsWith('{')) {
      input = input.replace(/\\n/g, '\n').replace(/\\"/g, '"');
    }
    if (variant === 'response' && /^\s*data:/m.test(input)) return response({}, input);
    const body = object(parseJson(input));
    return variant === 'request' ? request(body) : response(body, '');
  } catch { return null; }
}
