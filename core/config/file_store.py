"""api.yaml 文件路径和写入工具。"""


# 迁移说明：
# 修改原因：该模块承载业务逻辑，不应继续放在 utils_pkg 这种通用工具包中。
# 修改方式：按照 Scout 的归位方案迁移到 core 对应业务模块，并只调整必要的内部导入路径。
# 目的：让业务代码按领域归属维护，同时保留根 utils.py 和 utils_pkg shim 的旧导入兼容性。
import os

from core.log_config import logger

from .codec import _quote_colon_strings, yaml
from .serialization import _sanitize_config_for_persistence


# 修改原因：实现文件迁移到 core/config 后，__file__ 会指向包目录，默认 api.yaml 路径会错误地落到 core/api.yaml。
# 修改方式：把基础目录从 core/config 提升两级到项目根目录，再按旧规则拼接 api.yaml。
# 目的：保持拆分前默认读取和写入项目根目录 api.yaml 的行为。
_BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def data_dir() -> str:
    """返回运行时可写数据目录，供配置备份等派生文件复用。"""
    configured = (os.getenv("DATA_DIR") or "").strip()
    if configured:
        return os.path.abspath(configured)
    return os.path.abspath(os.path.join(_BASE_DIR, "data"))


def resolve_api_yaml_path() -> str:
    """解析 api.yaml 路径。

    优先级：
    1. 显式 API_YAML_PATH 环境变量；
    2. 项目根目录已存在的 api.yaml（兼容已有部署与单文件挂载）；
    3. 可写数据目录下的 api.yaml（全新部署不需要预先创建文件）。
    """
    explicit = (os.getenv("API_YAML_PATH") or "").strip()
    if explicit:
        return os.path.abspath(explicit)
    legacy_path = os.path.join(_BASE_DIR, "api.yaml")
    if os.path.exists(legacy_path):
        return os.path.abspath(legacy_path)
    return os.path.join(data_dir(), "api.yaml")


API_YAML_PATH = resolve_api_yaml_path()


def _backup_dir(target_path: str) -> str:
    """返回配置备份目录，避免 data/data 嵌套并保持测试临时路径隔离。"""
    configured = (os.getenv("DATA_DIR") or "").strip()
    if configured:
        return os.path.join(os.path.abspath(configured), "config_backups")
    parent = os.path.dirname(os.path.abspath(target_path)) or "."
    if os.path.basename(parent) == "data":
        return os.path.join(parent, "config_backups")
    return os.path.join(parent, "data", "config_backups")


def _unique_backup_path(backup_dir: str, basename: str, tag: str, timestamp: str) -> str:
    base = os.path.join(backup_dir, f"{basename}.bak_{tag}_{timestamp}")
    if not os.path.exists(base):
        return base
    index = 1
    while os.path.exists(f"{base}_{index}"):
        index += 1
    return f"{base}_{index}"


