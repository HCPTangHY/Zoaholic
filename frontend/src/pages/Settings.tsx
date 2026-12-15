import { useEffect, useRef, useState } from 'react';
import { Plus, RefreshCw, Save, Trash2 } from 'lucide-react';
import { PlaneSelect } from '../components/PlaneSelect';
import { TimeoutSettings } from '../components/TimeoutSettings';
import { toastSuccess, toastError, toastWarning } from '../components/Toast';
import { apiFetch } from '../lib/api';
import { TIMEOUT_KEYS, type TimeoutDefaults } from '../lib/timeoutSettings';
import { useAuthStore } from '../store/authStore';
import { ScrollPages } from './channels/components/ChannelPages';
import { readPrices, serializePrices, type PriceRow } from './settings/fields';
import { LogCleanup } from './settings/LogCleanup';
import './settings/Settings.css';

interface ExternalClient { icon: string; name: string; link: string }
interface Preferences extends Record<string, unknown> {
  cooldown_period?: number;
  SCHEDULING_ALGORITHM?: string;
  rate_limit?: string;
  log_raw_data_retention_hours?: number;
  log_retention_mode?: string;
  log_retention_days?: number;
  log_retention_run_at?: string;
  external_clients?: ExternalClient[];
  model_price?: Record<string, string> | null;
}
interface Config {
  preferences?: Preferences;
  ip_blacklist?: string | string[];
  providers?: { model?: (string | Record<string, string>)[] }[];
}
interface SettingsData {
  preferences: Preferences;
  blacklist: string;
  defaults?: TimeoutDefaults;
  suggestions: string[];
}

const pages = ['调度与访问', '超时与心跳', '模型价格', '客户端', '日志保留', '日志清理'] as const;
const algorithms = [
  ['fixed_priority', '固定优先级', '使用第一个可用渠道'], ['round_robin', '轮询', '按顺序依次使用各渠道'],
  ['weighted_round_robin', '加权轮询', '按渠道权重分配请求'], ['lottery', '抽奖', '按权重随机选择渠道'],
  ['random', '随机', '随机选择可用渠道'], ['smart_round_robin', '智能轮询', '根据历史成功率选择渠道'],
].map(([value, label, detail]) => ({ value, label, detail }));
const priceLabels = { prefix: '模型名或前缀', input: '输入', output: '输出', cached: '缓存输入' };
const priceKeys = Object.keys(priceLabels) as (keyof PriceRow)[];
const defaultClients = [{ name: 'IdoFront', icon: '🌚', link: 'https://idofront.pages.dev/?baseurl={address}/v1&key={key}' }];

