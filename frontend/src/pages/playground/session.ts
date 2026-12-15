import type { PlaygroundAttachment } from '../../lib/playgroundAttachments';
import { defaults, type Body, type Exchange, type Header, type Turn } from './request';

export interface Identity { index: number; name: string | null; masked_key: string; api: string }
export interface Client { name: string; link: string; icon: string }
export interface Session {
  id: number;
  name: string;
  key: number | null;
  view: 'chat' | 'api';
  body: Body;
  source?: string;
  invalid?: string;
  headers: Header[];
  draft: string;
  files: PlaygroundAttachment[];
  reading?: boolean;
  turns: Turn[];
  selectModel?: boolean;
  logs: Exchange[];
  selected: number;
  job?: Exchange;
  markdown: boolean;
  wrapBody: boolean;
  wrap: boolean;
  requestTab: 'body' | 'headers';
  responseTab: 'raw' | 'headers' | 'stats';
  side: 'request' | 'response';
}
export type Patch = (change: Partial<Session> | ((session: Session) => Partial<Session>)) => void;
export function fresh(id: number, model = '', key: number | null = null): Session {
  return { id, name: `新会话 ${id}`, key, view: 'chat', body: { model, messages: [], ...defaults },
    headers: [], draft: '', files: [], turns: [], logs: [], selected: 0, markdown: true,
    wrapBody: true, wrap: true, requestTab: 'body', responseTab: 'raw', side: 'request' };
}
export function replaceBody(body: Body) {
  return { body, invalid: undefined, source: undefined };
}
export function parseDraft(source: string) {
  try {
    const body = JSON.parse(source);
    if (!body || Array.isArray(body) || typeof body !== 'object') throw new Error('请求体必须是 JSON 对象');
    return { body, source, invalid: undefined };
  } catch (error) {
    return { source, invalid: 'JSON 格式有误：' + (error as Error).message.slice(0, 120) };
  }
}
export const labelOf = (key?: Identity) => key ? key.name ? `${key.name} (${key.masked_key})` : key.masked_key : '自动';
