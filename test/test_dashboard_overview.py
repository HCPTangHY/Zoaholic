"""数据看板聚合接口 /v1/stats/dashboard 的端到端测试。

同一份数据分别走 SQLAlchemy（aiosqlite）和 D1（SQLAlchemy 编译成 SQLite SQL，再由假 D1 客户端
用 sqlite3 执行）两条路径，断言两边结果一致且数值正确。
"""

import hashlib
import json
import os
import sqlite3
import sys
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import pytest

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), "..")))

from sqlalchemy import create_engine
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

import db
from routes import stats as stats_route

NOW = datetime(2026, 12, 13, 10, 0, 0, tzinfo=timezone.utc)
KEY_A = "sk-aaaaaaaaaaaaaaaa"
KEY_B = "sk-bbbbbbbbbbbbbbbb"


def _rows():
    t = NOW - timedelta(hours=1)
    return [
        # provider, model, api_key, success, prompt, completion, cached, first, total, minutes_after_t
        ("openai", "gpt-a", KEY_A, True, 1000, 200, 400, 0.5, 2.5, 0),
        ("openai", "gpt-a", KEY_A, True, 1000, 300, 0, 1.0, 4.0, 1),
        ("openai:responses", "gpt-b", KEY_B, False, 500, 0, 0, -1, 0.3, 20),
        ("claude", "gpt-b", KEY_B, True, 2000, 100, 1000, 2.0, 3.0, 40),
    ], t


@pytest.fixture
def dashboard_db(tmp_path, monkeypatch):
    path = tmp_path / "dash.db"
    sync_engine = create_engine(f"sqlite:///{path}")
    db.Base.metadata.create_all(sync_engine, tables=[db.RequestStat.__table__, db.ChannelStat.__table__])
    rows, t0 = _rows()
    with sync_engine.begin() as conn:
        for i, (p, m, k, ok, pt, ct, cached, first, total, minutes) in enumerate(rows):
            ts = t0 + timedelta(minutes=minutes)
            conn.execute(db.RequestStat.__table__.insert().values(
                request_id=f"r{i}", endpoint="POST /v1/chat/completions", provider=p, model=m, api_key=k,
                api_key_name="生产" if k == KEY_A else None, success=ok, status_code=200 if ok else 500,
                prompt_tokens=pt, completion_tokens=ct, total_tokens=pt + ct, cached_tokens=cached,
                prompt_price=1.0, completion_price=2.0, first_response_time=first, process_time=total, timestamp=ts,
            ))
            conn.execute(db.ChannelStat.__table__.insert().values(
                request_id=f"r{i}", provider=p, model=m, api_key=k, success=ok, timestamp=ts,
            ))
        # 一次失败的重试尝试，只出现在渠道统计里
        conn.execute(db.ChannelStat.__table__.insert().values(
            request_id="r0", provider="claude", model="gpt-a", api_key=KEY_A, success=False, timestamp=t0,
        ))
    sync_engine.dispose()

    monkeypatch.setattr(stats_route, "DISABLE_DATABASE", False)
    monkeypatch.setattr(db, "d1_client", None)
    return path


class _SqliteD1:
    """把 D1 查询交给本地 sqlite3 执行，验证编译出来的 SQL 能真正跑通。"""

    def __init__(self, path):
        self.conn = sqlite3.connect(path)
        self.conn.row_factory = sqlite3.Row
        self.calls = 0

    async def query_all(self, sql, params=None):
        self.calls += 1
        return [dict(r) for r in self.conn.execute(sql, list(params or [])).fetchall()]


async def _call(**kwargs):
    params = dict(hours=None, start_datetime=(NOW - timedelta(hours=2)).isoformat(), end_datetime=NOW.isoformat(),
                  provider=None, model=None, key=None, tz_offset_minutes=0)
    params.update(kwargs)
    response = await stats_route.get_dashboard_overview(request=None, token="admin", **params)
    return json.loads(response.body)


async def _via_sqlalchemy(path, monkeypatch, **kwargs):
    engine = create_async_engine(f"sqlite+aiosqlite:///{path}")
    maker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)

    @asynccontextmanager
    async def scope():
        async with maker() as session:
            yield session

    monkeypatch.setattr(stats_route, "DB_TYPE", "sqlite")
    monkeypatch.setattr(stats_route, "async_session_scope", scope)
    try:
        return await _call(**kwargs)
    finally:
        await engine.dispose()


