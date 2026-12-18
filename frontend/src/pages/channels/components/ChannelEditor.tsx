/* eslint-disable @typescript-eslint/no-explicit-any */
import { useLayoutEffect, useRef, useState, useEffect } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import {
  Plus, Trash2, RefreshCw, X, Check, Settings2, Copy, Puzzle, Play, Timer,
  Wallet, ClipboardPaste, Download, LayoutList, LayoutGrid, MoreHorizontal, Package, FileUp,
  Moon, Sun,
} from 'lucide-react';
import { InterceptorSheet } from '../../../components/InterceptorSheet';
import { PlaneSelect } from '../../../components/PlaneSelect';
import { TimeoutSettings } from '../../../components/TimeoutSettings';
import { ProviderLogo } from '../../../components/ProviderLogos';
import { apiFetch } from '../../../lib/api';
import { hasInvalidKeyRules } from '../../../lib/keyRules';
import { createApiKeyClientId } from '../../../lib/apiKeyClientId';
import { toastWarning } from '../../../components/Toast';
import { useThemeStore } from '../../../store/themeStore';
import { SCHEDULE_ALGORITHMS, getBalancePercent, hasUiSlot, summarizeKeys } from '../utils';
import type { UseChannelEditorResult } from '../hooks/useChannelEditor';
import { RackCard, RackGrid, UiSlot } from './KeyComponents';
import { FullKeyRow } from './FullKeyRow';
import { PipelineView } from './PipelineView';
import { ChannelModels } from './ChannelModels';
import { ChannelChildren, EngineSelect } from './ChannelChildren';
import { ChannelDrawerShape } from './ChannelDrawerShape';
import { ChannelPages, type ChannelPagesHandle } from './ChannelPages';
import './ChannelEditor.css';

export interface ChannelEditorProps { state: UseChannelEditorResult }

// 折叠状态和未提交的模型搜索文本不属于配置，不应触发「放弃修改」确认。
function snapshot({ formData, overridesJson, statusCodeOverridesJson, headerEntries }: UseChannelEditorResult) {
  return JSON.stringify([formData, overridesJson, statusCodeOverridesJson, headerEntries],
    (key, value) => key === '_collapsed' || key === '_modelInput' ? undefined : value);
}

export function ChannelEditor({ state }: ChannelEditorProps) {
  return state.isModalOpen && state.formData ? <EditorSession state={state} /> : null;
}

