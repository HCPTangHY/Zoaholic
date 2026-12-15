import type { ReactNode } from 'react';

interface Props {
  label: string;
  inherited: boolean;
  hasParent: boolean;
  parentName: string;
  value: unknown;
  onOverride: () => void;
  onInherit: () => void;
  children: ReactNode;
}

const displayValue = (value: unknown): string => {
  if (value === undefined || value === null) return '未设置';
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  if (Array.isArray(value)) return value.map(displayValue).join('、') || '无';
  if (typeof value === 'object') return Object.entries(value).map(([key, item]) => `${key}：${displayValue(item)}`).join('；') || '无';
  return String(value);
};

function InheritedValue({ value, label }: { value: unknown; label: string }) {
  if (value === undefined || value === null) return <span className="text-muted-foreground">上级未设置</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span>{label === '模型权限' || label === '分组' ? '无授权项' : '未配置项目'}</span>;
    return <div className="ke-values">{value.map((item, index) => {
      if (label === '配额规则' && item && typeof item === 'object' && typeof item.limit === 'string') {
        const dimensions = Array.isArray(item.group_by) ? item.group_by.map((key: string) => key === 'model' ? '模型' : key === 'ip' ? 'IP' : key).join(' × ') : '';
        return <span key={index} title={displayValue(item)}>{item.label || item.measure} · {dimensions || '整条密钥'} · {item.limit}</span>;
      }
      return <span key={index}>{displayValue(item)}</span>;
    })}</div>;
  }
  if (typeof value === 'object') return <div className="ke-values">{Object.entries(value).map(([key, item]) => <span key={key}>{key} · {displayValue(item)}</span>)}</div>;
  return <span>{displayValue(value)}</span>;
}

export function InheritedKeyField({ label, inherited, hasParent, parentName, value, onOverride, onInherit, children }: Props) {
  return <div className="ke-field" data-inherited={inherited || undefined}>
    <div className="ke-field-head">
      <strong>{label}</strong>
      {hasParent && <>
        <span title={inherited ? parentName : undefined}>{inherited ? `继承自 ${parentName}` : '独立配置'}</span>
        <button type="button" className="ke-link" onClick={inherited ? onOverride : onInherit}>
          {inherited ? '改为独立配置' : '恢复继承'}
        </button>
      </>}
    </div>
    {inherited ? <div aria-label={`${label}继承值，只读`} className="ke-readonly"><InheritedValue value={value} label={label} /></div> : children}
  </div>;
}