def save_api_yaml(config_data, *, allow_mass_shrink=False, backup_existing=False):
    """将配置持久化到 api.yaml，返回本次初始化备份路径（没有备份时为 None）。

    写入策略：
    1. 优先原子写入（临时文件 + os.replace），避免写入中断导致文件损坏。
    2. 若 os.replace 失败（常见于 Docker 单文件挂载，挂载点不可被 rename 替换，
       报 Errno 16 Device or resource busy），自动回退为直接写入目标文件。
    3. 若目标路径是目录，则直接报错，并提示用户修正挂载方式。

    安全策略：
    1. 普通保存时，如果旧文件有渠道而新配置没有渠道，拒绝写入并抛出错误，
       避免解析异常或误操作把渠道清空（调用方必须显式 allow_mass_shrink=True）。
    2. backup_existing=True 表示调用方明确要重建配置（初始化向导），
       覆盖前先把旧文件复制到 data/config_backups/，保证旧配置可恢复。
    """

    import errno
    import re
    import shutil
    import tempfile
    import time as _time

    # 修改原因：配置持久化清理逻辑已经拆到 config_persistence，文件写入模块不应复制一份清理规则。
    # 修改方式：统一调用 _sanitize_config_for_persistence，再保留本函数原有的安全检查和原子写入。
    # 目的：让 JSON、YAML 导出和 api.yaml 写入使用同一套运行时字段过滤规则。
    processed_data = _sanitize_config_for_persistence(config_data)
    processed_data = _quote_colon_strings(processed_data)

    target_path = os.path.abspath(API_YAML_PATH)
    backup_path = None

    if backup_existing and os.path.isfile(target_path):
        # 修改原因：初始化向导会重建 api.yaml，必须保证旧配置在覆盖前已被保存。
        # 修改方式：写入前复制到 data/config_backups/，失败则终止，不执行覆盖。
        # 目的：初始化仍然简单，但旧配置不会因为一次重建而不可恢复。
        backup_dir = _backup_dir(target_path)
        try:
            os.makedirs(backup_dir, exist_ok=True)
            backup_path = _unique_backup_path(
                backup_dir,
                os.path.basename(target_path),
                "init",
                _time.strftime('%Y%m%d_%H%M%S'),
            )
            shutil.copy2(target_path, backup_path)
            logger.info(f"[save_api_yaml] initialization backup created: {backup_path}")
        except Exception as exc:
            raise RuntimeError(f"Failed to back up existing api.yaml to '{backup_dir}': {exc}") from exc

    if os.path.exists(target_path):
        try:
            with open(target_path, 'r', encoding='utf-8') as f:
                existing_data = yaml.load(f)
            existing_providers = existing_data.get('providers', []) if isinstance(existing_data, dict) else []
            new_providers = processed_data.get('providers', [])
            shrink_allowed = allow_mass_shrink or (
                isinstance(config_data, dict) and bool(config_data.get("_allow_mass_shrink"))
            )
            # 修改原因：shrink 检查覆盖容量不足时，调用方必须拿到失败，而不是被静默忽略。
            # 修改方式：保护命中时抛出 RuntimeError，由上层转成明确的接口错误。
            # 目的：避免配置实际没有写入，调用方却按成功继续更新运行时状态。
            if len(existing_providers) > 0 and len(new_providers) == 0 and not shrink_allowed:
                logger.error(
                    f"[save_api_yaml] BLOCKED: refusing to overwrite {len(existing_providers)} providers with empty list. "
                    f"This usually indicates a config parsing error. Original file preserved."
                )
                raise RuntimeError(
                    f"Blocked unsafe api.yaml overwrite: refusing to clear {len(existing_providers)} providers"
                )
            if len(existing_providers) > 5 and len(new_providers) < len(existing_providers) * 0.5 and not shrink_allowed:
                try:
                    _snap_dir = _backup_dir(target_path)
                    os.makedirs(_snap_dir, exist_ok=True)
                    _snap = _unique_backup_path(_snap_dir, os.path.basename(target_path), "autosave", _time.strftime('%Y%m%d_%H%M%S'))
                    shutil.copy2(target_path, _snap)
                    logger.warning(f"[save_api_yaml] old config snapshotted to {_snap}")
                except Exception as _snap_err:
                    logger.warning(f"[save_api_yaml] snapshot before overwrite failed: {_snap_err}")
                logger.error(
                    f"[save_api_yaml] BLOCKED: refusing to shrink providers from {len(existing_providers)} to {len(new_providers)} without _allow_mass_shrink."
                )
                raise RuntimeError(
                    f"Blocked unsafe api.yaml overwrite: providers dropped from {len(existing_providers)} to {len(new_providers)}"
                )
            # 每次正常保存前在 data/config_backups/ 保留最近 10 份滚动备份（初始化已创建 bak_init 备份时不再重复备份）
            if len(existing_providers) >= 10 and not backup_existing:
                try:
                    _bak_dir = _backup_dir(target_path)
                    os.makedirs(_bak_dir, exist_ok=True)
                    _basename = os.path.basename(target_path)
                    _rolling_snap = os.path.join(_bak_dir, f"{_basename}.bak_{_time.strftime('%Y%m%d_%H%M%S')}")
                    if os.path.exists(_rolling_snap):
                        _idx = 1
                        while os.path.exists(f"{_rolling_snap}_{_idx}"):
                            _idx += 1
                        _rolling_snap = f"{_rolling_snap}_{_idx}"
                    shutil.copy2(target_path, _rolling_snap)
                    # 只清理常规时间戳滚动备份，绝不删掉 bak_init_* 或 bak_autosave_* 备份
                    _rolling_pattern = re.compile(rf"^{re.escape(_basename)}\.bak_\d{{8}}_\d{{6}}(?:_\d+)?$")
                    _all_baks = sorted(
                        [os.path.join(_bak_dir, fn) for fn in os.listdir(_bak_dir) if _rolling_pattern.match(fn)],
                        key=lambda p: os.path.getmtime(p),
                    )
                    for _old_b in _all_baks[:-10]:
                        try:
                            os.remove(_old_b)
                        except OSError:
                            pass
                except Exception as _rb_err:
                    logger.warning(f"[save_api_yaml] rolling backup warning: {_rb_err}")
        except RuntimeError:
            raise
        except Exception as e:
            logger.warning(f"[save_api_yaml] Could not read existing file for safety check: {e}")

    target_dir = os.path.dirname(target_path) or "."
    if not os.path.isdir(target_dir):
        os.makedirs(target_dir, exist_ok=True)

    if os.path.isdir(target_path):
        raise RuntimeError(
            f"Configured api.yaml path '{target_path}' is a directory, not a file. "
            f"This usually happens when Docker bind-mounts a missing host path as a directory. "
            f"For Docker, prefer CONFIG_STORAGE=db with a persistent /home/data volume, "
            f"or mount a directory and set API_YAML_PATH to a file inside it."
        )

    temp_path = None
    try:
        try:
            fd, temp_path = tempfile.mkstemp(prefix=".api.yaml.", suffix=".tmp", dir=target_dir)
        except OSError as e:
            if getattr(e, "errno", None) not in {errno.EROFS, errno.EPERM, errno.EACCES}:
                raise
            logger.warning(
                f"Temporary file creation unavailable in '{target_dir}', falling back to direct write for '{target_path}'. err={e}"
            )
            fd = None

        if fd is not None and temp_path is not None:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                yaml.dump(processed_data, f)
                f.flush()
                os.fsync(f.fileno())

            try:
                os.replace(temp_path, target_path)
                temp_path = None
                return backup_path
            except OSError as e:
                replace_errno = getattr(e, "errno", None)
                if replace_errno not in {errno.EBUSY, errno.EXDEV, errno.EPERM, errno.EACCES, errno.EROFS}:
                    raise

                logger.warning(
                    f"Atomic replace unavailable for '{target_path}', falling back to direct write. "
                    f"This is common with Docker single-file bind mounts. err={e}"
                )

                try:
                    os.unlink(temp_path)
                except OSError:
                    pass
                temp_path = None

        with open(target_path, "w", encoding="utf-8") as f:
            yaml.dump(processed_data, f)
            f.flush()
            os.fsync(f.fileno())
        return backup_path
    except Exception as e:
        if temp_path and os.path.exists(temp_path):
            try:
                os.unlink(temp_path)
            except OSError:
                pass
        raise RuntimeError(f"Failed to save api.yaml to '{target_path}': {e}") from e
