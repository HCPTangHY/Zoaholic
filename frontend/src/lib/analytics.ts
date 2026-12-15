export interface ChannelRate {
  provider: string;
  total_requests?: number;
  total?: number;
  success_count?: number;
  success_rate: number;
}

// 渠道接口返回比例，Key 汇总返回百分数。统一在进入指标区前转换为百分数。
export function channelSuccessPercent(rows: ChannelRate[], providers: Set<string>) {
  let requests = 0, successes = 0;
  for (const row of rows) {
    if (!providers.has(row.provider)) continue;
    const count = row.total_requests ?? row.total ?? 0;
    requests += count;
    successes += row.success_count ?? Math.round(row.success_rate * count);
  }
  return requests ? successes / requests * 100 : null;
}

export const rateTone = (percent?: number | null) => {
  if (percent == null || percent >= 95) return undefined;
  return percent >= 80 ? 'warn' : 'bad';
};

export const formatTokens = (n: number) => {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(1)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return n.toString();
};

function parseDate(value: string) {
  const normalized = value.replace(' ', 'T');
  return new Date(/([zZ]|[+-]\d{2}:?\d{2})$/.test(normalized) ? normalized : `${normalized}Z`);
}

export function formatDateTime(value?: string | null) {
  if (!value) return '—';
  const parsed = parseDate(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return parsed.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function formatTrendTick(value: string, hours: number) {
  // 日桶按服务端日期显示，避免本地时区把 UTC 零点移到前一天。
  if (hours > 48) {
    const day = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
    if (day) return `${Number(day[2])}/${Number(day[3])}`;
  }
  const parsed = parseDate(value);
  if (Number.isNaN(parsed.getTime())) return value;
  return `${String(parsed.getHours()).padStart(2, '0')}:${String(parsed.getMinutes()).padStart(2, '0')}`;
}