function EditorSession({ state }: ChannelEditorProps) {
  const {
    setIsModalOpen, originalIndex, formData, setFormData, editingSubChannel, setEditingSubChannel, isOAuthOverlayOpen,
    initialEditorTab, draftChildIndex, openDraftChild, cancelDraftChild, showPluginSheet, setShowPluginSheet,
    allPlugins, handlePluginSheetUpdate, channelTypes, isOAuthEngine, updateFormData, updatePreference, updateModelPrefix,
    groupInput, setGroupInput, modelInput, setModelInput, fetchingModels, headerEntries, setHeaderEntries,
    overridesJson, setOverridesJson, oauthAccounts, addEmptyKey: appendKey, updateKey,
    handleOAuthKeyFocus, handleOAuthKeyBlur, openImportModal, startOAuthLogin, toggleKeyDisabled, deleteKey,
    handleKeyPaste, copyAllKeys, exportOAuthCredentials, clearAllKeys, handleGroupInputKeyDown, removeGroup,
    openFetchModelsDialog, formatJsonOnBlur, openKeyTestDialog, getProviderModelNameListForUi, handleSave,
    refreshOAuthAccounts, queryAllBalances, balanceResults, setBalanceResults, balanceLoading, focusedKeyIdx,
    setFocusedKeyIdx, forceListMode, setForceListMode, runtimeKeyStatus, localCountdowns, globalModelPrice, token,
    refreshKeyStatus, timeoutGlobalPreferences, timeoutParentPreferences, timeoutDefaults,
    timeoutSettingsValid, setTimeoutSettingsValid, timeoutEditorVersion,
  } = state;
  const pages = useRef<ChannelPagesHandle>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const parentScroll = useRef<number | null>(null);
  const [original] = useState(() => snapshot(state));
  const childOriginal = useRef('');
  const [revealRules, setRevealRules] = useState(0);
  const [pluginChild, setPluginChild] = useState<number | null>(null);
  const [validShelf, setValidPlugins] = useState(true);
  const [validInline, setValidInline] = useState(true);
  const validPlugins = validShelf && validInline;
  const [saving, setSaving] = useState(false);
  const { theme, setTheme } = useThemeStore();
  const dark = theme === 'dark' || (theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const nested = draftChildIndex !== null;
  useLayoutEffect(() => {
    if (nested) childOriginal.current = snapshot(state);
    const root = dialog.current;
    if (!root) return;
    if (!nested && parentScroll.current !== null) {
      const viewport = root.querySelector<HTMLElement>('.channel-viewport');
      if (viewport) {
        viewport.scrollTop = parentScroll.current;
        const entry = viewport.querySelector<HTMLElement>('[aria-expanded=true].ce-child-name');
        entry?.focus({ preventScroll: true });
        entry?.scrollIntoView({ block: 'nearest' });
      }
      parentScroll.current = null;
    } else root.querySelector<HTMLElement>('.ce-title')?.focus({ preventScroll: true });
    // 只在切换草稿时记录基线，不能随每次按键更新。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftChildIndex]);
  const [keyMoreMenuOpen, setKeyMoreMenuOpen] = useState(false);
  const [batchImportOpen, setBatchImportOpen] = useState(false);
  const [batchPasteOpen, setBatchPasteOpen] = useState(false);
  const [batchJsonText, setBatchJsonText] = useState('');
  const [batchPasteText, setBatchPasteText] = useState('');
  const [batchPasteSep, setBatchPasteSep] = useState('newline');
  const [customSep, setCustomSep] = useState('');
  const [batchImportResult, setBatchImportResult] = useState<any>(null);
  const [batchImportLoading, setBatchImportLoading] = useState(false);
  const [batchImportError, setBatchImportError] = useState('');
  const [batchImportMode, setBatchImportMode] = useState<'json' | 'refresh_tokens'>('json');
  const keyMoreMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!keyMoreMenuOpen) return;
    const handler = (e: MouseEvent) => {
      if (keyMoreMenuRef.current && !keyMoreMenuRef.current.contains(e.target as Node)) setKeyMoreMenuOpen(false);
    };
    const viewport = dialog.current?.querySelector('.channel-viewport');
    const dismiss = () => setKeyMoreMenuOpen(false);
    document.addEventListener('mousedown', handler);
    viewport?.addEventListener('scroll', dismiss);
    return () => {
      document.removeEventListener('mousedown', handler);
      viewport?.removeEventListener('scroll', dismiss);
    };
  }, [keyMoreMenuOpen]);

  const provider = formData?.provider;
  useEffect(() => {
    if (!provider || nested) return;
    const cached = localStorage.getItem(`zoaholic_balance_${provider}`);
    if (cached) {
      try { setBalanceResults(JSON.parse(cached).results ?? {}); } catch { /* 忽略失效缓存 */ }
    }
  }, [provider, nested, setBalanceResults]);
  if (!formData) return null;

  const pluginTarget = pluginChild === null ? undefined : formData.sub_channels[pluginChild];
  const prefs = pluginTarget?.preferences || formData.preferences;
  const inheriting = !!pluginTarget && !prefs.enabled_plugins?.length;
  const plugins = (inheriting ? formData.preferences : prefs).enabled_plugins || [];
  const closeShelf = () => {
    if (!validShelf) { toastWarning('请先修正插件配置'); return; }
    setShowPluginSheet(false);
    setPluginChild(null);
  };
  const close = () => {
    if (isOAuthOverlayOpen || saving || state.isFetchModelsOpen || state.keyTestDialogOpen) return;
    if (showPluginSheet) { closeShelf(); return; }
    const changed = !timeoutSettingsValid || snapshot(state) !== (nested ? childOriginal.current : original);
    if (changed && !window.confirm(nested ? '放弃本次子渠道编辑？' : '放弃本次修改？')) return;
    if (nested) cancelDraftChild();
    else { setIsModalOpen(false); setEditingSubChannel(null); }
  };
  const updatePlugins: typeof handlePluginSheetUpdate = payload => {
    if (pluginChild === null) return handlePluginSheetUpdate(payload);
    setFormData(prev => {
      if (!prev) return prev;
      const sub_channels = prev.sub_channels.map((sub, i) => {
        if (i !== pluginChild) return sub;
        const preferences = { ...sub.preferences, ...payload.preferences_patch };
        for (const key of payload.preferences_delete) delete preferences[key];
        preferences.enabled_plugins = payload.enabled_plugins.length ? payload.enabled_plugins : undefined;
        return { ...sub, preferences };
      });
      return { ...prev, sub_channels };
    });
  };
  const checkChild = (index: number) => {
    const sub = formData.sub_channels[index];
    if (sub.engine && typeof sub.preferences.post_body_parameter_overrides !== 'string') return true;
    pages.current?.go('routing', false);
    updateFormData('sub_channels', formData.sub_channels.map((item, i) => ({ ...item, _collapsed: i !== index })));
    requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>('.channel-child-form [aria-invalid=true]')?.focus());
    toastWarning(sub.engine ? '请检查子渠道的请求体覆写' : '请选择子渠道引擎');
    return false;
  };
  const editChild = (index: number) => {
    if (!checkChild(index) || !timeoutSettingsValid || !validPlugins) return;
    parentScroll.current = dialog.current?.querySelector('.channel-viewport')?.scrollTop ?? 0;
    setPluginChild(null);
    setRevealRules(0);
    openDraftChild(index);
  };
  const save = async () => {
    if (saving || !validPlugins) return;
    if (!timeoutSettingsValid) {
      pages.current?.go('advanced', false);
      requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>('.channel-advanced [aria-invalid=true]')?.focus());
      return;
    }
    if (!editingSubChannel && !formData.provider.trim()) {
      pages.current?.go('basic', false);
      requestAnimationFrame(() => dialog.current?.querySelector<HTMLElement>('.channel-basic input')?.focus());
      toastWarning('请填写渠道标识');
      return;
    }
    if (hasInvalidKeyRules(formData.preferences.key_rules)) {
      pages.current?.go('routing', false);
      setRevealRules(n => n + 1);
      return;
    }
    if (!formData.sub_channels.every((_, i) => checkChild(i))) return;
    try { if (overridesJson.trim()) JSON.parse(overridesJson); }
    catch { pages.current?.go('routing'); toastWarning('请求体覆写 JSON 格式错误'); return; }
    setSaving(true);
    try { await handleSave(); } finally { setSaving(false); }
  };
  const name = editingSubChannel ? formData.remark || formData.engine : formData.provider;
  const { total, available: enabled } = summarizeKeys(formData.api_keys, runtimeKeyStatus[formData.provider]);
  const basic = (
    <div className="ce-basic">
      <div className="ce-fields">
        <label>{editingSubChannel ? '子渠道名称' : '渠道标识'}
          <input value={editingSubChannel ? formData.remark : formData.provider}
            onChange={e => updateFormData(editingSubChannel ? 'remark' : 'provider', e.target.value)} placeholder="填写渠道名称" />
        </label>
        <label>核心引擎
          <EngineSelect types={channelTypes} value={formData.engine} onChange={val => {
            const type = channelTypes.find(t => t.id === val);
            updateFormData('engine', val);
            if (type?.default_base_url && !formData.base_url) updateFormData('base_url', type.default_base_url);
            if (type?.default_token_url && !formData.token_url) updateFormData('token_url', type.default_token_url);
          }} />
        </label>
        <div className="ce-wide">
          <label>API 地址<input value={formData.base_url} onChange={e => updateFormData('base_url', e.target.value)} placeholder="留空使用默认地址，末尾加 # 不拼接路径后缀" /></label>
          {hasUiSlot(formData.engine, 'base_url_hint', formData.preferences.enabled_plugins) && (
            <UiSlot engine={formData.engine} slot="base_url_hint" data={null} element="div" className="text-xs text-muted-foreground mt-1" enabledPlugins={formData.preferences.enabled_plugins || []} />
          )}
        </div>
        {isOAuthEngine && <div className="ce-wide">
          <label>Token URL<input value={formData.token_url || ''} onChange={e => updateFormData('token_url', e.target.value)}
            placeholder={state.selectedChannelType?.default_token_url || '留空使用默认地址'} /></label>
          {hasUiSlot(formData.engine, 'token_url_hint', formData.preferences.enabled_plugins) && (
            <UiSlot engine={formData.engine} slot="token_url_hint" data={null} element="div" className="text-xs text-muted-foreground mt-1" enabledPlugins={formData.preferences.enabled_plugins || []} />
          )}
        </div>}
        {!editingSubChannel && <label className="ce-wide">备注<textarea value={formData.remark} rows={2} maxLength={500}
          placeholder="可选" onChange={e => updateFormData('remark', e.target.value)} /></label>}
        <div className="ce-prefix ce-wide ce-row">
          <label>模型前缀<input value={formData.model_prefix} onChange={e => updateModelPrefix(e.target.value)} placeholder="不添加前缀" /></label>
          <label className="ce-pool ce-row" title="配置模型前缀后，可允许不带前缀的请求匹配此渠道">共享路由池
            <Switch.Root aria-label="共享路由池" disabled={!formData.model_prefix.trim()} checked={!!formData.preferences.pool_sharing && !!formData.model_prefix.trim()} onCheckedChange={v => updatePreference('pool_sharing', v)} className="ce-switch plane-switch"><Switch.Thumb /></Switch.Root>
          </label>
        </div>
        {!editingSubChannel && <div className="ce-groups ce-wide"><span>分组</span><div className="ce-row">
          {formData.groups.map(g => <button key={g} type="button" aria-label={`移除分组 ${g}`} onClick={() => removeGroup(g)}>{g}<X /></button>)}
          <input aria-label="添加分组" value={groupInput} onChange={e => setGroupInput(e.target.value)} onKeyDown={handleGroupInputKeyDown} placeholder="回车添加" />
        </div></div>}
      </div>
      <div className="ce-setting ce-row">启用渠道
        <Switch.Root aria-label="启用渠道" checked={formData.enabled} onCheckedChange={v => updateFormData('enabled', v)} className="ce-switch plane-switch"><Switch.Thumb /></Switch.Root>
      </div>
    </div>
  );
  const keys = (
    <div onClick={e => { if (!(e.target as HTMLElement).closest('[data-key-scroll]')) setFocusedKeyIdx(null); }}>
      {/* 2a. 子渠道模式：简化的 Key 测试入口 */}
      {editingSubChannel && (
        <section>
          <div className="ce-keybar">
            <span className="flex items-center gap-2">
              <Settings2 className="w-4 h-4 text-emerald-500" /> API Keys
              <span className="text-xs font-normal text-muted-foreground">（继承主渠道）</span>
            </span>
          </div>
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span>共 <span className="font-mono text-foreground">{enabled}</span>/{total} 个可用 Key</span>
            <button
              onClick={() => openKeyTestDialog(null, {
                engine: formData.engine || 'openai',
                base_url: formData.base_url || '',
                models: formData.models || [],
                title: `测试 API Keys: ${formData.provider}`,
              })}
              disabled={formData.api_keys.length === 0}
              className="text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Play className="w-3 h-3" /><span>多 Key 测试</span>
            </button>
          </div>
        </section>
      )}

      {/* 2. API Keys (子渠道模式隐藏) */}
      {!editingSubChannel && <section>
        <div className="ce-keybar">
          <span className="flex items-center gap-2">
            <Settings2 className="w-4 h-4 text-emerald-500" /> API Keys
            {total > 0 && <span className={`text-xs font-normal font-mono px-1.5 py-0.5 rounded ${enabled < total ? 'bg-orange-500/10 text-orange-600 dark:text-orange-400' : 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-500'}`}>{enabled}/{total}</span>}
          </span>
          <div className="flex items-center gap-2 text-xs">
            <button onClick={appendKey} aria-label="添加密钥" className="text-primary hover:text-primary/80 flex items-center gap-1"><Plus className="w-3 h-3" /><span>添加密钥</span></button>
            <button
              onClick={() => queryAllBalances()}
              disabled={balanceLoading}
              className="text-emerald-600 dark:text-emerald-400 hover:text-emerald-700 dark:hover:text-emerald-300 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
              title={isOAuthEngine ? '查询所有 OAuth 账号的额度' : '查询所有 Key 的余额'}
            >
              <Wallet className={`w-3 h-3 ${balanceLoading ? 'animate-pulse' : ''}`} /> {balanceLoading ? '查询中...' : (() => {
                if (isOAuthEngine) {
                  // 修改原因：OAuth 渠道的余额汇总文本可能来自渠道专属字段，通用前端不应读取具体字段。
                  // 修改方式：存在 balance_summary 插槽时只传入全部 OAuth 账号作为 context，没有插槽时显示平台默认文本。
                  // 目的：让各渠道自行汇总余额，Channels.tsx 只保留通用按钮挂载点。
                  return hasUiSlot(formData.engine, 'balance_summary', formData.preferences.enabled_plugins)
                    ? <UiSlot engine={formData.engine} slot="balance_summary" data={null} context={{ accounts: oauthAccounts }} className="inline" fallbackText="余额" enabledPlugins={formData.preferences.enabled_plugins || []} />
                    : '余额';
                } else {
                  const vals = Object.values(balanceResults).filter((b: any) => b?.supported && !b?.error);
                  if (vals.length > 0) {
                    const hasAmount = vals.some((b: any) => b.available != null);
                    if (!hasAmount) {
                      const pcts = vals.map((b: any) => getBalancePercent(b)).filter((p): p is number => p != null);
                      if (pcts.length > 0) { const avg = pcts.reduce((s, p) => s + p, 0) / pcts.length; return <span title={`${pcts.length} 个 Key 平均`}>余额 <span className="font-mono">{avg.toFixed(0)}%</span></span>; }
                    } else {
                      const total = vals.reduce((s: number, b: any) => s + (b.available ?? 0), 0);
                      return <span title={`${vals.length} 个 Key 合计`}>余额 <span className="font-mono">{total.toFixed(2)}</span></span>;
                    }
                  }
                }
                return '余额';
              })()}
            </button>
            <button
              onClick={() => openKeyTestDialog(null)}
              disabled={formData.api_keys.length === 0}
              className="text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1 disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label="多key测试" title="测试该渠道中的全部 Key（可选自动禁用失效 Key）"
            >
              <Play className="w-3 h-3" /><span>多 Key 测试</span>
            </button>
            <div ref={keyMoreMenuRef} className="relative">
              <button
                type="button"
                onClick={(e) => { e.stopPropagation(); setKeyMoreMenuOpen(prev => !prev); }}
                className="text-muted-foreground hover:text-foreground rounded p-0.5"
                title="更多操作"
              >
                <MoreHorizontal className="w-3.5 h-3.5" />
              </button>
              {keyMoreMenuOpen && (
                <div className="absolute right-0 top-full z-20 mt-1 min-w-[120px] bg-card border border-border rounded-lg shadow-lg p-1">
                  <button type="button" onClick={() => { copyAllKeys(); setKeyMoreMenuOpen(false); }} className="w-full px-3 py-1.5 hover:bg-muted rounded text-xs flex items-center gap-2 text-left text-foreground"><Copy className="w-3 h-3" /> 复制全部</button>
                  <button type="button" onClick={() => { clearAllKeys(); setKeyMoreMenuOpen(false); }} disabled={formData.api_keys.length === 0} className="w-full px-3 py-1.5 hover:bg-muted rounded text-xs flex items-center gap-2 text-left text-red-600 dark:text-red-500 disabled:opacity-50"><Trash2 className="w-3 h-3" /> 清空</button>
                </div>
              )}
            </div>
            {formData.api_keys.length >= 12 && (
              <button
                onClick={() => { setForceListMode(prev => !prev); setFocusedKeyIdx(null); }}
                className="text-muted-foreground hover:text-foreground flex items-center gap-1 transition-colors"
                title={forceListMode ? '切换到机房模式' : '切换到完整行模式'}
              >
                {forceListMode ? <LayoutGrid className="w-3.5 h-3.5" /> : <LayoutList className="w-3.5 h-3.5" />}
              </button>
            )}
          </div>
        </div>
        {hasUiSlot(formData.engine, 'key_hint', formData.preferences.enabled_plugins) && (
          <>
            {/* 修改原因：Key 列表附近的充值或使用提示属于渠道专属信息，通用前端不能硬编码具体链接或说明。 */}
            {/* 修改方式：在 Key 列表标题下方提供 key_hint 挂载点，仅当当前 engine 注册该插槽时渲染 UiSlot。 */}
            {/* 目的：让渠道自行写入 Key 区域提示，未注册时不显示任何额外 DOM 或空白。 */}
            <UiSlot engine={formData.engine} slot="key_hint" data={null} element="div" className="text-xs text-muted-foreground" enabledPlugins={formData.preferences.enabled_plugins || []} />
          </>
        )}
        <div data-key-scroll className="space-y-2" onClick={e => { if (e.target === e.currentTarget) setFocusedKeyIdx(null); }}>
          {/* 修改原因：当 Key 数量达到 12 个时，完整行模式会让编辑抽屉过长且难以快速浏览状态。
              修改方式：在原滚动容器内按数量阈值切换 RackGrid/RackCard；未达到阈值时把原完整行 map 原样保留在 else 分支。
              目的：让机房模式和完整行模式共用同一份数据、滚动区域与操作回调，同时避免改动现有完整行渲染。 */}
          {formData.api_keys.length >= 12 && !forceListMode ? (
            <RackGrid onClick={e => { if (e.target === e.currentTarget) setFocusedKeyIdx(null); }}>
              {formData.api_keys.map((keyObj, idx) => {
                if (focusedKeyIdx === idx) {
                  return (
                    <div key={`full-${keyObj._clientId}`} data-full-key={idx} style={{ gridColumn: '1 / -1' }}>
                      {/* 修改原因：机房模式中被选中的卡片需要展开为原完整行，才能编辑完整 Key、备注和全部操作。
                          修改方式：在 flex-wrap 网格中用 w-full basis-full 包裹共用完整行渲染，让展开项独占一整行。
                          目的：其他未选中卡片继续保持紧凑排列，选中项上下自然换行。 */}
                      <FullKeyRow
                        keyObj={keyObj}
                        idx={idx}
                        formData={formData}
                        runtimeKeyStatus={runtimeKeyStatus}
                        localCountdowns={localCountdowns}
                        balanceResults={balanceResults}
                        oauthAccounts={oauthAccounts}
                        isOAuthEngine={isOAuthEngine}
                        focusedKeyIdx={focusedKeyIdx}
                        setFocusedKeyIdx={setFocusedKeyIdx}
                        setFormData={setFormData}
                        token={token}
                        refreshKeyStatus={refreshKeyStatus}
                        updateKey={updateKey}
                        handleKeyPaste={handleKeyPaste}
                        handleOAuthKeyFocus={handleOAuthKeyFocus}
                        handleOAuthKeyBlur={handleOAuthKeyBlur}
                        openImportModal={openImportModal}
                        startOAuthLogin={startOAuthLogin}
                        toggleKeyDisabled={toggleKeyDisabled}
                        openKeyTestDialog={openKeyTestDialog}
                        deleteKey={deleteKey}
                        showDecorationsWhileFocused
                      />
                    </div>
                  );
                }

                return (
                  <RackCard
                    key={keyObj._clientId}
                    idx={idx}
                    keyObj={keyObj}
                    providerName={formData.provider}
                    engine={formData.engine}
                    enabledPlugins={formData.preferences.enabled_plugins || []}
                    runtimeKeyStatus={runtimeKeyStatus}
                    localCountdowns={localCountdowns}
                    balanceResults={balanceResults}
                    oauthAccounts={oauthAccounts}
                    isOAuthEngine={isOAuthEngine}
                    onFocus={() => setFocusedKeyIdx(idx)}
                    onImport={() => openImportModal(idx)}
                    onLogin={() => startOAuthLogin(idx)}
                  />
                );
              })}
              <div
                className="relative h-[92px] overflow-hidden rounded-lg border border-dashed border-border/60 bg-card/50 text-foreground transition-all duration-200 hover:border-primary/40 flex flex-col items-center justify-center gap-1.5"
              >
                <button type="button" onClick={appendKey} className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-primary hover:bg-muted"><Plus className="w-3 h-3" /> 添加</button>
                {isOAuthEngine ? (
                  <button type="button" onClick={() => { setBatchImportOpen(true); setBatchPasteOpen(false); }} className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-primary"><Package className="w-3 h-3" /> 导入</button>
                ) : (
                  <button type="button" onClick={() => { setBatchPasteOpen(true); setBatchImportOpen(false); }} className="flex items-center gap-1 rounded px-2 py-1 text-[10px] text-muted-foreground hover:bg-muted hover:text-primary"><ClipboardPaste className="w-3 h-3" /> 粘贴</button>
                )}
              </div>
            </RackGrid>
          ) : (
            <>
              {formData.api_keys.map((keyObj, idx) => (
                <FullKeyRow
                  key={keyObj._clientId}
                  keyObj={keyObj}
                  idx={idx}
                  formData={formData}
                  runtimeKeyStatus={runtimeKeyStatus}
                  localCountdowns={localCountdowns}
                  balanceResults={balanceResults}
                  oauthAccounts={oauthAccounts}
                  isOAuthEngine={isOAuthEngine}
                  focusedKeyIdx={focusedKeyIdx}
                  setFocusedKeyIdx={setFocusedKeyIdx}
                  setFormData={setFormData}
                  token={token}
                  refreshKeyStatus={refreshKeyStatus}
                  updateKey={updateKey}
                  handleKeyPaste={handleKeyPaste}
                  handleOAuthKeyFocus={handleOAuthKeyFocus}
                  handleOAuthKeyBlur={handleOAuthKeyBlur}
                  openImportModal={openImportModal}
                  startOAuthLogin={startOAuthLogin}
                  toggleKeyDisabled={toggleKeyDisabled}
                  openKeyTestDialog={openKeyTestDialog}
                  deleteKey={deleteKey}
                />
              ))}
            </>
          )}
          {formData.api_keys.length > 0 && (formData.api_keys.length < 12 || forceListMode) && (
            <div className="flex justify-center gap-3 pt-2 text-xs">
              <button type="button" onClick={appendKey} aria-label="添加密钥" className="text-primary hover:text-primary/80 flex items-center gap-1"><Plus className="w-3 h-3" /><span>添加密钥</span></button>
              {isOAuthEngine ? (
                <button type="button" onClick={() => { setBatchImportOpen(true); setBatchPasteOpen(false); }} className="text-muted-foreground hover:text-primary flex items-center gap-1"><Package className="w-3 h-3" /> 批量导入</button>
              ) : (
                <button type="button" onClick={() => { setBatchPasteOpen(true); setBatchImportOpen(false); }} className="text-muted-foreground hover:text-primary flex items-center gap-1"><ClipboardPaste className="w-3 h-3" /> 批量粘贴</button>
              )}
            </div>
          )}
          {formData.api_keys.length === 0 && (
            <div className="text-center p-6 space-y-2">
              <p className="text-sm text-muted-foreground italic">暂无密钥</p>
              <div className="flex justify-center gap-3 text-xs">
                <button type="button" onClick={appendKey} className="text-primary hover:text-primary/80 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> 添加密钥</button>
                {isOAuthEngine ? (
                  <button type="button" onClick={() => { setBatchImportOpen(true); setBatchPasteOpen(false); }} className="text-muted-foreground hover:text-primary flex items-center gap-1"><Package className="w-3.5 h-3.5" /> 批量导入</button>
                ) : (
                  <button type="button" onClick={() => { setBatchPasteOpen(true); setBatchImportOpen(false); }} className="text-muted-foreground hover:text-primary flex items-center gap-1"><ClipboardPaste className="w-3.5 h-3.5" /> 批量粘贴</button>
                )}
                <button type="button" onClick={() => setFormData(prev => prev ? ({...prev, api_keys: [...prev.api_keys, {_clientId: createApiKeyClientId(), key: '*', disabled: false}]}) : prev)} className="text-muted-foreground hover:text-foreground flex items-center gap-1">* BYOK</button>
              </div>
            </div>
          )}
        </div>

        {/* OAuth 批量导入面板 */}
        {batchImportOpen && isOAuthEngine && (
          <div className="mt-3 space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-foreground">批量导入 OAuth 凭证</span>
              <button type="button" onClick={() => { setBatchImportOpen(false); setBatchImportResult(null); setBatchImportError(''); setBatchJsonText(''); }} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <div className="flex gap-1 border-b border-border pb-2">
              <button type="button" onClick={() => { setBatchImportMode('json'); setBatchImportResult(null); setBatchImportError(''); }} className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${batchImportMode === 'json' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted'}`}>CPA / sub2api</button>
              <button type="button" onClick={() => { setBatchImportMode('refresh_tokens'); setBatchImportResult(null); setBatchImportError(''); }} className={`px-2.5 py-1 rounded text-xs font-medium transition-colors ${batchImportMode === 'refresh_tokens' ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground hover:bg-muted'}`}>Refresh Token 列表</button>
            </div>
            {batchImportMode === 'json' && <p className="text-xs text-muted-foreground">支持 sub2api 导出 JSON（含 accounts 数组）、CPA 单文件、CPA 多文件数组。也可上传 .json 或 .zip 文件。</p>}
            {batchImportMode === 'refresh_tokens' && (
              <>
                <p className="text-xs text-muted-foreground">每行一个 refresh_token，导入时自动刷新验证。</p>
                <textarea
                  value={batchJsonText}
                  onChange={e => { setBatchJsonText(e.target.value); setBatchImportResult(null); setBatchImportError(''); }}
                  placeholder={'粘贴 refresh_token，每行一个\n\neyJhbGciOi...\neyJhbGciOi...'}
                  className="w-full h-32 bg-background border border-border rounded-lg px-3 py-2 text-xs font-mono outline-none text-foreground resize-y"
                />
                {batchJsonText.trim() && (() => {
                  const lines = batchJsonText.split('\n').map(s => s.trim()).filter(Boolean);
                  return <p className="text-xs text-emerald-600">共 {lines.length} 个 refresh_token，导入时逐个刷新验证</p>;
                })()}
              </>
            )}
            {batchImportMode === 'json' && <div className="flex gap-2">
              <label className="cursor-pointer text-xs text-primary hover:text-primary/80 flex items-center gap-1 border border-border rounded px-2 py-1">
                <FileUp className="w-3 h-3" /> 上传文件
                <input type="file" accept=".json,.zip" className="hidden" onChange={async (e) => {
                  const file = e.target.files?.[0];
                  if (!file) return;
                  if (file.name.endsWith('.zip')) {
                    try {
                      const JSZip = (await import('jszip')).default;
                      const zip = await JSZip.loadAsync(file);
                      const jsons: any[] = [];
                      for (const [name, entry] of Object.entries(zip.files)) {
                        if (!name.endsWith('.json') || (entry as any).dir) continue;
                        const text = await (entry as any).async('text');
                        try { jsons.push(JSON.parse(text)); } catch { /* 跳过压缩包中无法解析的文件 */ }
                      }
                      setBatchJsonText(JSON.stringify(jsons, null, 2));
                    } catch { setBatchImportError('ZIP 解析失败'); }
                  } else {
                    const text = await file.text();
                    setBatchJsonText(text);
                  }
                  e.target.value = '';
                }} />
              </label>
            </div>}
            {batchImportMode === 'json' && <textarea
              value={batchJsonText}
              onChange={e => { setBatchJsonText(e.target.value); setBatchImportResult(null); setBatchImportError(''); }}
              placeholder='{"accounts": [...]} 或 [{...}, {...}] 或单个 {"access_token": ...}'
              className="w-full h-32 bg-background border border-border rounded-lg px-3 py-2 text-xs font-mono outline-none text-foreground resize-y"
            />}
            {batchImportMode === 'json' && batchJsonText && (() => {
              try {
                const d = JSON.parse(batchJsonText);
                // normalize to preview items
                type PreviewItem = { email: string; format: string; hasRefresh: boolean; expiresAt: string; expired: boolean; hasToken: boolean };
                const items: PreviewItem[] = [];
                const parseOne = (obj: any): PreviewItem => {
                  if (obj?.credentials) {
                    // sub2api
                    const c = obj.credentials;
                    const exp = c.expires_at ? (typeof c.expires_at === 'number' ? new Date(c.expires_at * 1000).toLocaleString() : String(c.expires_at)) : '-';
                    const expTs = typeof c.expires_at === 'number' ? c.expires_at * 1000 : (c.expires_at ? Date.parse(c.expires_at) : NaN);
                    return { email: obj.name || c.email || '未知', format: 'sub2api', hasRefresh: !!c.refresh_token, expiresAt: exp, expired: !isNaN(expTs) && expTs < Date.now(), hasToken: !!c.access_token };
                  }
                  // CPA formats
                  const email = obj?.user?.email || obj?.account?.email_address || obj?.email || '未知';
                  let fmt = 'unknown';
                  if (obj?.user?.email) fmt = 'CPA-codex';
                  else if (obj?.account?.email_address) fmt = 'CPA-claude';
                  else if (obj?.email && obj?.expiry) fmt = 'CPA-gemini';
                  else if (obj?.access_token) fmt = 'CPA';
                  const exp = obj?.expires_at || obj?.expiry || (obj?.expires_in ? `${obj.expires_in}s` : '-');
                  const expStr = typeof exp === 'number' ? new Date(exp * 1000).toLocaleString() : String(exp);
                  const expTs = typeof exp === 'number' ? exp * 1000 : (typeof exp === 'string' && exp !== '-' ? Date.parse(exp) : NaN);
                  return { email, format: fmt, hasRefresh: !!obj?.refresh_token, expiresAt: expStr, expired: !isNaN(expTs) && expTs < Date.now(), hasToken: !!obj?.access_token };
                };
                if (d?.accounts) { d.accounts.forEach((a: any) => items.push(parseOne(a))); }
                else if (Array.isArray(d)) { d.forEach((a: any) => items.push(parseOne(a))); }
                else if (d?.access_token) { items.push(parseOne(d)); }
                if (items.length === 0) return <p className="text-xs text-amber-600">⚠ 无法识别格式</p>;
                const fmtLabel = d?.accounts ? 'sub2api' : Array.isArray(d) ? 'CPA 多文件' : 'CPA 单文件';
                return (
                  <div className="space-y-2">
                    <p className="text-xs text-emerald-600">✓ {fmtLabel}，共 {items.length} 个账号
                      {(() => {
                        const expired = items.filter(i => i.expired).length;
                        const noToken = items.filter(i => !i.hasToken).length;
                        const noRefresh = items.filter(i => !i.hasRefresh && !i.expired && i.hasToken).length;
                        const valid = items.length - expired - noToken;
                        return <span className="ml-2">
                          {valid > 0 && <span className="text-emerald-600">{valid} 可用</span>}
                          {expired > 0 && <span className="text-red-500 ml-1">{expired} 已过期</span>}
                          {noToken > 0 && <span className="text-red-500 ml-1">{noToken} 缺token</span>}
                          {noRefresh > 0 && <span className="text-amber-600 ml-1">{noRefresh} 无refresh</span>}
                        </span>;
                      })()}
                    </p>
                    <div className="max-h-40 overflow-y-auto text-xs border border-border rounded">
                      <table className="w-full">
                        <thead className="bg-muted/50 sticky top-0"><tr>
                          <th className="px-2 py-1 text-left font-medium">#</th>
                          <th className="px-2 py-1 text-left font-medium">邮箱/标识</th>
                          <th className="px-2 py-1 text-left font-medium">格式</th>
                          <th className="px-2 py-1 text-left font-medium">refresh</th>
                          <th className="px-2 py-1 text-left font-medium">过期时间</th>
                          <th className="px-2 py-1 text-left font-medium">状态</th>
                        </tr></thead>
                        <tbody>{items.map((it, i) => (
                          <tr key={i} className="border-t border-border/50">
                            <td className="px-2 py-1 text-muted-foreground">{i+1}</td>
                            <td className="px-2 py-1 font-mono truncate max-w-[180px]">{it.email}</td>
                            <td className="px-2 py-1">{it.format}</td>
                            <td className="px-2 py-1">{it.hasRefresh ? <span className="text-emerald-600">✓</span> : <span className="text-red-500">✗</span>}</td>
                            <td className="px-2 py-1 text-muted-foreground">{it.expiresAt}</td>
                            <td className="px-2 py-1">{!it.hasToken ? <span className="text-red-500">缺token</span> : it.expired ? <span className="text-red-500">已过期</span> : it.hasRefresh ? <span className="text-emerald-600">可刷新</span> : <span className="text-amber-600">无refresh</span>}</td>
                          </tr>
                        ))}</tbody>
                      </table>
                    </div>
                  </div>
                );
              } catch { return <p className="text-xs text-red-500">JSON 格式错误</p>; }
            })()}
            {batchImportError && <p className="text-xs text-red-500">{batchImportError}</p>}
            <div className="flex gap-2">
              <button
                type="button"
                disabled={!batchJsonText.trim() || batchImportLoading}
                onClick={async () => {
                  setBatchImportLoading(true); setBatchImportError(''); setBatchImportResult(null);
                  try {
                    let data: any;
                    if (batchImportMode === 'refresh_tokens') {
                      data = batchJsonText.split('\n').map(s => s.trim()).filter(Boolean);
                      if (data.length === 0) { setBatchImportError('请输入至少一个 refresh_token'); setBatchImportLoading(false); return; }
                    } else {
                      data = JSON.parse(batchJsonText);
                    }
                    const res = await apiFetch('/v1/oauth/batch_import', {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ provider: formData.provider, type: formData.engine, data }),
                    });
                    if (!res.ok) {
                      const json = await res.json().catch(() => null);
                      setBatchImportError(json?.error || '导入失败');
                    } else if (!res.body) {
                      setBatchImportError('当前浏览器不支持流式读取');
                    } else {
                      // 后端 NDJSON 流式返回：逐行解析 progress/item/summary 事件，实时更新结果列表
                      const agg = { total: 0, success: 0, failed: 0, skipped: 0, results: [] as any[] };
                      const rows: any[] = [];
                      let buf = '';
                      let sawSummary = false;
                      const reader = res.body.getReader();
                      const decoder = new TextDecoder();
                      for (;;) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        buf += decoder.decode(value, { stream: true });
                        let nl: number;
                        while ((nl = buf.indexOf('\n')) >= 0) {
                          const line = buf.slice(0, nl).trim();
                          buf = buf.slice(nl + 1);
                          if (!line) continue;
                          let ev: any;
                          try { ev = JSON.parse(line); } catch { continue; }
                          if (ev.type === 'item') {
                            agg.total = ev.total ?? agg.total;
                            if (ev.status === 'success') { agg.success++; rows.push({ key_id: ev.key_id, status: ev.status, already_exists: ev.already_exists }); }
                            else if (ev.status === 'failed') { agg.failed++; rows.push({ key_id: ev.key_id, status: ev.status, error: ev.error }); }
                            else { agg.skipped++; rows.push({ key_id: ev.key_id, status: ev.status, error: ev.error }); }
                            setBatchImportResult({ ...agg, results: [...rows] });
                          } else if (ev.type === 'progress') {
                            agg.total = ev.total ?? agg.total;
                            setBatchImportResult({ ...agg, results: [...rows] });
                          } else if (ev.type === 'summary') {
                            sawSummary = true;
                            agg.total = ev.total ?? agg.total;
                            agg.success = ev.success; agg.failed = ev.failed; agg.skipped = ev.skipped;
                            setBatchImportResult({ ...agg, results: [...rows] });
                          } else if (ev.type === 'error') {
                            setBatchImportError(ev.error || '导入中断');
                          }
                        }
                      }
                      if (!sawSummary) setBatchImportError('导入中断：连接提前结束');
                      refreshOAuthAccounts?.({ syncFormKeys: true });
                    }
                  } catch (err: any) { setBatchImportError(err.message || '请求失败'); }
                  setBatchImportLoading(false);
                }}
                className="bg-primary text-primary-foreground px-3 py-1.5 rounded text-xs font-medium disabled:opacity-50"
              >{batchImportLoading ? '导入中...' : '开始导入'}</button>
            </div>
            {batchImportResult && (
              <div className="space-y-2">
                {batchImportLoading && <p className="text-xs text-muted-foreground">进度：{batchImportResult.results?.length ?? 0} / {batchImportResult.total}</p>}
                <p className="text-xs font-medium">结果：✅ {batchImportResult.success} 成功 {batchImportResult.failed > 0 ? `❌ ${batchImportResult.failed} 失败` : ''} {batchImportResult.skipped > 0 ? `⚠️ ${batchImportResult.skipped} 跳过` : ''}</p>
                <div className="max-h-40 overflow-y-auto text-xs space-y-1">
                  {batchImportResult.results?.map((r: any, i: number) => (
                    <div key={i} className={`flex items-center gap-2 px-2 py-1 rounded ${r.status === 'success' ? 'bg-emerald-500/10' : r.status === 'failed' ? 'bg-red-500/10' : 'bg-amber-500/10'}`}>
                      <span>{r.status === 'success' ? '✅' : r.status === 'failed' ? '❌' : '⚠️'}</span>
                      <span className="font-mono truncate flex-1">{r.key_id}</span>
                      {r.already_exists && <span className="text-amber-600 text-[10px]">已存在</span>}
                      {r.error && <span className="text-red-500 text-[10px] truncate max-w-[200px]">{r.error}</span>}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* 普通 Key 批量粘贴面板 */}
        {batchPasteOpen && !isOAuthEngine && (
          <div className="mt-3 space-y-3 rounded-lg border border-border bg-muted/30 p-3">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-foreground">批量粘贴 API Key</span>
              <button type="button" onClick={() => { setBatchPasteOpen(false); setBatchPasteText(''); }} className="text-muted-foreground hover:text-foreground"><X className="w-4 h-4" /></button>
            </div>
            <textarea
              value={batchPasteText}
              onChange={e => setBatchPasteText(e.target.value)}
              placeholder="每行一个 Key，或选择其他分隔符"
              className="w-full h-28 bg-background border border-border rounded-lg px-3 py-2 text-xs font-mono outline-none text-foreground resize-y"
            />
            <div className="flex items-center gap-3 text-xs flex-wrap">
              <span className="text-muted-foreground">分隔符：</span>
              {[['newline','换行'],['comma','逗号'],['semicolon','分号'],['space','空格'],['custom','自定义']].map(([v,l]) => (
                <label key={v} className="flex items-center gap-1 cursor-pointer">
                  <input type="radio" name="sep" value={v} checked={batchPasteSep===v} onChange={() => setBatchPasteSep(v)} className="w-3 h-3" />{l}
                </label>
              ))}
              {batchPasteSep === 'custom' && (
                <input
                  type="text"
                  value={customSep}
                  onChange={e => setCustomSep(e.target.value)}
                  placeholder="输入分隔符"
                  className="w-16 bg-background border border-border rounded px-1.5 py-0.5 text-xs font-mono outline-none text-foreground"
                />
              )}
            </div>
            {batchPasteText && (() => {
              const sepMap: Record<string,RegExp> = { newline: /\n/, comma: /,/, semicolon: /;/, space: /\s+/ };
              const sep = batchPasteSep === 'custom' && customSep ? new RegExp(customSep.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : (sepMap[batchPasteSep] || /\n/);
              const rawKeys = batchPasteText.split(sep).map(s => s.trim()).filter(Boolean);
              const keys = [...new Set(rawKeys)];
              const existingKeys = new Set(formData.api_keys.map(k => k.key));
              const newKeys = keys.filter(k => !existingKeys.has(k));
              const emptyCount = batchPasteText.split(sep).filter(s => !s.trim()).length;
              const dupCount = rawKeys.length - keys.length;
              const existCount = keys.length - newKeys.length;
              return (
                <div className="space-y-1">
                  <div className="flex items-center justify-between">
                    <div className="text-xs text-muted-foreground space-x-2">
                      <span>解析 <span className="font-mono text-foreground">{rawKeys.length}</span> 条</span>
                      {dupCount > 0 && <span className="text-amber-600">重复 {dupCount}</span>}
                      {emptyCount > 0 && <span className="text-muted-foreground/60">空行 {emptyCount}</span>}
                      {existCount > 0 && <span className="text-amber-600">已存在 {existCount}</span>}
                      <span className="text-emerald-600">有效 <span className="font-mono">{newKeys.length}</span></span>
                    </div>
                  <button
                    type="button"
                    disabled={newKeys.length === 0}
                    onClick={() => {
                      setFormData(prev => prev ? ({
                        ...prev,
                        api_keys: [...prev.api_keys, ...newKeys.map(k => ({ _clientId: createApiKeyClientId(), key: k, disabled: false }))],
                      }) : prev);
                      setBatchPasteOpen(false); setBatchPasteText('');
                    }}
                    className="bg-primary text-primary-foreground px-3 py-1.5 rounded text-xs font-medium disabled:opacity-50"
                  >添加 {newKeys.length} 个</button>
                  </div>
                </div>
              );
            })()}
          </div>
        )}

        {isOAuthEngine && (
          <div className="mt-2 flex justify-end gap-3">
            <button
              type="button"
              onClick={() => refreshOAuthAccounts?.({ syncFormKeys: true })}
              className="text-xs text-blue-600 dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300 flex items-center gap-1"
            >
              <RefreshCw className="w-3 h-3" /> 同步 OAuth 账号
            </button>
            <button
              type="button"
              onClick={exportOAuthCredentials}
              className="text-xs text-amber-600 dark:text-amber-400 hover:text-amber-700 dark:hover:text-amber-300 flex items-center gap-1"
            >
              <Download className="w-3 h-3" /> 导出全部凭证
            </button>
          </div>
        )}
      </section>}

    </div>
  );
  const models = <ChannelModels value={formData} input={modelInput} onInput={setModelInput} fetching={fetchingModels}
    onChange={next => setFormData(prev => prev && ({ ...prev, ...next }))} onFetch={() => openFetchModelsDialog()} />;
  const routing = (
    <div className="ce-routing">
      <div className="ce-fields">
        <label>渠道权重<input type="number" value={formData.preferences.weight ?? ''} onChange={e => updatePreference('weight', e.target.value === '' ? undefined : e.target.valueAsNumber)} /></label>
        {!editingSubChannel && <label>密钥调度策略
          <PlaneSelect label="密钥调度策略" value={formData.preferences.api_key_schedule_algorithm} options={SCHEDULE_ALGORITHMS}
            onChange={value => updatePreference('api_key_schedule_algorithm', value)} />
        </label>}
      </div>
      <PipelineView
        formData={formData} allPlugins={allPlugins} overridesJson={overridesJson} setOverridesJson={setOverridesJson}
        headerEntries={headerEntries} setHeaderEntries={setHeaderEntries} revealRules={revealRules}
        onOpenPluginSheet={() => setShowPluginSheet(true)}
        onConfigValidityChange={setValidInline}
        onProviderConfigChange={(key, value) => setFormData(prev => {
          if (!prev) return prev;
          const preferences = { ...prev.preferences };
          if (value === undefined) delete preferences[key];
          else preferences[key] = value;
          return { ...prev, preferences };
        })}
        onPluginsChange={(plugins) => {
          setFormData(prev => prev && ({ ...prev, preferences: { ...prev.preferences, enabled_plugins: plugins } }));
        }}
        onSystemPromptChange={v => updatePreference('system_prompt', v)}
        keyRules={formData.preferences.key_rules || []} onKeyRulesChange={rules => updatePreference('key_rules', rules)}
        formatJsonOnBlur={formatJsonOnBlur}
      />
      {!editingSubChannel && <ChannelChildren state={state} onEdit={editChild}
        onPlugins={index => { setPluginChild(index); setShowPluginSheet(true); }} />}
    </div>
  );
  const advanced = (
    <div className="ce-advanced" role="group" aria-label="高级设置">
      <section>
        <div className="ce-stream flex gap-3 items-end">
          <div className="flex-1 min-w-0">
            <label className="text-sm font-medium text-foreground mb-1.5 block">代理地址</label>
            <input type="text" value={formData.preferences.proxy || ''} onChange={e => updatePreference('proxy', e.target.value)} placeholder="http://127.0.0.1:7890 或 http://{key}:x@127.0.0.1:10821" className="w-full bg-background border border-border px-3 py-2 rounded-lg text-sm text-foreground" />
          </div>
          {/* 流式模式三段式 switch — 紧凑版 */}
          <div className="shrink-0">
            <label className="text-sm font-medium text-foreground mb-1.5 block">流式</label>
            <div className="flex items-center gap-0.5 bg-muted rounded-lg p-0.5" title={
              (formData.preferences.stream_mode || 'auto') === 'auto'
                ? '跟随客户端请求'
                : formData.preferences.stream_mode === 'force_stream'
                ? '非流式→内部走流式打上游→拼装返回'
                : '流式→内部走非流打上游→拆SSE返回'
            }>
              {[
                { value: 'force_non_stream', label: '非流', tip: '强制非流：流式请求→非流打上游→拆SSE返回' },
                { value: 'auto', label: '自动', tip: '跟随客户端请求' },
                { value: 'force_stream', label: '强流', tip: '强制流：非流请求→流式打上游→拼装返回' },
              ].map(opt => {
                const current = formData.preferences.stream_mode || 'auto';
                const isActive = current === opt.value;
                return (
                  <button
                    key={opt.value}
                    title={opt.tip}
                    onClick={() => updatePreference('stream_mode', opt.value)}
                    className={`px-2.5 py-1.5 rounded-md text-[11px] font-medium transition-all ${
                      isActive
                        ? opt.value === 'force_stream'
                          ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                          : opt.value === 'force_non_stream'
                          ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                          : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                        : 'text-muted-foreground hover:text-foreground hover:bg-muted-foreground/10 border border-transparent'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="ce-setting ce-row">
          <span className="text-sm text-foreground">启用 Tools (函数调用)</span>
          <Switch.Root className="plane-switch" aria-label="启用 Tools (函数调用)" checked={formData.preferences.tools} onCheckedChange={val => updatePreference('tools', val)}>
            <Switch.Thumb />
          </Switch.Root>
        </div>

        {/* 修改原因：渠道级布尔配置开关此前硬编码 engine 白名单，新渠道无法复用。
            修改方式：按渠道注册声明的 preference_toggles 元数据动态渲染，写入 provider.preferences[toggle.key]。
            目的：后端渠道声明开关即自动出现（如 openai-responses/codex 的 WebSocket 传输），无需改前端。 */}
        {(channelTypes.find(c => c.id === formData.engine)?.preference_toggles || []).map(toggle => (
          <div key={toggle.key} className="ce-setting ce-row">
            <span className="text-sm text-foreground shrink-0" title={toggle.tip || ''}>{toggle.label}</span>
            {toggle.type === 'text' ? (
              <input
                type="text"
                value={formData.preferences[toggle.key] ?? ''}
                placeholder={toggle.placeholder || ''}
                onChange={e => updatePreference(toggle.key, e.target.value)}
                className="w-40 shrink-0 rounded-md border border-border bg-background px-2 py-1 text-sm font-mono text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
              />
            ) : (
              <Switch.Root className="plane-switch" aria-label={toggle.label} checked={!!formData.preferences[toggle.key]} onCheckedChange={val => updatePreference(toggle.key, val)}>
                <Switch.Thumb />
              </Switch.Root>
            )}
          </div>
        ))}

        {/* 模型价格（渠道级） */}
        <div className="border-t border-border pt-4">
          <div className="flex items-center justify-between mb-3">
            <label className="text-sm font-medium text-foreground flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5 text-amber-500" /> 模型价格
            </label>
            <button
              onClick={() => {
                const mp = { ...(formData.preferences.model_price || {}) };
                const entries = Object.entries(mp);
                entries.push(['', '']);
                updatePreference('model_price', Object.fromEntries(entries));
              }}
              className="text-xs text-primary hover:text-primary/80 flex items-center gap-1"
            >
              <Plus className="w-3 h-3" /> 添加
            </button>
          </div>
          {Object.keys(formData.preferences.model_price || {}).length > 0 && (
            <div className="space-y-2">
              <div className="grid grid-cols-[minmax(0,1fr)_4rem_4rem_1.5rem] gap-1.5 text-[10px] text-muted-foreground font-medium px-0.5">
                <span>模型名 / 前缀</span>
                <span className="text-center">输入$/M</span>
                <span className="text-center">输出$/M</span>
                <span></span>
              </div>
              {Object.entries(formData.preferences.model_price || {}).map(([prefix, priceStr], idx) => {
                const parts = String(priceStr || '').split(',').map(s => s.trim());
                const inputPrice = parts[0] || '';
                const outputPrice = parts[1] || '';
                // 检查全局是否有同名价格
                const globalEntry = globalModelPrice[prefix];
                return (
                  <div key={idx}>
                    <div className="grid grid-cols-[minmax(0,1fr)_4rem_4rem_1.5rem] gap-1.5 items-center">
                      <input
                        type="text"
                        value={prefix}
                        onChange={e => {
                          const entries = Object.entries(formData.preferences.model_price || {});
                          entries[idx] = [e.target.value, entries[idx][1]];
                          updatePreference('model_price', Object.fromEntries(entries));
                        }}
                        placeholder="gpt-4o / default"
                        className="bg-background border border-border px-2 py-1 rounded text-xs font-mono text-foreground focus:border-primary outline-none"
                      />
                      <input
                        type="text"
                        value={inputPrice}
                        onChange={e => {
                          const entries = Object.entries(formData.preferences.model_price || {});
                          entries[idx] = [prefix, `${e.target.value},${outputPrice}`];
                          updatePreference('model_price', Object.fromEntries(entries));
                        }}
                        placeholder="0.3"
                        className="bg-background border border-border px-1.5 py-1 rounded text-xs font-mono text-center text-foreground focus:border-primary outline-none"
                      />
                      <input
                        type="text"
                        value={outputPrice}
                        onChange={e => {
                          const entries = Object.entries(formData.preferences.model_price || {});
                          entries[idx] = [prefix, `${inputPrice},${e.target.value}`];
                          updatePreference('model_price', Object.fromEntries(entries));
                        }}
                        placeholder="1.0"
                        className="bg-background border border-border px-1.5 py-1 rounded text-xs font-mono text-center text-foreground focus:border-primary outline-none"
                      />
                      <button
                        onClick={() => {
                          const entries = Object.entries(formData.preferences.model_price || {});
                          entries.splice(idx, 1);
                          updatePreference('model_price', entries.length > 0 ? Object.fromEntries(entries) : undefined);
                        }}
                        className="p-0.5 text-muted-foreground hover:text-destructive transition-colors"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {globalEntry && prefix && (
                      <p className="text-[10px] text-amber-500/70 mt-0.5 ml-0.5">覆盖全局: {globalEntry}</p>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {Object.keys(globalModelPrice).length > 0 && Object.keys(formData.preferences.model_price || {}).length === 0 && (
            <div className="text-xs text-muted-foreground bg-muted/50 rounded-lg p-2 mt-2">
              当前使用全局价格配置（{Object.keys(globalModelPrice).length} 条规则）。点击「添加」可为该渠道单独设定价格。
            </div>
          )}
        </div>

        {/* 修改原因：OAuth 渠道余额由后端 OAuthManager 自动查询，不需要用户配置 endpoint、template 或字段映射。
            修改方式：仅普通渠道渲染余额查询配置块，OAuth 渠道完全隐藏这一区域。
            目的：避免用户在 OAuth 引擎下看到无效的普通余额配置项。 */}
        {!isOAuthEngine && <div className="border-t border-border pt-4">
          <div className="flex items-center justify-between mb-3">
            <label className="text-sm font-medium text-foreground flex items-center gap-1.5">
              <Wallet className="w-3.5 h-3.5 text-emerald-500" /> 余额查询
            </label>
            <Switch.Root
              checked={!!formData.preferences.balance}
              onCheckedChange={val => {
                if (val) {
                  updatePreference('balance', { template: 'new-api' });
                } else {
                  // eslint-disable-next-line @typescript-eslint/no-unused-vars
                  const { balance: _, ...rest } = formData.preferences;
                  updateFormData('preferences', rest);
                  setBalanceResults({});
                }
              }}
              className="plane-switch" aria-label="余额查询"
            >
              <Switch.Thumb />
            </Switch.Root>
          </div>
          {formData.preferences.balance && (() => {
            const bal = formData.preferences.balance as Record<string, any>;
            const isCustom = !bal.template;
            return (
              <div className="space-y-3 pl-1">
                <div>
                  <label className="text-xs font-medium text-muted-foreground mb-1 block">模式</label>
                  <PlaneSelect compact label="余额查询模式" value={bal.template || '_custom'}
                    options={[
                      { value: 'new-api', label: 'new-api（/api/usage/token）' },
                      { value: 'openrouter', label: 'OpenRouter' },
                      { value: '_custom', label: '自定义' },
                    ]}
                    onChange={v => {
                      if (v === (bal.template || '_custom')) return;
                      if (v === '_custom') {
                        updatePreference('balance', { endpoint: '', mapping: { total: '', used: '', available: '', value_type: "'amount'" } });
                      } else {
                        updatePreference('balance', { template: v });
                      }
                      setBalanceResults({});
                    }} />
                </div>
                {isCustom && (
                  <>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground mb-1 block">接口地址 (endpoint)</label>
                      <input
                        type="text"
                        value={bal.endpoint || ''}
                        onChange={e => updatePreference('balance', { ...bal, endpoint: e.target.value })}
                        placeholder="/api/usage/token 或 https://example.com/balance"
                        className="w-full bg-background border border-border px-3 py-1.5 rounded-lg text-xs font-mono focus:border-primary outline-none text-foreground"
                      />
                      <p className="text-xs text-muted-foreground mt-1">相对路径拼接到域名下，绝对 URL 直接使用</p>
                    </div>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground mb-1 block">请求方式</label>
                      <PlaneSelect compact label="请求方式" value={bal.method || 'GET'} options={['GET', 'POST']}
                        onChange={method => updatePreference('balance', { ...bal, method })} />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground mb-1 block">值类型</label>
                      <PlaneSelect compact label="值类型"
                        value={bal.mapping?.value_type === "'percent'" ? 'percent' : bal.mapping?.value_type === "'quota'" ? 'quota' : bal.mapping?.value_type === "'plan'" ? 'plan' : 'amount'}
                        options={[
                          { value: 'amount', label: '数额（total / used / available）' },
                          { value: 'percent', label: '百分比（percent）' },
                          { value: 'quota', label: '纯额度（以 100 为基准显示颜色）' },
                          { value: 'plan', label: '套餐（5h / 7d 双环 + 等级）' },
                        ]}
                        onChange={value => updatePreference('balance', {
                          ...bal, mapping: { ...bal.mapping, value_type: `'${value}'` },
                        })} />
                    </div>
                    <div>
                      <label className="text-xs font-medium text-muted-foreground mb-1 block">字段映射（dot notation）</label>
                      <div className="space-y-2">
                        {(bal.mapping?.value_type === "'percent'" ? [
                          { key: 'percent', label: 'percent', placeholder: 'data.remaining_percent' },
                        ] : bal.mapping?.value_type === "'quota'" ? [
                          { key: 'available', label: 'available', placeholder: 'balance_infos.0.total_balance' },
                          { key: 'currency', label: 'currency (可选)', placeholder: 'balance_infos.0.currency' },
                        ] : bal.mapping?.value_type === "'plan'" ? [
                          { key: 'quota_inner', label: '5h 窗口', placeholder: 'eval:limits.0.detail.remaining/limits.0.detail.limit*100' },
                          { key: 'quota_outer', label: '7d 配额', placeholder: 'eval:usage.remaining/usage.limit*100' },
                          { key: 'level', label: '等级 (可选)', placeholder: 'user.membership.level' },
                          { key: 'total', label: 'total (可选)', placeholder: 'usage.limit' },
                          { key: 'used', label: 'used (可选)', placeholder: 'usage.used' },
                        ] : [
                          { key: 'total', label: 'total', placeholder: 'data.totalQuota' },
                          { key: 'used', label: 'used', placeholder: 'data.usedQuota' },
                          { key: 'available', label: 'available', placeholder: 'data.remainQuota' },
                        ]).map(field => (
                          <div key={field.key} className="flex items-center gap-2">
                            <span className="text-[10px] text-muted-foreground w-16 flex-shrink-0 text-right font-mono">{field.label}</span>
                            <input
                              type="text"
                              value={bal.mapping?.[field.key] || ''}
                              onChange={e => updatePreference('balance', { ...bal, mapping: { ...(bal.mapping || {}), [field.key]: e.target.value } })}
                              placeholder={field.placeholder}
                              className="flex-1 bg-background border border-border px-2 py-1 rounded text-xs font-mono focus:border-primary outline-none text-foreground"
                            />
                          </div>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground mt-2">数额模式填 2 个即可，第 3 个自动算</p>
                    </div>
                    {bal.mapping?.value_type === "'percent'" && (
                      <div>
                        <label className="text-xs font-medium text-muted-foreground mb-1 block">百分比乘数</label>
                        <input
                          type="number"
                          value={bal.percent_multiplier ?? ''}
                          onChange={e => updatePreference('balance', { ...bal, percent_multiplier: e.target.value ? Number(e.target.value) : undefined })}
                          placeholder="1（接口返回 0~1 则填 100）"
                          className="w-full bg-background border border-border px-3 py-1.5 rounded-lg text-xs font-mono focus:border-primary outline-none text-foreground"
                        />
                      </div>
                    )}
                  </>
                )}
                {!isCustom && bal.template && (
                  <p className="text-xs text-muted-foreground">使用 <code className="text-foreground">{bal.template}</code> 模板预设。如需微调切换为「自定义」。</p>
                )}
              </div>
            );
          })()}
        </div>}
      </section>
      {/* 7. 超时与心跳 */}
      <section aria-label="渠道超时与心跳">
        <div className="mb-3 flex items-center gap-2 border-b border-border pb-2 text-sm font-semibold text-foreground">
          <Timer className="h-4 w-4 text-muted-foreground" /> 超时与心跳
        </div>
        <TimeoutSettings
          key={timeoutEditorVersion}
          scope="channel"
          preferences={formData.preferences}
          globalPreferences={timeoutGlobalPreferences}
          parentPreferences={editingSubChannel ? timeoutParentPreferences : undefined}
          inheritanceLabel={editingSubChannel ? '沿用主渠道 / 全局' : '沿用全局'}
          defaults={timeoutDefaults}
          modelSuggestions={Array.from(new Set([...formData.models, ...formData.mappings.flatMap(mapping => [mapping.from, mapping.to]), ...getProviderModelNameListForUi()])).filter(model => model && model !== '*')}
          onChange={next => updateFormData('preferences', next)}
          onValidityChange={setTimeoutSettingsValid}
        />
      </section>
    </div>
  );
  const pluginCount = formData.preferences.enabled_plugins?.length || 0;
  return (
    <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 ce-overlay" />
        <Dialog.Content ref={dialog} aria-describedby={undefined} className="channel-editor"
          onOpenAutoFocus={e => { e.preventDefault(); dialog.current?.querySelector<HTMLElement>('.ce-title')?.focus(); }}
          onInteractOutside={e => { if (isOAuthOverlayOpen || state.isFetchModelsOpen || state.keyTestDialogOpen) e.preventDefault(); }}
          onEscapeKeyDown={e => {
            if (isOAuthOverlayOpen) e.preventDefault();
            else if (!showPluginSheet && focusedKeyIdx !== null && (dialog.current?.querySelector('.channel-tabs [aria-current][aria-controls$="-keys"]') ||
              (document.activeElement instanceof Element && document.activeElement.closest('[data-key-scroll]')))) {
              e.preventDefault();
              setFocusedKeyIdx(null);
            }
          }}>
          <ChannelDrawerShape open={showPluginSheet} />
          <div className="channel-editor-main">
            <header className="ce-row ce-header">
              <ProviderLogo name={formData.provider} engine={formData.engine} baseUrl={formData.base_url} />
              <div className="ce-info">
                <Dialog.Title className="ce-title" tabIndex={-1}>{editingSubChannel ? '编辑子渠道' : originalIndex !== null ? '编辑渠道' : '新增渠道'}{name && ` · ${name}`}</Dialog.Title>
                <small>{editingSubChannel ? `主渠道：${formData.provider.split(':')[0]}` : [formData.engine, formData.groups.join('、')].filter(Boolean).join('　/　')}</small>
              </div>
              <button className="ce-mobile-plugins" type="button" aria-label="插件配置" aria-expanded={showPluginSheet} onClick={() => setShowPluginSheet(true)}><Puzzle /><b>{pluginCount}</b></button>
              <button type="button" aria-label="切换主题" onClick={() => setTheme(dark ? 'light' : 'dark')}>{dark ? <Sun /> : <Moon />}</button>
              <Dialog.Close aria-label="关闭编辑面板"><X /></Dialog.Close>
            </header>
            <ChannelPages key={timeoutEditorVersion} ref={pages} initial={initialEditorTab}
              counts={{ keys: editingSubChannel ? undefined : total, models: formData.models.length }}
              blocked={isOAuthOverlayOpen || state.isFetchModelsOpen || state.keyTestDialogOpen || saving}
              panels={{ basic, keys, models, routing, advanced }} />
            <footer className="ce-row ce-footer">
              <Dialog.Close disabled={saving}>取消</Dialog.Close>
              <button type="button" className="ce-save" disabled={saving || !validPlugins} onClick={save}>
                <Check />{saving ? '保存中…' : nested ? '应用并返回' : '保存配置'}
              </button>
            </footer>
          </div>
          {!showPluginSheet && <button type="button" className="channel-plugin-tab" aria-label="插件配置" onClick={() => setShowPluginSheet(true)}>
            <Puzzle /><b>{pluginCount}</b><span>插件</span>
          </button>}
          <InterceptorSheet key={pluginChild ?? 'main'} open={showPluginSheet} onOpenChange={open => { if (!open) closeShelf(); }}
            channelName={pluginTarget ? pluginTarget.remark || pluginTarget.engine : name} allPlugins={allPlugins}
            providerPreferences={prefs} enabledPlugins={plugins} onValidityChange={setValidPlugins} onUpdate={updatePlugins}
            inherited={inheriting} onRestoreInheritance={pluginTarget ? () => updatePlugins({
              enabled_plugins: [], preferences_patch: {}, preferences_delete: [],
            }) : undefined} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
