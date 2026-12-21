import { get, inspectForm, updateField, visible, type ConfigForm, type Field } from '../lib/pluginConfigForm';
import './GroupedPluginForm.css';

export function GroupedPluginForm({form, raw, disabled, options, onChange}: {
  form: ConfigForm; raw: string; disabled: boolean; options: string; onChange: (text: string) => void;
}) {
  const {data, read, errors, broken} = inspectForm(form, raw, options);
  function set(f: Field, v: unknown) {
    onChange(updateField(form, data, f.path, v));
  }
  function render(f: Field) {
    if (!visible(f, read)) return null;
    const v = read(f.path);
    const label = {'aria-label': f.label};
    const selected = Array.isArray(v) ? v as string[] : [];
    return <div key={f.path} className="pg-field" data-kind={f.kind}>
      <span>{f.label}{get(data, f.path) !== undefined && <>
        <small>已覆盖</small>
        <button type="button" className="pg-reset" aria-label={`恢复${f.label}默认值`}
          onClick={() => {
            if (window.confirm(`清除「${f.label}」的修改，恢复该字段默认值？`)) set(f, get(form.defaults, f.path));
          }}>恢复默认</button>
      </>}</span>
      {f.kind === 'switch' ? <button {...label} type="button" className="plane-switch" role="switch" aria-checked={!!v} onClick={() => set(f,!v)}><span /></button>
        : f.kind === 'select' ? <select {...label} value={String(v)} onChange={e => set(f,e.target.value)}>{f.choices?.map(x => <option key={x} value={x}>{f.labels?.[x] ?? x}</option>)}</select>
        : f.kind === 'multi' ? <div>{f.choices?.map(x => {
          return <label key={x}><input type="checkbox" checked={selected.includes(x)} onChange={e => set(f,e.target.checked ? [...selected,x] : selected.filter(i => i !== x))}/>{f.labels?.[x] ?? x}</label>;
        })}</div>
        : f.kind === 'textarea' ? <textarea {...label} rows={5} spellCheck={false} value={String(v)} onChange={e => set(f,e.target.value)}/>
        : f.kind === 'number' ? <input {...label} type="number" key={String(v)} defaultValue={Number(v)} min={f.min} max={f.max} step={1} onBlur={e => {
          if (e.target.value === '') e.target.value = String(v);
          else if (e.target.valueAsNumber !== v) set(f,e.target.valueAsNumber);
        }}/>
        : <input {...label} value={String(v)} onChange={e => set(f,e.target.value)}/>}
      {f.hint && <p>{f.hint}</p>}
    </div>;
  }
  return <fieldset className="pg-form" disabled={disabled}>
    <div className="pg-bar"><strong>{raw.trim() || options ? '自定义配置' : '原版默认配置'}</strong>
      <button type="button" onClick={() => { if (window.confirm('清除此插件的全部覆盖项和提示词，恢复原版默认？其他渠道设置不会改变。')) onChange(''); }}>恢复原版默认</button></div>
    {options && <p>已合并旧快捷参数，编辑后将统一保存为渠道 JSON。</p>}
    {!broken && form.groups.map(group => <details key={group.title}><summary>{group.title}</summary>{group.fields.map(render)}</details>)}
    {errors.length > 0 && <p role="alert" aria-invalid="true">{errors.join('；')}</p>}
    <details className="pg-json"><summary>高级 JSON · 仅覆盖项</summary>
      <textarea rows={9} aria-label="高级 JSON" aria-invalid={!!errors.length} spellCheck={false}
        value={options && !broken ? JSON.stringify(data,null,2) : raw} placeholder="{}" onChange={e => onChange(e.target.value)}/>
    </details>
  </fieldset>;
}
