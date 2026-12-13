import os
import sys
from pathlib import Path

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

import pytest

import utils
from core.config import file_store


def _write_yaml(path: Path, data: dict) -> None:
    """写入测试用 YAML 配置。"""
    # 修改原因：save_api_yaml 的安全保护必须读取磁盘上的旧配置，不能只测内存对象。
    # 修改方式：用项目真实 yaml helper 写入临时 api.yaml。
    # 目的：让测试覆盖生产函数读取现有文件后的判断逻辑。
    with path.open("w", encoding="utf-8") as file:
        utils.yaml.dump(data, file)


def _read_yaml(path: Path) -> dict:
    """读取测试用 YAML 配置。"""
    # 修改原因：断言必须检查文件内容是否被覆盖，而不是只检查函数返回值。
    # 修改方式：从临时 api.yaml 重新读取并解析 YAML。
    # 目的：确认空 providers 写入被阻止时，原文件完整保留。
    with path.open("r", encoding="utf-8") as file:
        return utils.yaml.load(file)


def test_save_api_yaml_refuses_to_overwrite_existing_providers_with_empty_list(tmp_path, monkeypatch):
    """已有渠道时，新配置 providers 为空应拒绝覆盖 api.yaml。"""
    target = tmp_path / "api.yaml"
    existing_config = {
        "providers": [
            {
                "provider": "stable",
                "engine": "openai",
                "api": "sk-test",
                "model": ["gpt-4"],
            }
        ],
        "api_keys": [{"api": "zk-test", "model": ["all"]}],
        "preferences": {},
    }
    _write_yaml(target, existing_config)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))

    with pytest.raises(RuntimeError, match="Blocked unsafe api.yaml overwrite"):
        file_store.save_api_yaml({"providers": [], "api_keys": [], "preferences": {}})

    # 修改原因：手动编辑 YAML 解析异常后，规范化得到的空 providers 不能覆盖原始正确配置，且必须向调用方报错。
    # 修改方式：把 API_YAML_PATH 指向临时文件，调用真实 save_api_yaml 后断言抛错并重新读取磁盘内容。
    # 目的：确保启动或同步配置时不会把已有渠道删光，也不会静默假装保存成功。
    assert _read_yaml(target) == existing_config


def test_save_api_yaml_explicit_rebuild_backs_up_and_overwrites(tmp_path, monkeypatch):
    """初始化显式重建时应先在 config_backups 备份旧配置，再写入新配置且不产生 data/data 嵌套。"""
    data_dir = tmp_path / "data"
    data_dir.mkdir()
    target = data_dir / "api.yaml"
    existing_config = {
        "providers": [{"provider": "legacy", "engine": "openai", "api": "sk-old", "model": ["gpt-4"]}],
        "preferences": {"keep": True},
    }
    _write_yaml(target, existing_config)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))

    rebuilt = {"providers": [], "api_keys": [{"api": "zk-new", "role": "admin", "model": ["all"]}], "preferences": {}}
    backup_path = file_store.save_api_yaml(rebuilt, allow_mass_shrink=True, backup_existing=True)

    assert backup_path is not None
    backup_file = Path(backup_path)
    assert backup_file.parent == data_dir / "config_backups"
    assert not (data_dir / "data").exists()
    assert _read_yaml(backup_file) == existing_config
    assert _read_yaml(target) == rebuilt


def test_save_api_yaml_backup_failure_aborts_before_overwriting(tmp_path, monkeypatch):
    """初始化重建前若备份失败，必须终止写入并保留原 api.yaml。"""
    import shutil

    target = tmp_path / "api.yaml"
    existing_config = {
        "providers": [{"provider": "legacy", "engine": "openai", "api": "sk-old", "model": ["gpt-4"]}],
        "preferences": {},
    }
    _write_yaml(target, existing_config)
    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))
    monkeypatch.setattr(shutil, "copy2", lambda *args, **kwargs: (_ for _ in ()).throw(OSError("disk full")))

    with pytest.raises(RuntimeError, match="Failed to back up existing api.yaml"):
        file_store.save_api_yaml(
            {"providers": [], "api_keys": [{"api": "zk-new", "role": "admin"}], "preferences": {}},
            allow_mass_shrink=True,
            backup_existing=True,
        )

    assert _read_yaml(target) == existing_config