async def _via_d1(path, monkeypatch, **kwargs):
    fake = _SqliteD1(path)
    monkeypatch.setattr(stats_route, "DB_TYPE", "d1")
    monkeypatch.setattr(db, "d1_client", fake)
    data = await _call(**kwargs)
    assert fake.calls > 0, "D1 分支应把查询交给 d1_client"
    return data


def _strip_dates(data):
    # sqlite3 原样返回字符串时间，aiosqlite 走 SQLAlchemy 类型处理，最后使用时间的格式可能不同
    for item in data["breakdowns"]["key"]:
        item.pop("last_used", None)
    return data


@pytest.mark.asyncio
async def test_dashboard_overview_aggregates_and_matches_between_backends(dashboard_db, monkeypatch):
    sa = await _via_sqlalchemy(dashboard_db, monkeypatch)
    d1 = await _via_d1(dashboard_db, monkeypatch)
    assert _strip_dates(json.loads(json.dumps(sa))) == _strip_dates(json.loads(json.dumps(d1)))

    s = sa["summary"]
    assert s["requests"] == 4 and s["success"] == 3 and s["failed"] == 1
    assert s["prompt_tokens"] == 4500 and s["completion_tokens"] == 600 and s["cached_tokens"] == 1400
    assert s["cost"] == pytest.approx((4500 * 1 + 600 * 2) / 1e6)
    assert s["avg_ttft"] == pytest.approx((0.5 + 1.0 + 2.0) / 3, abs=1e-4)
    # 速度 = 600 输出 / (2 + 3 + 1) 秒
    assert s["speed"] == pytest.approx(100.0)
    assert s["cache_hit_rate"] == pytest.approx(1400 / 4500, abs=1e-6)
    assert s["p90_ttft"] == pytest.approx(1.0)

    # 2 小时跨度 → 5 分钟一桶
    assert sa["bucket_seconds"] == 300
    assert sum(b["requests"] for b in sa["timeseries"]) == 4
    assert all(b["t"] % sa["bucket_seconds"] == 0 for b in sa["timeseries"])

    providers = {row["provider"]: row for row in sa["breakdowns"]["provider"]}
    assert providers["openai"]["requests"] == 2
    keys = {row["label"]: row for row in sa["breakdowns"]["key"]}
    assert keys["生产"]["requests"] == 2
    assert keys["sk-bbbbb***"]["requests"] == 2
    assert KEY_A not in json.dumps(sa) and KEY_B not in json.dumps(sa)

    health = {row["provider"]: row for row in sa["health"]}
    assert health["claude"]["requests"] == 2 and health["claude"]["success"] == 1
    failures = [row["requests"] - row["success"] for row in sa["health"]]
    assert failures == sorted(failures, reverse=True), "渠道健康应按失败次数降序"
    assert sa["model_timeseries"]["models"][0] in {"gpt-a", "gpt-b"}
    assert sa["endpoints"] == [{"endpoint": "POST /v1/chat/completions", "count": 4}]


@pytest.mark.asyncio
async def test_dashboard_overview_filters_apply_to_whole_page(dashboard_db, monkeypatch):
    key_b = hashlib.sha256(KEY_B.encode()).hexdigest()[:16]
    for runner in (_via_sqlalchemy, _via_d1):
        # 选中主渠道 openai 时包含子渠道 openai:responses
        data = await runner(dashboard_db, monkeypatch, provider="openai")
        assert data["summary"]["requests"] == 3
        assert {row["provider"] for row in data["health"]} == {"openai", "openai:responses"}
        # 筛选项不受筛选影响
        assert set(data["options"]["providers"]) == {"openai", "openai:responses", "claude"}

        data = await runner(dashboard_db, monkeypatch, key=key_b, model="gpt-b")
        assert data["summary"]["requests"] == 2
        assert [row["label"] for row in data["breakdowns"]["key"]] == ["sk-bbbbb***"]

        data = await runner(dashboard_db, monkeypatch, key="0000000000000000")
        assert data["summary"]["requests"] == 0
        assert data["health"] == []
