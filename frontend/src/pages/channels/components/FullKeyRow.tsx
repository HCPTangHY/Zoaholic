/* eslint-disable @typescript-eslint/no-explicit-any */
import { useLayoutEffect, useRef, type ClipboardEvent, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { ClipboardPaste, LogIn, Play, Trash2, ChevronUp } from 'lucide-react';

import { apiFetch } from '../../../lib/api';
import { pathTabUnion, readRadii, relRect } from '../../../lib/booleanPlane';
import { fmtErr, toastError } from '../../../components/Toast';
import type { ApiKeyObj, BalanceResult, ProviderFormData } from '../types';
import {
  BALANCE_FILL_COLORS,
  buildRowQuota,
  buildRowQuotaSlotData,
  formatCountdown,
  getBalanceColor,
  getBalanceCompactLabel,
  getBalanceLabel,
  getBalancePercent,
  getQuotaPairFromGauges,
  getQuotaRingText,
  hasUiSlot,
} from '../utils';
import { QuotaBorderOverlay } from './QuotaComponents';
import { CoolingKeyRow, KeyLabelOverlay, RackCard, UiSlot } from './KeyComponents';

export interface FullKeyRowProps {
  keyObj: ApiKeyObj;
  idx: number;
  formData: ProviderFormData;
  runtimeKeyStatus: Record<string, { auto_disabled: { key: string; remaining_seconds: number; duration: number; reason: string }[]; cooling: any[] }>;
  localCountdowns: Record<string, Record<string, { remaining: number; duration: number }>>;
  balanceResults: Record<string, BalanceResult>;
  oauthAccounts: Record<string, any>;
  isOAuthEngine: boolean;
  focusedKeyIdx: number | null;
  setFocusedKeyIdx: Dispatch<SetStateAction<number | null>>;
  setFormData: Dispatch<SetStateAction<ProviderFormData | null>>;
  token: string | null;
  refreshKeyStatus: () => Promise<void>;
  updateKey: (idx: number, keyStr: string) => void;
  handleKeyPaste: (event: ClipboardEvent<HTMLInputElement>, idx: number) => void;
  handleOAuthKeyFocus: (idx: number, keyStr: string) => void;
  handleOAuthKeyBlur: (idx: number, newValue: string) => Promise<void>;
  openImportModal: (idx: number) => void;
  startOAuthLogin: (idx: number) => Promise<void>;
  toggleKeyDisabled: (idx: number) => void;
  openKeyTestDialog: (initialIndex?: number | null) => void;
  deleteKey: (idx: number) => Promise<void>;
  showDecorationsWhileFocused?: boolean;
}

export function FullKeyRow({
  keyObj, idx, formData, runtimeKeyStatus, localCountdowns, balanceResults, oauthAccounts,
  isOAuthEngine, focusedKeyIdx, setFocusedKeyIdx, setFormData, token, refreshKeyStatus,
  updateKey, handleKeyPaste, handleOAuthKeyFocus, handleOAuthKeyBlur, openImportModal,
  startOAuthLogin, toggleKeyDisabled, openKeyTestDialog, deleteKey, showDecorationsWhileFocused = false,
}: FullKeyRowProps) {
  const providerName = formData.provider;
  const status = runtimeKeyStatus[providerName];
  const rtEntry = keyObj.disabled ? undefined : status?.auto_disabled?.find(d => d.key === keyObj.key)
    ?? status?.cooling?.find(d => d.key === keyObj.key);
  const countdown = localCountdowns[providerName]?.[keyObj.key];
  const remainSec = rtEntry ? countdown?.remaining ?? rtEntry.remaining_seconds : 0;
  const isPermanent = !!rtEntry && rtEntry.remaining_seconds < 0;
  const isCooling = remainSec > 0;
  const isGrayed = keyObj.disabled || isPermanent;
  const isFocused = focusedKeyIdx === idx;
  const inRack = showDecorationsWhileFocused;
  const showRowDecorations = !isCooling && (!isFocused || inRack);
  const bal = balanceResults[keyObj.key];
  const oauthAccount = oauthAccounts[keyObj.key];
  const rowQuota = buildRowQuota(bal, oauthAccount, isOAuthEngine);
  const rowQuotaPair = getQuotaPairFromGauges(rowQuota.gauges);
  const rowQuotaHasValues = rowQuota.gauges.length > 0;
  const slotData = buildRowQuotaSlotData(bal, oauthAccount, rowQuota);
  const slotPayloadAvailable = Boolean(slotData || oauthAccount || rowQuotaHasValues);
  const slotContext = { account: oauthAccount, keyObj, balance: bal };
  const enabledPlugins = formData.preferences.enabled_plugins || [];
  const hasKeyBorderSlot = hasUiSlot(formData.engine, 'key_border', enabledPlugins);
  const hasKeyBackgroundSlot = hasUiSlot(formData.engine, 'key_background', enabledPlugins);
  const hasQuotaDisplaySlot = hasUiSlot(formData.engine, 'quota_display', enabledPlugins);
  const balPct = bal ? getBalancePercent(bal) : null;
  const balColor = getBalanceColor(balPct);
  const gauge = rowQuota.gauges[0];
  const balanceLabel = (bal && getBalanceLabel(bal)) || (gauge && getQuotaRingText(gauge, gauge.percent ?? null));
  const compactLabel = (bal && getBalanceCompactLabel(bal)) || balanceLabel;
  const quotaTitle = rowQuota.gauges.map(g => `${g.label} ${getQuotaRingText(g, g.percent ?? null)}`).join(' · ');
  const hasTag = Boolean(isPermanent || isCooling || balanceLabel || oauthAccount || (hasQuotaDisplaySlot && slotPayloadAvailable));
  const recordRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<SVGSVGElement>(null);

  // 网格仍含全部卡片。选中行之后插入一个跨整行的编辑区，不改变其他卡片的列位置。
  useLayoutEffect(() => {
    const record = recordRef.current;
    if (!record || !isFocused) return;
    const rack = record.closest<HTMLElement>('.key-rack');
    const card = rack?.querySelector<HTMLElement>('.key-card[data-expanded=true]');
    const shell = shellRef.current;
    if (!rack || !card || !shell) {
      record.scrollIntoView({ block: 'nearest' });
      return;
    }
    const layout = () => {
      if (!rack.clientWidth) return;
      const columns = getComputedStyle(rack).gridTemplateColumns.split(' ').length;
      record.style.gridRow = String(Math.floor(idx / columns) + 2);
      const tab = relRect(card, rack);
      const panel = relRect(record, rack);
      const height = panel.y1 - tab.y0;
      const width = rack.getBoundingClientRect().width;
      shell.style.top = `${tab.y0}px`;
      shell.style.height = `${height}px`;
      shell.setAttribute('viewBox', `0 0 ${width} ${height}`);
      const d = pathTabUnion(width, height, .5, panel.y0 - tab.y0 + .5, tab.x0 + .5, tab.x1 - .5, 0, readRadii(rack));
      shell.querySelector('path')?.setAttribute('d', d);
    };
    layout();
    const observer = new ResizeObserver(layout);
    observer.observe(rack);
    observer.observe(record);
    observer.observe(card);
    const input = record.querySelector<HTMLInputElement>('[data-keyvalue]');
    if (input && record.clientWidth) {
      input.focus({ preventScroll: true });
      record.scrollIntoView({ block: 'nearest' });
    }
    return () => observer.disconnect();
  }, [idx, isFocused, inRack]);

  function collapse() {
    const rack = recordRef.current?.closest('.key-rack');
    setFocusedKeyIdx(null);
    if (rack) requestAnimationFrame(() => rack.querySelector<HTMLButtonElement>(`[data-key-card="${idx}"] .key-select`)?.focus());
  }

  function handleRowKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.nativeEvent.isComposing) return;
    const target = event.target;
    if (event.key === 'Escape' && isFocused) {
      event.preventDefault();
      event.stopPropagation();
      if (target instanceof HTMLElement) target.blur();
      collapse();
      return;
    }
    if (event.key !== 'Enter' || !(target instanceof HTMLInputElement)) return;
    event.preventDefault();
    const next = idx + (event.shiftKey ? -1 : 1);
    const column = target.hasAttribute('data-keylabel') ? 'keylabel' : 'keyvalue';
    const list = target.closest('[data-key-scroll]');
    target.blur();
    if (!formData.api_keys[next] || !list) return;
    setFocusedKeyIdx(next);
    requestAnimationFrame(() => {
      const input = list.querySelector<HTMLInputElement>(`[data-${column}="${next}"]`);
      input?.focus({ preventScroll: true });
      input?.select();
    });
  }

  async function recover() {
    try {
      const res = await apiFetch('/v1/channels/key_status/re_enable', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ provider: providerName, key: keyObj.key }),
      });
      if (!res.ok) return toastError(fmtErr(await res.json().catch(() => ({})), res.status), '恢复密钥失败');
      await refreshKeyStatus();
    } catch (error) {
      toastError(error instanceof Error ? error.message : '网络错误', '恢复密钥失败');
    }
  }

  const row = (
    <div ref={recordRef} className={inRack ? 'key-record key-dock' : 'key-record'}
      id={`${keyObj._clientId}-edit`} data-index={idx} onKeyDown={handleRowKeyDown}
      onBlur={e => {
        if (!inRack && !e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setFocusedKeyIdx(current => current === idx ? null : current);
        }
      }}>
      <div className="key-line" data-status={isGrayed ? 'off' : isCooling ? 'cool' : 'ok'}>
        {isCooling && <CoolingKeyRow remainSec={remainSec} totalDuration={countdown?.duration || rtEntry?.duration || remainSec} />}
        {showRowDecorations && rowQuotaPair && (
          hasKeyBorderSlot
            ? <UiSlot engine={formData.engine} slot="key_border" data={slotData} context={{ ...slotContext, mode: 'row' }} element="div" className="key-edge" enabledPlugins={enabledPlugins} />
            : <QuotaBorderOverlay quotaInner={rowQuotaPair.quota_inner} quotaOuter={rowQuotaPair.quota_outer} label={bal?.level} />
        )}
        {showRowDecorations && slotPayloadAvailable && hasKeyBackgroundSlot && (
          <UiSlot engine={formData.engine} slot="key_background" data={slotData} context={{ ...slotContext, mode: 'row' }} element="div" className="key-fill" enabledPlugins={enabledPlugins} />
        )}
        {!hasKeyBackgroundSlot && !rowQuotaPair && showRowDecorations && balColor && balPct != null && (
          <div className="key-fill" style={{ width: `${Math.max(1, Math.min(100, balPct))}%`, background: BALANCE_FILL_COLORS[balColor] }} />
        )}
        <span className="key-index">{idx + 1}</span>
        <KeyLabelOverlay label={keyObj.label} hasTag={hasTag} isFocused={isFocused}>
          <input type="text" data-keyvalue={idx} value={keyObj.key} readOnly={isCooling}
            autoComplete="off" spellCheck={false} autoCapitalize="off" aria-label={`第 ${idx + 1} 项${isOAuthEngine ? '账号标识' : '密钥'}`}
            onChange={e => updateKey(idx, e.target.value)} onPaste={e => { if (!isCooling) handleKeyPaste(e, idx); }}
            onFocus={() => isOAuthEngine && !isCooling ? handleOAuthKeyFocus(idx, keyObj.key) : setFocusedKeyIdx(idx)}
            onBlur={e => {
              if (!isOAuthEngine || isCooling) return;
              // OAuth 改名处理会同步清空焦点。点击行内按钮或备注时仍保留当前编辑区。
              void handleOAuthKeyBlur(idx, e.currentTarget.value);
              if (inRack || recordRef.current?.contains(e.relatedTarget as Node | null)) setFocusedKeyIdx(idx);
            }}
            placeholder={isOAuthEngine ? '邮箱或标识符' : 'sk-...'} />
        </KeyLabelOverlay>
        {isCooling && <span className="key-timer">{formatCountdown(Math.ceil(remainSec))}</span>}
        {isOAuthEngine && !keyObj.key && (
          <div className="key-oauth-actions">
            <button type="button" onClick={() => openImportModal(idx)} title="粘贴 Refresh Token"><ClipboardPaste />导入</button>
            <button type="button" onClick={() => void startOAuthLogin(idx)} title="浏览器登录"><LogIn />登录</button>
          </div>
        )}
        {isCooling || isPermanent ? (
          <>
            {isPermanent && <span className="key-permanent">永久禁用</span>}
            <button type="button" className="key-recover" onClick={recover} title={rtEntry?.reason || '恢复密钥'}>恢复</button>
          </>
        ) : showRowDecorations && (
          <div className="key-info" title={quotaTitle || balanceLabel || undefined}>
            {hasQuotaDisplaySlot && slotPayloadAvailable ? (
              <UiSlot engine={formData.engine} slot="quota_display" data={slotData} context={{ ...slotContext, mode: 'row' }} enabledPlugins={enabledPlugins} />
            ) : balanceLabel ? (
              <span className="key-balance" data-tone={balColor || getBalanceColor(gauge?.percent ?? null)}>
                <span>{balanceLabel}</span><small>{compactLabel}</small>
              </span>
            ) : isOAuthEngine && oauthAccount && !rowQuotaHasValues ? (
              <span>{oauthAccount.status === 'active' ? '已连接' : oauthAccount.status === 'error' ? '刷新失败' : '冷却中'}</span>
            ) : null}
          </div>
        )}
        <div className="key-actions">
          <button type="button" className="plane-switch plane-switch-small" role="switch" aria-checked={!keyObj.disabled}
            aria-label={`启用第 ${idx + 1} 项`} title={keyObj.disabled ? '启用' : '禁用'} onClick={() => toggleKeyDisabled(idx)}>
            <span />
          </button>
          <button type="button" onClick={() => openKeyTestDialog(idx)} disabled={!keyObj.key.trim()} title="测试此 Key" aria-label={`测试第 ${idx + 1} 项`}><Play /></button>
          <button type="button" onClick={() => void deleteKey(idx)} title="删除密钥" aria-label={`删除第 ${idx + 1} 项`}><Trash2 /></button>
        </div>
      </div>
      {isFocused && (
        <div className="key-note">
          <label>备注
            <input type="text" data-keylabel={idx} value={keyObj.label || ''} placeholder="添加备注" autoComplete="off"
              onChange={e => {
                const label = e.target.value || undefined;
                setFormData(prev => {
                  if (!prev) return prev;
                  const api_keys = [...prev.api_keys];
                  api_keys[idx] = { ...api_keys[idx], label };
                  return { ...prev, api_keys };
                });
              }} />
          </label>
          {inRack && <button type="button" title="收起编辑行" aria-label="收起编辑行" onClick={collapse}><ChevronUp /></button>}
        </div>
      )}
    </div>
  );
  if (!inRack) return row;
  return (
    <>
      <svg className="key-union" aria-hidden="true" ref={shellRef}><path /></svg>
      <RackCard expanded idx={idx} keyObj={keyObj} providerName={providerName} engine={formData.engine}
        enabledPlugins={enabledPlugins} runtimeKeyStatus={runtimeKeyStatus} localCountdowns={localCountdowns}
        balanceResults={balanceResults} oauthAccounts={oauthAccounts} isOAuthEngine={isOAuthEngine}
        onFocus={collapse} onImport={() => openImportModal(idx)} onLogin={() => void startOAuthLogin(idx)} />
      {row}
    </>
  );
}
