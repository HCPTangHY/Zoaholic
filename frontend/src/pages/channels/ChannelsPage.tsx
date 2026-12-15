import * as Dialog from '@radix-ui/react-dialog';
import { Link2, Plus } from 'lucide-react';
import { ChannelTestDialog } from '../../components/ChannelTestDialog';
import { ApiKeyTestDialog } from '../../components/ApiKeyTestDialog';
import { ChannelAnalyticsSheet } from '../../components/ChannelAnalyticsSheet';
import { useChannelsCore } from './hooks/useChannelsCore';
import { useChannelEditor } from './hooks/useChannelEditor';
import { useVirtualModels } from './hooks/useVirtualModels';
import { ChannelEditor } from './components/ChannelEditor';
import { FetchModelsDialog } from './components/ChannelModels';
import { ProviderList } from './components/ProviderList';
import './components/ProviderList.css';
import { VirtualModels } from './components/VirtualModels';

export default function ChannelsPage() {
  const core = useChannelsCore();
  const channelEditor = useChannelEditor(core);
  const virtualModelsState = useVirtualModels({
    providers: core.providers,
    token: core.token,
    loadedVirtualModels: core.loadedVirtualModels,
    loadedVirtualModelsVersion: core.loadedVirtualModelsVersion,
    filterKeyword: core.filterKeyword,
    filterEngine: core.filterEngine,
    filterGroup: core.filterGroup,
    filterStatus: core.filterStatus,
    availableEngines: core.availableEngines,
    availableGroups: core.availableGroups,
    totalListItemCount: core.totalListItemCount,
    visibleListItemCount: core.visibleListItemCount,
    openTestDialog: channelEditor.openTestDialog,
  });
  const { openVirtualModelModal } = virtualModelsState;
  const {
    formData, openModal, testDialogOpen, setTestDialogOpen, testingProvider,
    analyticsOpen, setAnalyticsOpen, analyticsProvider,
    keyTestDialogOpen, setKeyTestDialogOpen, keyTestInitialIndex, keyTestOverride, setKeyTestOverride,
    buildProviderSnapshotForTest, getProviderModelNameListForUi, disableKeysInForm, toggleKeyDisabled, deleteKey,
    modelDialog, closeModelDialog, confirmFetchModels,
    importModalIdx, setImportModalIdx, importToken, setImportToken, importing, importPlaceholder, doImport,
    oauthManualState, setOauthManualState, manualUrl, setManualUrl, exchanging, doManualExchange,
  } = channelEditor;
  const importingToken = importModalIdx !== null;
  const closeOAuth = () => {
    if (importing || exchanging) return;
    if (importingToken) { setImportModalIdx(null); setImportToken(''); }
    else { setOauthManualState(null); setManualUrl(''); }
  };
  return (
    <div className="channels-page animate-in fade-in duration-300 font-sans">
      <header className="provider-heading">
        <div className="hidden md:block">
          <h1 className="hidden md:block text-2xl sm:text-3xl font-bold tracking-tight text-foreground">渠道配置</h1>
          {!core.loading && <p>{core.totalListItemCount} 个渠道 · {virtualModelsState.virtualProviderEntries.length} 个虚拟模型 · {core.keySummaries.reduce((sum, keys) => sum + keys.available, 0)} 个可用密钥</p>}
        </div>
        <div className="provider-create">
          <button type="button" onClick={() => openVirtualModelModal()}><Link2 />新建虚拟模型</button>
          <button type="button" onClick={() => openModal()}><Plus />添加渠道</button>
        </div>
      </header>

      <ProviderList
        providers={core.providers}
        token={core.token}
        refreshProviders={core.refreshProviders}
        loading={core.loading}
        totalListItemCount={virtualModelsState.totalListItemCount}
        visibleListItemCount={core.filterHealth ? core.visibleListItemCount : virtualModelsState.visibleListItemCount}
        statusCounts={core.statusCounts}
        providerOrder={core.providerOrder}
        setProviderOrder={core.setProviderOrder}
        filterHealth={core.filterHealth}
        setFilterHealth={core.setFilterHealth}
        filterKeyword={core.filterKeyword}
        setFilterKeyword={value => {
          core.setFilterKeyword(value);
          core.setExpandedInactiveGroups(new Set());
          virtualModelsState.setIsVirtualRoutesAccordionOpen(Boolean(value.trim()));
        }}
        filterEngine={core.filterEngine}
        setFilterEngine={core.setFilterEngine}
        filterGroup={core.filterGroup}
        setFilterGroup={core.setFilterGroup}
        filterStatus={core.filterStatus}
        setFilterStatus={core.setFilterStatus}
        availableEngines={virtualModelsState.availableEngines}
        availableGroups={virtualModelsState.availableGroups}
        hasActiveFilters={core.hasActiveFilters}
        segments={core.segments}
        expandedInactiveGroups={core.expandedInactiveGroups}
        toggleInactiveGroup={core.toggleInactiveGroup}
        keySummaries={core.keySummaries}
        getMatchedModels={core.getMatchedModels}
        getProviderAnalyticsName={core.getProviderAnalyticsName}
        setAnalyticsProvider={channelEditor.setAnalyticsProvider}
        setAnalyticsOpen={channelEditor.setAnalyticsOpen}
        openTestDialog={channelEditor.openTestDialog}
        handleToggleProvider={channelEditor.handleToggleProvider}
        handleCopyProvider={channelEditor.handleCopyProvider}
        openModal={channelEditor.openModal}
        handleDeleteProvider={channelEditor.handleDeleteProvider}
        handleUpdateWeight={channelEditor.handleUpdateWeight}
        buildSubChannelProvider={channelEditor.buildSubChannelProvider}
        handleToggleSubChannel={channelEditor.handleToggleSubChannel}
        openSubChannelEdit={channelEditor.openSubChannelEdit}
        handleDeleteSubChannel={channelEditor.handleDeleteSubChannel}
        renderMobileVirtualRoutesAccordion={virtualModelsState.renderMobileVirtualRoutesAccordion}
        renderDesktopVirtualRoutesAccordionRows={virtualModelsState.renderDesktopVirtualRoutesAccordionRows}
      />

      <VirtualModels state={virtualModelsState} />

      <ChannelEditor state={channelEditor} />

      {modelDialog && <FetchModelsDialog {...modelDialog} onClose={closeModelDialog} onConfirm={confirmFetchModels} />}

      {formData && (
        <ApiKeyTestDialog
          open={keyTestDialogOpen}
          onOpenChange={(v) => { setKeyTestDialogOpen(v); if (!v) setKeyTestOverride(null); }}
          title={keyTestOverride?.title || `测试 API Keys: ${formData.provider || '未命名渠道'}`}
          engine={keyTestOverride?.engine || formData.engine || 'openai'}
          base_url={keyTestOverride?.base_url || formData.base_url || ''}
          provider_snapshot={buildProviderSnapshotForTest()}
          apiKeys={formData.api_keys}
          availableModels={keyTestOverride?.models || getProviderModelNameListForUi()}
          initialKeyIndex={keyTestInitialIndex}
          onDisableKeys={disableKeysInForm}
          onToggleKeyDisabled={toggleKeyDisabled}
          onDeleteKey={(idx) => void deleteKey(idx)}
        />
      )}

      <ChannelTestDialog
        open={testDialogOpen}
        onOpenChange={setTestDialogOpen}
        provider={testingProvider}
      />

      <ChannelAnalyticsSheet
        open={analyticsOpen}
        onOpenChange={setAnalyticsOpen}
        providerName={analyticsProvider}
      />

      {/* OAuth 与抽屉共用 Radix 的焦点管理，打开时不重建当前页签。 */}
      <Dialog.Root open={importingToken || oauthManualState !== null} onOpenChange={open => { if (!open) closeOAuth(); }}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/50" />
          <Dialog.Content className="fixed left-1/2 top-1/2 z-[101] -translate-x-1/2 -translate-y-1/2 w-[440px] max-w-[90vw] max-h-[90dvh] overflow-auto bg-background border border-border rounded-xl p-6 space-y-4">
            <Dialog.Title className="text-sm font-semibold">{importingToken ? '导入 Refresh Token' : '完成 OAuth 登录'}</Dialog.Title>
            <Dialog.Description className="text-xs text-muted-foreground">
              {importingToken ? '请在下方粘贴 refresh_token。' : '请在弹出的窗口中完成登录，然后粘贴授权码或完整回调 URL。'}
            </Dialog.Description>
            {importingToken ? (
              <textarea aria-label="Refresh Token" value={importToken} onChange={e => setImportToken(e.target.value)}
                placeholder={importPlaceholder} spellCheck={false}
                className="w-full bg-muted border border-border rounded-lg p-3 text-sm font-mono outline-none focus:border-primary min-h-[80px] resize-none" />
            ) : (
              <input type="text" aria-label="授权码或完整回调 URL" value={manualUrl} onChange={e => setManualUrl(e.target.value)}
                placeholder="粘贴 Authentication Code 或完整回调 URL" autoComplete="off" spellCheck={false}
                className="w-full bg-muted border border-border rounded-lg p-3 text-sm font-mono outline-none focus:border-primary" />
            )}
            <div className="flex justify-end gap-2">
              <Dialog.Close disabled={importing || exchanging} className="text-sm px-3 py-1.5 rounded border border-border hover:bg-muted">取消</Dialog.Close>
              <button onClick={importingToken ? doImport : doManualExchange}
                disabled={importing || exchanging || !(importingToken ? importToken : manualUrl).trim()}
                className="text-sm px-3 py-1.5 rounded bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50">
                {importingToken ? (importing ? '导入中…' : '导入') : (exchanging ? '验证中…' : '完成登录')}
              </button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}