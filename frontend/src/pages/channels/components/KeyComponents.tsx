import { ClipboardPaste, LogIn } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import './KeyComponents.css';

import type { EnabledPluginValue } from '../../../lib/pluginEntries';
import type { ApiKeyObj, BalanceResult } from '../types';
import {
  getQuotaRingText,
  buildRowQuota,
  buildRowQuotaSlotData,
  formatCountdown,
  formatRackKeyLabel,
  hasUiSlot,
  serializeSlotValue,
  withRackCompactBalanceFallback,
  getUiSlotScript,
  getUiSlotValue,
  uiSlotCache,
} from '../utils';
import { QuotaRings } from './QuotaComponents';

// 修改原因：Channels.tsx 拆分后，Key 行和机房卡片需要成为独立展示模块。
// 修改方式：沿用原组件实现，只把依赖改为从 types、utils 和 QuotaComponents 导入。
// 目的：让编辑抽屉能够复用完整 Key 交互，并保持 ui_slots 全局访问方式不变。
// ========== DeferredInput ==========
// 本地 state 暂存输入，blur/Enter 时才写回外部，避免 parse+trim 吞空格
export function DeferredInput({ value, onCommit, ...props }: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'onBlur' | 'onKeyDown' | 'value'> & { value: string; onCommit: (v: string) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input {...props} type="text" value={draft ?? value} onChange={e => setDraft(e.target.value)}
    onBlur={e => { onCommit(e.currentTarget.value); setDraft(null); }}
    onKeyDown={e => {
      if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); e.currentTarget.blur(); }
    }} />;
}

// 修改原因：Key 备注遮罩原先使用固定 30% 宽度，短备注会浪费输入空间，长备注又会显示不全。
// 修改方式：把备注覆盖层和 Key 输入层封装到独立组件中，用 ref 与 useLayoutEffect 测量真实渲染宽度，并直接写入 DOM mask 样式，避免通过 state 触发重绘闪烁。
// 目的：让 Key 输入内容的透明区域随备注文字宽度变化，同时保留右侧标签渐隐和无备注时的旧 60% 标签遮罩。
export function KeyLabelOverlay({ label, hasTag, isFocused, children }: { label?: string; hasTag: boolean; isFocused: boolean; children: React.ReactNode }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const keyInputMaskRef = useRef<HTMLDivElement | null>(null);
  const labelSpanRef = useRef<HTMLSpanElement | null>(null);

  const setMaskImage = useCallback((el: HTMLElement, mask: string) => {
    el.style.maskImage = mask;
    el.style.setProperty('-webkit-mask-image', mask);
  }, []);

  const clearMaskImage = useCallback((el: HTMLElement) => {
    el.style.maskImage = '';
    el.style.removeProperty('-webkit-mask-image');
  }, []);

  const applyMasks = useCallback(() => {
    const keyInputMaskEl = keyInputMaskRef.current;
    if (!keyInputMaskEl) return;

    if (isFocused) {
      clearMaskImage(keyInputMaskEl);
      if (labelSpanRef.current) clearMaskImage(labelSpanRef.current);
      return;
    }

    const labelSpanEl = labelSpanRef.current;
    const containerEl = containerRef.current;
    if (label && labelSpanEl && containerEl && containerEl.clientWidth > 0) {
      const labelWidth = labelSpanEl.scrollWidth;
      const containerWidth = containerEl.clientWidth;
      const labelPct = Math.min(95, (labelWidth / containerWidth) * 100 + 5);
      const keyMask = hasTag
        ? `linear-gradient(to right, transparent 0%, transparent ${labelPct - 5}%, black ${labelPct + 15}%, black ${Math.max(65, labelPct + 15)}%, transparent 100%)`
        : `linear-gradient(to right, transparent 0%, transparent ${labelPct - 5}%, black ${labelPct + 15}%, black 100%)`;
      setMaskImage(keyInputMaskEl, keyMask);
      // label 不加 mask — 尽量完整显示，超出容器时靠 overflow-hidden 自然截断
      clearMaskImage(labelSpanEl);
      return;
    }

    if (labelSpanEl) clearMaskImage(labelSpanEl);
    if (hasTag) {
      setMaskImage(keyInputMaskEl, 'linear-gradient(to right, black 0%, black 60%, transparent 100%)');
    } else {
      clearMaskImage(keyInputMaskEl);
    }
  }, [clearMaskImage, hasTag, isFocused, label, setMaskImage]);

  useLayoutEffect(() => {
    applyMasks();

    const containerEl = containerRef.current;
    if (!containerEl || typeof ResizeObserver === 'undefined') return;

    const resizeObserver = new ResizeObserver(() => applyMasks());
    resizeObserver.observe(containerEl);
    if (labelSpanRef.current) resizeObserver.observe(labelSpanRef.current);

    return () => resizeObserver.disconnect();
  }, [applyMasks]);

  const bindLabelSpan = useCallback((el: HTMLSpanElement | null) => {
    labelSpanRef.current = el;
    applyMasks();
  }, [applyMasks]);

  const bindKeyInputMask = useCallback((el: HTMLDivElement | null) => {
    keyInputMaskRef.current = el;
    applyMasks();
  }, [applyMasks]);

  return (
    <div ref={containerRef} className="key-mask">
      {label && !isFocused && (
        <div className="absolute inset-y-0 left-0 right-0 flex items-center pointer-events-none z-[3] select-none overflow-hidden">
          <span ref={bindLabelSpan} className="key-label">{label}</span>
        </div>
      )}
      <div ref={bindKeyInputMask}>{children}</div>
    </div>
  );
}

