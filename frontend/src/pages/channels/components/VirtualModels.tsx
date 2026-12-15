import { useLayoutEffect, useRef } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Switch from '@radix-ui/react-switch';
import { Check, ChevronDown, ChevronLeft, ChevronUp, GripVertical, Link2, Plus, Server, X } from 'lucide-react';
import { PlaneSelect, type PlaneOption } from '../../../components/PlaneSelect';
import type { UseVirtualModelsResult } from '../hooks/useVirtualModels';
import './VirtualModels.css';

export interface VirtualModelsProps {
  state: UseVirtualModelsResult;
}

export function VirtualModels({ state }: VirtualModelsProps) {
  const {
    virtualDraftName, setVirtualDraftName, virtualDraftEnabled, setVirtualDraftEnabled,
    virtualModelsDirty, setVirtualModelsDirty, virtualAddNodeTypes, setVirtualAddNodeTypes,
    isVirtualModalOpen, setIsVirtualModalOpen, editingVirtualName, virtualEditorChain,
    isVirtualProviderPanelCollapsed, setIsVirtualProviderPanelCollapsed,
    isVirtualMobileProviderPanelOpen, setIsVirtualMobileProviderPanelOpen,
    getProviderModelOptions, getProviderByName, getMatchingProviderCount,
    formatProviderModelOption, describeVirtualChannelNode, handleChainNodeDragStart,
    updateVirtualEditorChainDraft, updateVirtualEditorNode, handleVirtualEditorDrop,
    appendVirtualEditorNodeByType, handleSaveVirtualEditor, swapVirtualEditorNode,
    renderVirtualProviderPanelCollapsedRail, renderVirtualProviderPanelList,
    virtualProviderPanelItems, providerNames,
  } = state;
  const chainRef = useRef<HTMLDivElement>(null);
  const previousChain = useRef<typeof virtualEditorChain | null>(null);
  useLayoutEffect(() => {
    const previous = previousChain.current;
    previousChain.current = isVirtualModalOpen ? virtualEditorChain : null;
    // 只跟随尾部新增的节点，打开已有路由或在中间拖放时保持原位置。
    if (isVirtualModalOpen && previous && virtualEditorChain.length > previous.length &&
        (!previous.length || previous[previous.length - 1] === virtualEditorChain[previous.length - 1])) {
      chainRef.current?.children[virtualEditorChain.length - 1]?.scrollIntoView({ block: 'nearest' });
    }
  }, [isVirtualModalOpen, virtualEditorChain]);

  const name = virtualDraftName.trim() || editingVirtualName;
  const nodeTypeKey = name || '__new_virtual_model__';
  const onOpenChange = (open: boolean) => {
    if (!open && virtualModelsDirty && !window.confirm('放弃对虚拟模型的修改？')) return;
    setIsVirtualModalOpen(open);
    if (!open) setVirtualModelsDirty(false);
  };

  return (
    <Dialog.Root open={isVirtualModalOpen} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40 motion-safe:animate-in motion-safe:fade-in duration-200" />
        <Dialog.Content className="vm-drawer fixed right-0 top-0 z-50 motion-safe:animate-in motion-safe:slide-in-from-right duration-300">
          <header className="vm-header">
            <Link2 size={20} aria-hidden />
            <Dialog.Title className="truncate">{editingVirtualName ? `编辑虚拟模型 · ${editingVirtualName}` : '新建虚拟模型'}</Dialog.Title>
            <Dialog.Description className="sr-only">按顺序尝试各节点。模型节点匹配全部渠道，渠道节点仅匹配所选渠道。</Dialog.Description>
            <Dialog.Close className="vm-icon" aria-label="关闭虚拟模型编辑器"><X size={18} /></Dialog.Close>
          </header>

          <div className="vm-layout" data-collapsed={isVirtualProviderPanelCollapsed}>
            <aside className="vm-sources" aria-label="渠道和模型">
              <div className="vm-mobile-sources">
                <button type="button" className="vm-source-heading" aria-expanded={isVirtualMobileProviderPanelOpen}
                  onClick={() => setIsVirtualMobileProviderPanelOpen(prev => !prev)}>
                  渠道和模型 <span>{virtualProviderPanelItems.length}</span>
                  {isVirtualMobileProviderPanelOpen ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                </button>
                {isVirtualMobileProviderPanelOpen && <div className="vm-source-scroll">{renderVirtualProviderPanelList()}</div>}
              </div>
              <div className="vm-desktop-sources">
                <div className="vm-source-heading">
                  {isVirtualProviderPanelCollapsed ? (
                    <button type="button" className="vm-icon" title="展开渠道面板" aria-expanded={false}
                      onClick={() => setIsVirtualProviderPanelCollapsed(false)}><Server size={16} /></button>
                  ) : (
                    <>
                      <h3>渠道和模型</h3><span>{virtualProviderPanelItems.length}</span>
                      <button type="button" className="vm-icon" title="收起渠道面板" aria-expanded
                        onClick={() => setIsVirtualProviderPanelCollapsed(true)}><ChevronLeft size={16} /></button>
                    </>
                  )}
                </div>
                <div className="vm-source-scroll">
                  {isVirtualProviderPanelCollapsed ? renderVirtualProviderPanelCollapsedRail() : renderVirtualProviderPanelList()}
                </div>
              </div>
            </aside>

            <section className="vm-main" aria-label="虚拟模型路由">
              <label className="vm-field">
                虚拟模型名
                <input type="text" value={virtualDraftName} placeholder="例如 deepseek-chat"
                  onChange={e => { setVirtualDraftName(e.target.value); setVirtualModelsDirty(true); }} />
              </label>
              <div className="vm-chain-heading">
                <h3>路由顺序</h3>
                <Switch.Root className="vm-switch plane-switch" aria-label="启用虚拟模型" checked={virtualDraftEnabled}
                  onCheckedChange={enabled => { setVirtualDraftEnabled(enabled); setVirtualModelsDirty(true); }}>
                  <Switch.Thumb />
                </Switch.Root>
              </div>
              <div className="vm-chain" ref={chainRef} onDragOver={e => e.preventDefault()} onDrop={e => handleVirtualEditorDrop(e)}>
                {virtualEditorChain.length === 0 && <div className="vm-empty">暂无节点</div>}
                {virtualEditorChain.map((node, idx) => {
                  const isChannel = node.type === 'channel';
                  const provider = isChannel ? getProviderByName(node.value) : null;
                  // 路由只存对外名。同名映射沿用首个匹配，其余上游仍可搜索。
                  const modelOptions = new Map<string, PlaneOption>();
                  for (const option of provider ? getProviderModelOptions(provider) : []) {
                    const existing = modelOptions.get(option.displayName);
                    if (existing) {
                      existing.detail = existing.detail ? `${existing.detail}、${option.upstreamName}` : `其他上游：${option.upstreamName}`;
                    } else {
                      modelOptions.set(option.displayName, { value: option.displayName, label: formatProviderModelOption(option) });
                    }
                  }
                  const summary = !node.value ? '' : isChannel
                    ? describeVirtualChannelNode(node, name || '')
                    : `匹配 ${getMatchingProviderCount(node.value)} 个渠道`;
                  return (
                    <div key={`virtual-editor-${idx}-${node.type}`} className="vm-node" role="group" aria-label={`节点 ${idx + 1}`}
                      draggable onDragStart={e => handleChainNodeDragStart(e, '__virtual_editor__', idx)}
                      onDragOver={e => e.preventDefault()}
                      onDrop={e => { e.stopPropagation(); handleVirtualEditorDrop(e, idx); }}>
                      <div className="vm-node-heading">
                        <GripVertical size={16} aria-hidden />
                        <strong>{isChannel ? '渠道' : '模型'}节点 {idx + 1}</strong>
                        <span className="truncate" title={summary}>{summary}</span>
                        <div className="vm-actions">
                          <button type="button" className="vm-icon" onClick={() => swapVirtualEditorNode(idx, -1)}
                            disabled={idx === 0} title="上移节点" aria-label={`上移第 ${idx + 1} 个节点`}>
                            <ChevronUp className="w-4 h-4" />
                          </button>
                          <button type="button" className="vm-icon" onClick={() => swapVirtualEditorNode(idx, 1)}
                            disabled={idx === virtualEditorChain.length - 1} title="下移节点" aria-label={`下移第 ${idx + 1} 个节点`}>
                            <ChevronDown className="w-4 h-4" />
                          </button>
                          <button type="button" className="vm-icon vm-delete" title="删除节点" aria-label={`删除第 ${idx + 1} 个节点`}
                            onClick={() => updateVirtualEditorChainDraft(prev => prev.filter((_, i) => i !== idx))}>
                            <X size={16} />
                          </button>
                        </div>
                      </div>
                      {isChannel ? (
                        <div className="vm-fields">
                          <label className="vm-field">渠道
                            <PlaneSelect label="渠道" searchable value={node.value}
                              onChange={value => updateVirtualEditorNode(idx, { value })}
                              options={[
                                { value: '', label: '选择渠道' },
                                ...(node.value && !providerNames.includes(node.value) ? [node.value] : []),
                                ...providerNames,
                              ]} />
                          </label>
                          <label className="vm-field">模型
                            <PlaneSelect label="模型" searchable value={node.model || ''}
                              onChange={value => updateVirtualEditorNode(idx, { model: value || undefined })}
                              options={[
                                { value: '', label: name ? `使用虚拟模型名：${name}` : '使用虚拟模型名' },
                                ...(node.model && !modelOptions.has(node.model) ? [node.model] : []),
                                ...modelOptions.values(),
                              ]} />
                          </label>
                        </div>
                      ) : (
                        <label className="vm-field">模型名
                          <input type="text" value={node.value} placeholder="例如 deepseek-chat"
                            onChange={e => updateVirtualEditorNode(idx, { value: e.target.value })} />
                        </label>
                      )}
                    </div>
                  );
                })}
                <div className="vm-add">
                  <PlaneSelect label="新增节点类型" value={virtualAddNodeTypes[nodeTypeKey] || 'model'}
                    options={[{ value: 'model', label: '模型节点' }, { value: 'channel', label: '渠道节点' }]}
                    onChange={value => setVirtualAddNodeTypes(prev => ({ ...prev, [nodeTypeKey]: value === 'channel' ? 'channel' : 'model' }))} />
                  <button type="button" onClick={appendVirtualEditorNodeByType}><Plus size={16} /> 添加节点</button>
                </div>
              </div>
            </section>
          </div>

          <footer className="vm-footer">
            <Dialog.Close>取消</Dialog.Close>
            <button type="button" onClick={handleSaveVirtualEditor}><Check size={16} />保存虚拟模型</button>
          </footer>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