async function loadSettings(signal: AbortSignal): Promise<SettingsData> {
  const response = await apiFetch('/v1/api_config', { signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const data = await response.json();
  const config: Config = data.api_config ?? data;
  const names = (config.providers ?? []).flatMap(provider => (provider.model ?? []).flatMap(model =>
    typeof model === 'string' ? [model] : [...Object.keys(model), ...Object.values(model)]));
  const list = config.ip_blacklist;
  return {
    preferences: config.preferences ?? {}, defaults: data.timeout_defaults,
    blacklist: Array.isArray(list) ? list.filter(Boolean).join('\n') : list?.trim() ?? '',
    suggestions: [...new Set(names)].filter(name => name !== '*'),
  };
}

export default function Settings() {
  const token = useAuthStore(state => state.token);
  const [revision, setRevision] = useState(0);
  return token && <SettingsLoader key={revision} retry={() => setRevision(n => n + 1)} />;
}

function SettingsLoader({ retry }: { retry: () => void }) {
  const [data, setData] = useState<SettingsData>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadSettings(signal).then(value => { if (!signal.aborted) setData(value); })
      .catch(() => { if (!signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, []);
  if (data) return <SettingsEditor data={data} />;
  return <div className="sy-page">
    {failed ? <div role="alert" className="sy-error">配置读取失败，无法编辑。<button onClick={retry}><RefreshCw />重试</button></div>
      : <div className="sy-loading" role="status" aria-label="正在读取配置"><div /><div /><div /></div>}
  </div>;
}

function SettingsEditor({ data }: { data: SettingsData }) {
  const [preferences, setPreferences] = useState(data.preferences);
  const [blacklist, setBlacklist] = useState(data.blacklist);
  const [prices, setPrices] = useState(() => readPrices(data.preferences.model_price));
  const [priceError, setPriceError] = useState('');
  function editPrices(rows: PriceRow[]) {
    setPriceError('');
    setPrices(rows);
  }
  const [saving, setSaving] = useState(false);
  const [timeoutsValid, setTimeoutsValid] = useState(true);
  const [saved, setSaved] = useState({ preferences, blacklist, prices });
  const controls = useRef<{ go: (tab: typeof pages[number]) => void }>(null);
  const clients = preferences.external_clients ?? defaultClients;
  const algorithm = preferences.SCHEDULING_ALGORITHM || 'fixed_priority';
  const priceChanged = JSON.stringify(prices) !== JSON.stringify(saved.prices);
  const changes = Object.fromEntries(Object.entries(preferences).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(saved.preferences[key])));
  const dirty = priceChanged || blacklist !== saved.blacklist || Object.keys(changes).length > 0;
  const ipEntries = [...new Set(blacklist.split(/[\n,]+/).map(value => value.trim()).filter(Boolean))];
  const update = (patch: Partial<Preferences>) => setPreferences(prev => ({ ...prev, ...patch }));
  const editClient = (index: number, patch: Partial<ExternalClient>) => update({
    external_clients: clients.map((client, i) => i === index ? { ...client, ...patch } : client),
  });

  async function save() {
    if (!dirty || saving || !timeoutsValid) return;
    let nextPrices = prices;
    if (priceChanged) {
      try {
        const serialized = serializePrices(prices);
        changes.model_price = serialized;
        nextPrices = readPrices(serialized);
      } catch (err) {
        setPriceError(err instanceof Error ? err.message : '请检查模型价格');
        controls.current?.go('模型价格');
        return;
      }
    }
    const cooldown = preferences.cooldown_period ?? 3;
    const retention = preferences.log_raw_data_retention_hours ?? 24;
    const days = preferences.log_retention_days ?? 30;
    if (!Number.isInteger(cooldown) || cooldown < 0) {
      controls.current?.go('调度与访问');
      return toastWarning('渠道冷却时间必须为非负整数');
    }
    if (!Number.isInteger(retention) || retention < 0 || (preferences.log_retention_mode === 'auto_delete' &&
      (!Number.isInteger(days) || days < 1 || days > 3650 || preferences.log_retention_run_at === ''))) {
      controls.current?.go('日志保留');
      return toastWarning('请检查日志保留时间、天数和执行时间');
    }
    setSaving(true);
    try {
      // 更新接口会合并 preferences，只提交本页修改过的字段，避免覆盖后台日志页的配置。
      const res = await apiFetch('/v1/api_config/update', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferences: changes, ...(blacklist !== saved.blacklist && { ip_blacklist: ipEntries }) }),
      });
      if (!res.ok) {
        const error = await res.json().catch(() => ({}));
        return toastError(error.detail || error.message || `HTTP ${res.status}`, '保存失败');
      }
      const nextBlacklist = ipEntries.join('\n');
      // 保存期间仍可编辑。只规范化与本次提交相同的草稿。
      setBlacklist(current => current === blacklist ? nextBlacklist : current);
      setPrices(current => current === prices ? nextPrices : current);
      setSaved({ preferences, blacklist: nextBlacklist, prices: nextPrices });
      toastSuccess('配置已保存');
    } catch (err) {
      toastError(err, '保存失败');
    } finally {
      setSaving(false);
    }
  }

  return <div className="sy-page">
    <header className="sy-header">
      <div><h1 className="hidden md:block">系统设置</h1>
        <div className="sy-status" aria-live="polite">
          {!timeoutsValid ? <button onClick={() => controls.current?.go('超时与心跳')}>请检查超时设置</button>
            : dirty ? '有未保存的更改' : `${prices.length} 条模型价格 · ${ipEntries.length} 条 IP 限制`}
        </div>
      </div>
      <button className="sy-save" disabled={!dirty || saving || !timeoutsValid} onClick={save}>
        {saving ? <RefreshCw className="animate-spin" /> : <Save />}{saving ? '正在保存' : '保存配置'}
      </button>
    </header>
    <ScrollPages tabs={pages} initial={pages[0]} label="系统" blocked={false} controls={controls} panels={{
      调度与访问: <>
        <div className="sy-heading"><h2>渠道调度</h2></div>
        <div className="sy-grid">
          <label>全局调度算法<PlaneSelect label="全局调度算法" value={algorithm} options={algorithms}
            onChange={value => update({ SCHEDULING_ALGORITHM: value })} />
            <small>{algorithms.find(item => item.value === algorithm)?.detail}</small></label>
          <label>渠道冷却时间（秒）<input type="number" min="0" value={Number.isNaN(preferences.cooldown_period) ? '' : preferences.cooldown_period ?? 3}
            onChange={e => update({ cooldown_period: e.target.valueAsNumber })} /><small>请求失败后暂停使用该渠道。设为 0 关闭冷却。</small></label>
          <label>全局速率限制<input className="sy-mono" value={preferences.rate_limit ?? '999999/min'}
            placeholder="100/hour,1000/day" onChange={e => update({ rate_limit: e.target.value })} /><small>可组合多个周期，例如 15/min,100/hour。</small></label>
        </div>
        <div className="sy-access">
          <div><label htmlFor="sy-ips">全局 IP 黑名单</label><p>对 API 和管理接口都生效。每行填写一个 IP 地址或 CIDR 网段，保存前请确认当前地址仍可访问。</p></div>
          <textarea id="sy-ips" className="sy-mono" rows={3} value={blacklist} spellCheck={false} placeholder={'192.0.2.1\n198.51.100.0/24'} onChange={e => setBlacklist(e.target.value)} />
        </div>
      </>,
      超时与心跳: <>
        <div className="sy-heading"><h2>超时与心跳</h2></div>
        <div className="sy-timeouts"><TimeoutSettings scope="global" preferences={preferences} defaults={data.defaults}
          modelSuggestions={data.suggestions} onValidityChange={setTimeoutsValid} onChange={next => {
            const updated: Preferences = { ...next };
            for (const key of [...TIMEOUT_KEYS, 'header_timeout']) {
              if (key in preferences && !(key in updated)) updated[key] = null;
            }
            setPreferences(updated);
          }} /></div>
      </>,
      模型价格: <>
        <div className="sy-heading">
          <div><h2>模型价格</h2><p>按每百万 Token 的美元价格填写。优先匹配最长前缀，渠道设置可覆盖全局价格。</p></div>
          <button onClick={() => editPrices([...prices, { prefix: '', input: '', output: '', cached: '' }])}><Plus />添加价格</button>
        </div>
        {priceError && <p className="sy-price-error" role="alert">{priceError}</p>}
        {!prices.length && <p className="sy-empty">尚未设置全局价格</p>}
        {prices.map((row, index) => <div className="sy-price" key={index}>
          {priceKeys.map(key => <label key={key}><span>{priceLabels[key]}</span>
            <input aria-label={`第 ${index + 1} 行${priceLabels[key]}`} value={row[key]} spellCheck={false}
              inputMode={key === 'prefix' ? 'text' : 'decimal'} placeholder={key === 'prefix' ? '模型前缀或 default' : key === 'cached' ? '同输入价' : '0'}
              onChange={e => editPrices(prices.map((item, i) => i === index ? { ...item, [key]: e.target.value } : item))} />
          </label>)}
          <button className="sy-remove" aria-label={`移除第 ${index + 1} 行价格`} onClick={() => editPrices(prices.filter((_, i) => i !== index))}><Trash2 /></button>
        </div>)}
        <p className="sy-note">使用 <code>default</code> 设置默认价格。改价不会更改历史日志。</p>
      </>,
      客户端: <>
        <div className="sy-heading"><div><h2>第三方客户端</h2>
          <p>在测试工坊中打开。链接可用 <code>{'{address}'}</code> 和 <code>{'{key}'}</code> 代入网关地址和当前密钥，请仅填写可信地址。</p>
        </div><button onClick={() => update({ external_clients: [...clients, { name: '', icon: '🌟', link: '' }] })}><Plus />添加客户端</button></div>
        {!clients.length && <p className="sy-empty">尚未配置第三方客户端</p>}
        {clients.map((client, index) => <div className="sy-client" key={index}>
          <label>图标<input value={client.icon} onChange={e => editClient(index, { icon: e.target.value })} /></label>
          <label>名称<input value={client.name} placeholder="客户端名称" onChange={e => editClient(index, { name: e.target.value })} /></label>
          <label>链接模板<input type="url" className="sy-mono" spellCheck={false} value={client.link} placeholder="https://…" onChange={e => editClient(index, { link: e.target.value })} /></label>
          <button className="sy-remove" aria-label={`移除第 ${index + 1} 个客户端`} onClick={() => update({ external_clients: clients.filter((_, i) => i !== index) })}><Trash2 /></button>
        </div>)}
      </>,
      日志保留: <>
        <div className="sy-heading"><h2>日志保留策略</h2></div>
        <div className="sy-grid sy-retention">
          <label>请求体和响应体保留时间（小时）<input type="number" min={0} value={Number.isNaN(preferences.log_raw_data_retention_hours) ? '' : preferences.log_raw_data_retention_hours ?? 24}
            onChange={e => update({ log_raw_data_retention_hours: e.target.valueAsNumber })} /><small>设为 0 时只保留基础日志。</small></label>
          <label>日志记录保留方式<PlaneSelect label="日志记录保留方式" value={preferences.log_retention_mode ?? 'keep'}
            options={[{ value: 'keep', label: '永久保留' }, { value: 'manual', label: '仅手动清理' }, { value: 'auto_delete', label: '自动删除过期日志' }]}
            onChange={value => update({ log_retention_mode: value })} /><small>整条日志和包体分别设置保留时间。</small></label>
          {preferences.log_retention_mode === 'auto_delete' && <>
            <div><label>保留天数<input type="number" min={1} max={3650} value={Number.isNaN(preferences.log_retention_days) ? '' : preferences.log_retention_days ?? 30}
              onChange={e => update({ log_retention_days: e.target.valueAsNumber })} /></label>
              <div className="sy-presets">{[7, 30, 90].map(days => <button key={days} aria-pressed={(preferences.log_retention_days ?? 30) === days}
                onClick={() => update({ log_retention_days: days })}>{days} 天</button>)}</div>
            </div>
            <label>每日执行时间<input type="time" value={preferences.log_retention_run_at ?? '03:00'} onChange={e => update({ log_retention_run_at: e.target.value })} />
              <small>按服务器时区执行，可通过 log_retention_timezone 指定时区。</small></label>
          </>}
        </div>
      </>,
      日志清理: <LogCleanup />,
    }} />
  </div>;
}