export const UiSlot = ({ engine, slot, data, context, className, element = 'span', fallbackText, enabledPlugins }: { engine: string; slot: string; data: unknown; context?: Record<string, unknown>; className?: string; element?: 'span' | 'div'; fallbackText?: string; enabledPlugins?: EnabledPluginValue[] }) => {
  const ref = useRef<HTMLElement | null>(null);
  const [loaded, setLoaded] = useState(false);
  const dataRef = useRef(data);
  const contextRef = useRef(context);
  const pluginsRef = useRef(enabledPlugins);
  pluginsRef.current = enabledPlugins;
  dataRef.current = data;
  contextRef.current = context;
  const dataKey = useMemo(() => serializeSlotValue(data), [data]);
  const contextKey = useMemo(() => serializeSlotValue(context), [context]);
  // 修改原因：enabledPlugins 数组引用可能随表单更新重建，直接放入 effect 依赖会导致无意义重跑。
  // 修改方式：和 data/context 一样序列化为内容签名，只在插件列表内容变化时重新检查 requires_plugin。
  // 目的：让插件开关变化能正确影响 UiSlot，同时避免普通输入聚焦造成重复加载。
  const enabledPluginsKey = useMemo(() => serializeSlotValue(enabledPlugins || []), [enabledPlugins]);

  const bindRef = useCallback((node: HTMLElement | null) => {
    ref.current = node;
  }, []);

  useEffect(() => {
    if (!ref.current) return;
    const el = ref.current;
    const cacheKey = `${engine}:${slot}`;

    const run = async () => {
      try {
        // 修改原因：同一渠道的同一插槽会被多个 Key 行重复使用，重复 import 会浪费资源并增加闪烁概率。
        // 修改方式：按 `${engine}:${slot}` 缓存模块函数，命中时直接复用已加载的 render 函数。
        // 目的：保持列表渲染轻量，同时支持同一渠道注册多个彼此独立的插槽。
        if (fallbackText !== undefined) el.textContent = fallbackText;
        // 修改原因：后端可能返回 {script, requires_plugin}，且同一个 engine 的不同 provider 插件开关不同。
        // 修改方式：先按 enabledPlugins 提取可执行脚本，再决定是否使用缓存或动态 import。
        // 目的：避免未启用插件的 provider 误用已经缓存的同 engine slot 脚本。
        const slotValue = getUiSlotValue(engine, slot);
        const jsSrc = getUiSlotScript(engine, slot, pluginsRef.current);
        if (!jsSrc) {
          if (!slotValue || typeof slotValue === 'string' || !slotValue.requires_plugin) uiSlotCache[cacheKey] = null;
          setLoaded(true);
          return;
        }
        if (cacheKey in uiSlotCache) {
          const fn = uiSlotCache[cacheKey];
          // 修改原因：新插槽脚本通过 ctx.context?.mode 区分完整行和机房卡片，但旧脚本仍直接读取 ctx.account 等扁平字段。
          // 修改方式：调用脚本时同时保留扁平展开字段，并额外传入原始 context 对象。
          // 目的：让 mode 分支生效，同时保持已有渠道和插件脚本兼容。
          if (fn) fn({ el, data: dataRef.current, ...(contextRef.current ?? {}), context: contextRef.current });
          setLoaded(true);
          return;
        }

        // 修改原因：插槽脚本来自渠道元数据，前端只负责按 slot 名加载，不应固定读取 quota_display。
        // 修改方式：从字符串 slot 或对象 slot.script 取内联 JS，再通过 Blob URL dynamic import 加载默认导出。
        // 目的：新增 key_border、key_background、balance_summary 等插槽时不再修改加载器。

        const blob = new Blob([jsSrc], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        try {
          const mod = await import(/* @vite-ignore */ url);
          const fn = mod.default || mod;
          uiSlotCache[cacheKey] = typeof fn === 'function' ? fn : null;
          // 修改原因：首次动态加载插槽脚本时也必须提供 nested context，否则新加载路径和缓存命中路径行为不一致。
          // 修改方式：与缓存命中分支一样传入 data、展开后的 context 字段，以及完整 context 对象。
          // 目的：保证 quota_display、key_background 和 key_border 都能稳定读取 ctx.context?.mode。
          if (uiSlotCache[cacheKey]) uiSlotCache[cacheKey]!({ el, data: dataRef.current, ...(contextRef.current ?? {}), context: contextRef.current });
        } finally {
          URL.revokeObjectURL(url);
        }
        setLoaded(true);
      } catch (e) {
        console.warn(`[UiSlot] Failed to load UI slot ${slot} for ${engine}:`, e);
        uiSlotCache[cacheKey] = null;
        // 修改原因：插槽脚本失败时继续显示旧 DOM 会误导用户，以为渠道仍在正常渲染。
        // 修改方式：有默认文本的插槽恢复默认文本，没有默认文本的插槽清空内容和 title。
        // 目的：让失败插槽安全静默降级，并把排查信息留在控制台。
        el.textContent = fallbackText ?? '';
        el.removeAttribute('title');
        setLoaded(true);
      }
    };

    run();
  }, [engine, slot, dataKey, contextKey, fallbackText, enabledPluginsKey]);

  if (element === 'div') {
    return <div ref={bindRef as React.RefCallback<HTMLDivElement>} data-loaded={loaded ? 'true' : 'false'} className={className} />;
  }
  return <span ref={bindRef as React.RefCallback<HTMLSpanElement>} data-loaded={loaded ? 'true' : 'false'} className={className} />;
};

// ── 冷却中 Key 行组件（SVG 边框进度） ──
// 卡片和完整行共用进度层，冷却结束时原来的输入框与备注仍然保留。
export function CoolingKeyRow({ remainSec, totalDuration }: { remainSec: number; totalDuration: number }) {
  const progress = totalDuration > 0 ? Math.min(100, Math.max(0, remainSec * 100 / totalDuration)) : 0;
  return (
    <svg className="key-cooling-edge" aria-hidden="true">
      <rect x="1" y="1" rx="7" pathLength="100"
        fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
        strokeDasharray={`${progress} 100`} strokeDashoffset={progress - 100} />
    </svg>
  );
}

export function RackGrid({ children, onClick }: { children: React.ReactNode; onClick?: React.MouseEventHandler<HTMLDivElement> }) {
  return <div className="key-rack" onClick={onClick}>{children}</div>;
}

interface RackCardProps {
  idx: number;
  keyObj: ApiKeyObj;
  providerName: string;
  engine: string;
  enabledPlugins: EnabledPluginValue[];
  runtimeKeyStatus: Record<string, {
    auto_disabled?: { key: string; remaining_seconds: number; duration?: number; reason?: string }[];
    cooling?: { key: string; remaining_seconds: number; duration?: number }[];
  }>;
  localCountdowns: Record<string, Record<string, { remaining: number; duration: number }>>;
  balanceResults: Record<string, BalanceResult>;
  oauthAccounts: Record<string, unknown>;
  isOAuthEngine: boolean;
  onFocus: () => void;
  onImport: () => void;
  onLogin: () => void;
  expanded?: boolean;
}

export function RackCard({ idx, keyObj, providerName, engine, enabledPlugins, runtimeKeyStatus, localCountdowns, balanceResults, oauthAccounts, isOAuthEngine, onFocus, onImport, onLogin, expanded = false }: RackCardProps) {
  const runtime = runtimeKeyStatus[providerName];
  const entry = keyObj.disabled ? undefined : runtime?.auto_disabled?.find(item => item.key === keyObj.key)
    ?? runtime?.cooling?.find(item => item.key === keyObj.key);
  const countdown = localCountdowns[providerName]?.[keyObj.key];
  const remaining = entry ? countdown?.remaining ?? entry.remaining_seconds : 0;
  const cooling = remaining > 0;
  const locked = entry && entry.remaining_seconds < 0;
  const status = keyObj.disabled ? '已停用' : locked ? '永久禁用' : cooling ? `冷却 ${formatCountdown(Math.ceil(remaining))}` : '可用';
  const bal = balanceResults[keyObj.key];
  const oauthAccount = oauthAccounts[keyObj.key];
  const rowQuota = buildRowQuota(bal, oauthAccount, isOAuthEngine);
  const rackGauges = withRackCompactBalanceFallback(rowQuota.gauges, bal);
  const slotData = buildRowQuotaSlotData(bal, oauthAccount, rowQuota);
  const slotPayloadAvailable = Boolean(slotData || oauthAccount || rowQuota.gauges.length);
  const slotContext = { account: oauthAccount, keyObj, balance: bal };
  const hasQuotaDisplaySlot = slotPayloadAvailable && hasUiSlot(engine, 'quota_display', enabledPlugins);
  const isOAuthEmpty = isOAuthEngine && !keyObj.key.trim();
  const labelText = formatRackKeyLabel(keyObj);
  // 窄卡片只截短密钥前缀，保留末四位用于区分同一渠道的密钥。备注仍按整行截断。
  const keepSuffix = !keyObj.label?.trim() && labelText.length > 8;
  const quota = rackGauges.map(g => `${g.label} ${getQuotaRingText(g, g.percent ?? null)}`).join(' · ');
  const title = [`${idx + 1}. ${labelText}`, status, bal?.level, quota].filter(Boolean).join(' · ');

  return (
    <div className="key-card" data-key-card={idx} data-expanded={expanded}
      data-status={keyObj.disabled ? 'off' : locked ? 'locked' : cooling ? 'cool' : 'ok'}>
      {slotPayloadAvailable && hasUiSlot(engine, 'key_background', enabledPlugins) && (
        <UiSlot engine={engine} slot="key_background" data={slotData} context={{ ...slotContext, mode: 'rack' }} element="div" className="key-fill" enabledPlugins={enabledPlugins} />
      )}
      {slotPayloadAvailable && hasUiSlot(engine, 'key_border', enabledPlugins) && (
        <UiSlot engine={engine} slot="key_border" data={slotData} context={{ ...slotContext, mode: 'rack' }} element="div" className="key-edge" enabledPlugins={enabledPlugins} />
      )}
      {cooling && entry ? (
        <>
          <CoolingKeyRow remainSec={remaining} totalDuration={countdown?.duration || entry.duration || remaining} />
          <span className="key-timer">{formatCountdown(Math.ceil(remaining))}</span>
        </>
      ) : <span className="key-light" aria-hidden="true" />}
      <div className="key-ring" data-dual={rackGauges.length >= 2}>
        <QuotaRings gauges={rackGauges} hideText={hasQuotaDisplaySlot} centerLabel={bal?.value_type === 'plan' ? bal.level : undefined} />
        {hasQuotaDisplaySlot && (
          <div className="key-ring-slot">
            <UiSlot engine={engine} slot="quota_display" data={slotData} context={{ ...slotContext, mode: 'rack' }} element="div" enabledPlugins={enabledPlugins} />
          </div>
        )}
      </div>
      <button type="button" className="key-select" aria-expanded={expanded} aria-controls={expanded ? `${keyObj._clientId}-edit` : undefined}
        title={title} aria-label={`${title}，${expanded ? '收起' : '编辑'}`} onClick={onFocus}>
        <span>{keepSuffix ? labelText.slice(0, -4) : labelText}</span>
        {keepSuffix && <span>{labelText.slice(-4)}</span>}
      </button>
      {isOAuthEmpty && (
        <div className="key-oauth-actions">
          <button type="button" onClick={onImport} title="粘贴 Refresh Token"><ClipboardPaste />导入</button>
          <button type="button" onClick={onLogin} title="浏览器登录"><LogIn />登录</button>
        </div>
      )}
    </div>
  );
}
