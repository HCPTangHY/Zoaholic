"""日志搜索与当前 Key 规则提示。D1 查询使用 SQLite 执行同一组断言。"""

import json
import sqlite3
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import db
from routes import stats


class SqliteD1:
    def __init__(self, conn):
        self.conn = conn

    async def query_all(self, sql, params):
        return [dict(row) for row in self.conn.execute(sql, params)]

    async def query_value(self, sql, params, *, column, default):
        return self.conn.execute(sql, params).fetchone()[column]


@pytest.mark.asyncio
@pytest.mark.parametrize('backend', ['sqlite', 'd1'])
async def test_retry_search_and_detail(tmp_path, monkeypatch, backend):
    monkeypatch.setattr(stats, 'DISABLE_DATABASE', False)
    monkeypatch.setattr(stats, 'DB_TYPE', backend)
    path = tmp_path / 'logs.db'
    engine = create_async_engine(f'sqlite+aiosqlite:///{path}')
    monkeypatch.setattr(stats, 'async_session_scope', async_sessionmaker(engine))
    now = datetime.now(timezone.utc)
    target = '渠道_A%!'
    retry_path = json.dumps([
        {'provider': 'first', 'status_code': 429, 'error': 'busy'},
        {'provider': target, 'status_code': 403, 'provider_key_index': 0, 'error': 'denied'},
        {'provider': target, 'status_code': 500, 'provider_key_index': 1, 'error': 'Quota exceeded'},
    ], ensure_ascii=False)
    rows = [
        dict(provider='final', retry_path=retry_path, raw_data_expires_at=now + timedelta(days=1)),
        dict(provider='other', provider_id=target, success=False),
        dict(provider=target, retry_path=retry_path, success=False),
        dict(provider='other', retry_path=json.dumps([{'provider': 'alt', 'error': target}], ensure_ascii=False)),
        dict(provider='expired', retry_path=retry_path, raw_data_expires_at=now - timedelta(days=1)),
        dict(provider='bad', retry_path='[{'),
        dict(provider='other', retry_path='[null, "invalid", {"provider":"渠道xAa!"}]'),
    ]
    async with engine.begin() as conn:
        await conn.run_sync(db.RequestStat.__table__.create)
        for i, row in enumerate(rows, start=1):
            row.setdefault('success', True)
            await conn.execute(db.RequestStat.__table__.insert().values(
                id=i, timestamp=now - timedelta(minutes=i), model='demo', **row))

    d1 = sqlite3.connect(path)
    d1.row_factory = sqlite3.Row
    monkeypatch.setattr(db, 'd1_client', SqliteD1(d1))
    rules = [{'match': {'keyword': 'quota'}, 'duration': 45}, {'match': {'status': 403}, 'duration': -1}]
    providers = [{'provider': target, 'api': ['fixture-key'], 'preferences': {'key_rules': rules}}]
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config={'providers': providers})))

    async def search(provider, page=1, size=20, success=None):
        return await stats.get_logs(request, page=page, page_size=size, provider=provider, model=None,
                                    api_key=None, success=success, start_time=None, end_time=None, token='admin')

    try:
        # 不加筛选也要统计整张表，否则首屏有多条记录，前端却收不到下一页。
        unfiltered = await search(None, size=5)
        assert (unfiltered.total, unfiltered.total_pages) == (len(rows), 2)
        assert [log.id for log in unfiltered.items] == [1, 2, 3, 4, 5]
        last = await search(None, page=2, size=5)
        assert (last.total, last.total_pages) == (len(rows), 2)
        assert [log.id for log in last.items] == [6, 7]

        first = await search('道_a%!', size=2)
        assert (first.total, first.total_pages) == (3, 2)
        assert [log.id for log in first.items] == [1, 2]
        assert first.items[0].provider == 'final' and first.items[0].retry_rule_hints is None
        assert [log.id for log in (await search(target, page=2, size=2)).items] == [3]
        assert [log.id for log in (await search(target, success=True)).items] == [1]
        assert [log.id for log in (await search(target, success=False)).items] == [2, 3]
        assert (await search("' OR 1=1 --")).total == 0
        assert (await search('final')).total == 1
        assert (await search('bad')).total == 1
        assert (await search('expired')).items[0].retry_path is None

        log = await stats.get_log_detail(request, 1, token='admin')
        assert log.retry_path == retry_path
        assert log.model_dump(mode='json')['retry_rule_hints'] == {
            '1': {'reason': 'status=403', 'duration': -1},
            '2': {'reason': 'keyword=quota', 'duration': 45},
        }
        assert 'fixture-key' not in log.model_dump_json()
        rules[1]['duration'] = 20
        updated = await stats.get_log_detail(request, 1, token='admin')
        assert updated.retry_rule_hints[1].duration == 20
        assert updated.retry_path == retry_path
        assert (await stats.get_log_detail(request, 5, token='admin')).retry_rule_hints is None
        assert (await stats.get_log_detail(request, 6, token='admin')).retry_rule_hints == {}
    finally:
        d1.close()
        await engine.dispose()


def test_retry_hints_only_for_applicable_rules():
    channels = [
        {'provider': 'legacy', 'api': ['k'], 'preferences': {'auto_disable_key': {'status_codes': [403]}}},
        {'provider': 'default', 'api': ['k']},
        {'provider': 'byok', 'api': ['*']},
        {'provider': 'remap', 'api': ['k'], 'preferences': {'status_code_overrides': {'403': 502}}},
        {'provider': 'bad', 'api': ['k'], 'preferences': {'auto_disable_key': {'duration': 'invalid'}}},
    ]
    path = [{'provider': channel['provider'], 'status_code': 403} for channel in channels]
    path.extend([{'provider': 'deleted', 'status_code': 403}, None,
                 {'provider': 'default', 'status_code': 403, 'provider_key_index': None},
                 {'provider': 'default', 'status_code': 503}])
    hints = stats._retry_rule_hints(json.dumps(path), channels)
    assert {i: hint.duration for i, hint in hints.items()} == {0: -1, 1: -1, 8: 60}
    assert hints[8].reason == 'default'
