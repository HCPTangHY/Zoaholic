export type PlaneOption = {
  value: string;
  label: string;
  group?: string;
  keywords?: string;
  detail?: string;
  disabled?: boolean;
};

export function filterOptions(options: PlaneOption[], query: string) {
  const needle = query.trim().toLowerCase();
  return !needle ? options : options.filter(item =>
    [item.label, item.value, item.group, item.keywords, item.detail].some(text => text?.toLowerCase().includes(needle)));
}

// 全选和清除只影响可编辑的搜索结果。禁用项和暂时不在配置架构里的历史值都要保留。
export function changeSelection(values: string[], targets: PlaneOption[], add: boolean) {
  const next = new Set(values);
  for (const item of targets) {
    if (item.disabled) continue;
    if (add) next.add(item.value);
    else next.delete(item.value);
  }
  return [...next];
}

export function placeOptions(anchor: Pick<DOMRect, 'left' | 'top' | 'bottom' | 'width'>,
  viewport: { left: number; top: number; width: number; height: number }, minWidth: number, contentHeight: number) {
  const margin = 8;
  const width = Math.min(viewport.width - 2 * margin, Math.max(anchor.width, minWidth));
  const left = Math.max(viewport.left + margin, Math.min(anchor.left, viewport.left + viewport.width - width - margin));
  const above = anchor.top - viewport.top - margin;
  const below = viewport.top + viewport.height - anchor.bottom - margin;
  const height = Math.min(contentHeight, 360);
  const up = below < height && above > below;
  return { width, left, up, available: Math.max(0, Math.min(up ? above : below, 360)) };
}