def test_resolve_api_yaml_path_priority(tmp_path, monkeypatch):
    """路径解析优先级：显式 API_YAML_PATH > 根目录已有 api.yaml（含误挂载目录）> data/api.yaml。"""
    monkeypatch.setattr(file_store, "_BASE_DIR", str(tmp_path))
    monkeypatch.delenv("API_YAML_PATH", raising=False)
    monkeypatch.delenv("DATA_DIR", raising=False)

    assert file_store.resolve_api_yaml_path() == str(tmp_path / "data" / "api.yaml")

    # 根目录 api.yaml 若被 Docker 误挂成目录，也应返回该路径以触发明确报错，而不是悄悄忽略挂载
    legacy_dir = tmp_path / "api.yaml"
    legacy_dir.mkdir()
    assert file_store.resolve_api_yaml_path() == str(legacy_dir)
    legacy_dir.rmdir()

    legacy = tmp_path / "api.yaml"
    legacy.write_text("providers: []\n", encoding="utf-8")
    assert file_store.resolve_api_yaml_path() == str(legacy)

    custom = tmp_path / "custom" / "my.yaml"
    monkeypatch.setenv("API_YAML_PATH", str(custom))
    assert file_store.resolve_api_yaml_path() == str(custom)


def test_rolling_backup_prune_never_deletes_init_backups(tmp_path, monkeypatch):
    """日常滚动备份清理只清理常规时间戳备份，不能删除初始化生成的 bak_init_* 备份。"""
    data_dir = tmp_path / "data"
    backup_dir = data_dir / "config_backups"
    backup_dir.mkdir(parents=True)
    target = data_dir / "api.yaml"
    providers = [{"provider": f"p{i}", "engine": "openai", "api": f"sk-{i}", "model": ["gpt-4"]} for i in range(12)]
    cfg = {"providers": providers, "api_keys": [{"api": "zk-admin", "role": "admin"}], "preferences": {}}
    _write_yaml(target, cfg)

    init_bak = backup_dir / "api.yaml.bak_init_20250101_000000"
    init_bak.write_text("providers: []\n", encoding="utf-8")
    for i in range(12):
        (backup_dir / f"api.yaml.bak_20250101_0000{i:02d}").write_text("providers: []\n", encoding="utf-8")

    monkeypatch.delenv("DATA_DIR", raising=False)
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))
    file_store.save_api_yaml(cfg)

    assert init_bak.is_file()
    rolling = [p.name for p in backup_dir.iterdir() if p.name.startswith("api.yaml.bak_202")]
    assert len(rolling) == 10


def test_save_api_yaml_allows_empty_providers_when_existing_file_has_no_providers(tmp_path, monkeypatch):
    """旧文件本来没有渠道时，空 providers 写入不应被安全检查误拦截。"""
    target = tmp_path / "api.yaml"
    _write_yaml(target, {"providers": [], "api_keys": [], "preferences": {"old": True}})
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))

    new_config = {"providers": [], "api_keys": [], "preferences": {"new": True}}
    file_store.save_api_yaml(new_config)

    # 修改原因：安全保护只针对“从有渠道变成零渠道”的异常场景，不能阻止合法空配置保存。
    # 修改方式：用旧 providers 为空的临时文件调用真实保存逻辑。
    # 目的：保持首次初始化或显式清空空配置文件时的兼容性。
    assert _read_yaml(target) == new_config


def test_save_api_yaml_falls_back_to_direct_write_when_parent_dir_is_read_only(tmp_path, monkeypatch):
    """只读根文件系统下单文件挂载 api.yaml 时，mkstemp 返回 EROFS 应回退为直接写入。"""
    import errno
    import tempfile

    target = tmp_path / "api.yaml"
    _write_yaml(target, {"providers": [{"provider": "p1", "api": ["k1"]}], "api_keys": [], "preferences": {}})
    monkeypatch.setattr(file_store, "API_YAML_PATH", str(target))

    def readonly_mkstemp(*args, **kwargs):
        raise OSError(errno.EROFS, "Read-only file system")

    monkeypatch.setattr(tempfile, "mkstemp", readonly_mkstemp)

    updated_config = {"providers": [{"provider": "p1", "api": ["k1", "k2"]}], "api_keys": [], "preferences": {"ok": True}}
    file_store.save_api_yaml(updated_config)

    assert _read_yaml(target) == updated_config
