type Obj = Record<string, unknown>;
export type Field = {
  path: string; label: string; kind: 'switch' | 'textarea' | 'text' | 'select' | 'multi' | 'number';
  choices?: string[]; labels?: Record<string, string>; when?: Record<string, unknown[]>; hint?: string; required?: boolean; min?: number; max?: number;
};
export type ConfigForm = {
  defaults: Obj; groups: {title: string; fields: Field[]}[];
  legacyKeys?: string[]; aliases?: {path: string; value: string; toggle: string}[];
};
const object = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
export const get = (o: Obj, path: string) => path.split('.').reduce<unknown>((v, k) =>
  object(v) && Object.prototype.hasOwnProperty.call(v, k) ? v[k] : undefined, o);
function put(o: Obj, path: string, value: unknown): Obj {
  const [key, ...rest] = path.split('.');
  if (['__proto__', 'constructor', 'prototype'].includes(key)) throw Error('非法配置路径');
  const next = {...o};
  if (rest.length) value = put(object(o[key]) ? o[key] : {}, rest.join('.'), value);
  if (value === undefined || (object(value) && !Object.keys(value).length)) delete next[key];
  else next[key] = value;
  return next;
}
export const visible = (f: Field, read: (key: string) => unknown) => Object.entries(f.when ?? {}).every(([k, list]) => list.includes(read(k)));

export function inspectForm(form: ConfigForm, raw: string, options = '') {
  let data: Obj = {};
  const read = (path: string) => get(data, path) ?? get(form.defaults, path);
  const errors: string[] = [];
  try {
    const parsed: unknown = raw.trim() ? JSON.parse(raw) : {};
    if (!object(parsed)) throw Error('请填写 JSON 对象');
    data = {...parsed};
    for (const part of options.split(',').filter(Boolean)) {
      const [key, value] = part.trim().split('=');
      if (!form.legacyKeys?.includes(key)) throw Error('无法识别旧参数，请先检查插件版本');
      if (value !== 'inherit') data[key] = value === 'true' ? true : value === 'false' ? false : value;
    }
    for (const a of form.aliases ?? []) if (get(data, a.path) === a.value) {
      data = put(data, a.path, undefined);
      if (data[a.toggle] === undefined) data[a.toggle] = true;
    }
    const verify = (o: Obj, defaults: Obj, prefix = '') => {
      for (const [k, v] of Object.entries(o)) {
        const def = defaults[k];
        if (!Object.prototype.hasOwnProperty.call(defaults, k) || v === null || typeof v !== typeof def || Array.isArray(v) !== Array.isArray(def))
          throw Error(`未知字段或类型错误：${prefix}${k}`);
        if (object(v) && object(def)) verify(v, def, `${prefix}${k}.`);
      }
    };
    verify(data, form.defaults);
    for (const group of form.groups) for (const f of group.fields) {
      const v = read(f.path);
      if (f.required && visible(f, read) && (!v || (Array.isArray(v) && !v.length))) errors.push(`请填写${f.label}`);
      if (f.kind === 'number' && (typeof v !== 'number' || !Number.isSafeInteger(v) || v < (f.min ?? -Infinity) || v > (f.max ?? Infinity))) errors.push(`${f.label}超出范围或不是整数`);
      if (f.choices && (Array.isArray(v) ? v : [v]).some(x => typeof x !== 'string' || !f.choices!.includes(x))) errors.push(`${f.label}包含无效选项`);
    }
  } catch (e) {
    return {data, read, errors: [e instanceof SyntaxError ? '配置不是有效的 JSON' : (e as Error).message], broken: true};
  }
  return {data, read, errors, broken: false};
}

export function parseProviderConfig(raw: string, form?: ConfigForm) {
  if (!form) return JSON.parse(raw);
  const {data, errors} = inspectForm(form, raw);
  if (errors.length) throw Error(errors[0]);
  return data;
}

export function updateField(form: ConfigForm, data: Obj, path: string, value: unknown) {
  const next = put(data, path, JSON.stringify(value) === JSON.stringify(get(form.defaults, path)) ? undefined : value);
  return Object.keys(next).length ? JSON.stringify(next, null, 2) : '';
}
