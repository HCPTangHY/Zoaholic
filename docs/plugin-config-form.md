# 插件分组配置表单

在插件的 `PLUGIN_INFO.metadata.provider_config` 中可选声明 `form`。以下是一个通用的重试配置示例（仅展示元数据，不注册拦截器）：

```json
{
  "key": "sample_retry",
  "type": "json",
  "title": "重试策略",
  "form": {
    "defaults": {"enabled": true, "policy": {"mode": "auto", "limit": 2}, "note": ""},
    "legacyKeys": ["enabled"],
    "groups": [
      {"title": "策略", "fields": [
        {"path": "enabled", "label": "允许重试", "kind": "switch"},
        {"path": "policy.mode", "label": "模式", "kind": "select", "choices": ["auto", "manual"], "labels": {"auto": "自动", "manual": "手动"}},
        {"path": "policy.limit", "label": "次数", "kind": "number", "min": 0, "max": 5, "when": {"enabled": [true], "policy.mode": ["manual"]}}
      ]},
      {"title": "备注", "fields": [
        {"path": "note", "label": "说明", "kind": "textarea"}
      ]}
    ]
  }
}
```

- `defaults` 列出全部允许的 JSON 字段，插件运行时仍需自行提供同样的默认值、校验配置。未声明 `form` 的插件沿用原编辑器。
- `path` 用点分隔嵌套对象。支持 `switch`、`number`（整数）、`text`、`textarea`、`select` 和 `multi`（字符串数组）。`choices` 是存储值，`labels` 仅控制显示。`hint` 提供提示，`required` 约束可见字段。`when` 的各项需同时匹配，隐藏不删除原值。
- 编辑字段时只写入 `preferences.sample_retry` 的覆盖项；恢复默认清除本插件配置。高级 JSON 与表单共享同一份草稿。
- `legacyKeys` 仅用于迁移简单的顶层 `key=value`（布尔或字符串，逗号分隔，`inherit` 表示继承）。首次有效编辑时合并并清除旧选项。不要用它保存多行文本或含逗号的值。
