import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type Ref } from 'react';
import { Link, useLocation } from 'react-router-dom';
import * as Dialog from '@radix-ui/react-dialog';
import * as Tooltip from '@radix-ui/react-tooltip';
import {
  FileText, FolderOpen, Github, GitBranch, Key, Laptop, LayoutDashboard, Loader2, LogOut,
  Menu, Moon, PanelLeftClose, PanelLeftOpen, Puzzle, Server, Settings, Sun, Terminal, TerminalSquare, X,
} from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import { useThemeStore } from '../store/themeStore';
import { pathSidebarNotch, readRadii } from '../lib/booleanPlane';
import './Navigation.css';

const navItems = [
  { id: '/', label: '仪表盘', title: '数据看板', icon: LayoutDashboard },
  { id: '/channels', label: '渠道配置', icon: Server },
  { id: '/playground', label: '测试工坊', icon: Terminal },
  { id: '/plugins', label: '插件管理', icon: Puzzle },
  { id: '/admin', label: '密钥管理', title: 'API 密钥管理', icon: Key },
  { id: '/logs', label: '系统日志', icon: FileText, groupStart: true },
  { id: '/backend-logs', label: '后台日志', icon: TerminalSquare },
  { id: '/workspace', label: '工作区', icon: FolderOpen, groupStart: true },
  { id: '/settings', label: '系统设置', icon: Settings },
];

const themes = [
  { id: 'light', label: '浅色', icon: Sun },
  { id: 'system', label: '跟随系统', icon: Laptop },
  { id: 'dark', label: '深色', icon: Moon },
] as const;

type VersionProps = {
  versionLabel: string;
  checkingUpdate: boolean;
  onCheckUpdate: () => void;
  updateReturnFocus?: Ref<HTMLButtonElement>;
  hasUpdate: boolean;
};

function Hint({ text, children }: { text?: string; children: ReactElement }) {
  if (!text) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>{children}</Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content side="right" sideOffset={12} className="zn-tip">{text}</Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

function ThemeControl({ compact }: { compact: boolean }) {
  const { theme, setTheme } = useThemeStore();
  if (compact) {
    const index = Math.max(0, themes.findIndex(item => item.id === theme));
    const { label, icon: Icon } = themes[index];
    const next = themes[(index + 1) % themes.length];
    const text = `当前主题：${label}，切换为${next.label}`;
    return (
      <Hint text={text}>
        <button className="zn-action" aria-label={text} onClick={() => setTheme(next.id)}><Icon /></button>
      </Hint>
    );
  }
  return (
    <div className="zn-themes" role="group" aria-label="主题选择">
      {themes.map(({ id, label, icon: Icon }) => (
        <button key={id} title={label} aria-label={label} aria-pressed={theme === id} onClick={() => setTheme(id)}>
          <Icon size={16} />
        </button>
      ))}
    </div>
  );
}

function NavFooter({ compact, versionLabel, checkingUpdate, hasUpdate, onCheckUpdate, updateReturnFocus }: VersionProps & { compact: boolean }) {
  const logout = useAuthStore(state => state.logout);
  const versionHint = `${versionLabel} · ${hasUpdate ? '有新版本可用' : '检查更新'}`;
  return (
    <div className="zn-footer">
      <ThemeControl compact={compact} />
      <Hint text={compact ? 'GitHub' : undefined}>
        <a className="zn-action" aria-label="GitHub" href="https://github.com/HCPTangHY/Zoaholic" target="_blank" rel="noopener noreferrer">
          <Github />{!compact && 'GitHub'}
        </a>
      </Hint>
      {versionLabel && (
        <Hint text={versionHint}>
          <button ref={updateReturnFocus} className="zn-action zn-version" aria-label={versionHint} disabled={checkingUpdate} onClick={onCheckUpdate}>
            {checkingUpdate ? <Loader2 className="animate-spin" /> : <GitBranch />}
            {!compact && <span className="truncate">{versionLabel}</span>}
            {hasUpdate && <span className="zn-update" />}
          </button>
        </Hint>
      )}
      <Hint text={compact ? '退出登录' : undefined}>
        <button className="zn-action zn-logout" aria-label="退出登录" onClick={logout}>
          <LogOut />{!compact && '退出登录'}
        </button>
      </Hint>
    </div>
  );
}

function NavContent({ current, compact = false, onNavigate, ...version }: VersionProps & {
  current: string;
  compact?: boolean;
  onNavigate?: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<SVGSVGElement>(null);
  const drawer = !!onNavigate;

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const active = scroller.querySelector<HTMLElement>('[aria-current="page"]');
    active?.scrollIntoView({ block: 'nearest' });
    const rail = railRef.current;
    if (!rail) return; // 覆盖式抽屉不与主区共边。

    const surface = rail.querySelector('.zn-surface');
    const indicator = rail.querySelector('.zn-mark');
    const paint = () => {
      const bounds = rail.getBoundingClientRect();
      const clip = scroller.getBoundingClientRect();
      const row = active?.getBoundingClientRect();
      const radius = readRadii(rail).ctrl;
      const { d, mark } = pathSidebarNotch(
        bounds.width, bounds.height,
        row ? { top: row.top - bounds.top, bottom: row.bottom - bounds.top } : null,
        { top: clip.top - bounds.top, bottom: clip.bottom - bounds.top }, compact ? 8 : 12, radius,
      );
      surface?.setAttribute('d', d);
      indicator?.setAttribute('d', mark);
      indicator?.setAttribute('stroke-linecap', radius ? 'round' : 'butt');
    };
    // 主区独立滚动。仅监听导航自己的滚动和尺寸变化。
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; paint(); });
    };
    paint();
    const observer = new ResizeObserver(paint);
    observer.observe(rail);
    observer.observe(scroller);
    if (active) observer.observe(active);
    scroller.addEventListener('scroll', schedule);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener('scroll', schedule);
      observer.disconnect();
    };
  }, [current, compact]);

  return (
    <Tooltip.Provider delayDuration={250}>
      {!drawer && (
        <svg className="zn-rail" aria-hidden="true" ref={railRef}>
          <path className="zn-surface" />
          <path className="zn-mark" />
        </svg>
      )}
      <div className="zn-scroll" ref={scrollRef}>
        <nav id="app-nav" aria-label="主导航">
          {navItems.map(({ id, label, icon: Icon, groupStart }) => (
            <Hint key={id} text={compact ? label : undefined}>
              <Link
                to={id} aria-label={label} aria-current={current === id ? 'page' : undefined}
                className={`zn-action${groupStart ? ' zn-group' : ''}`} onClick={onNavigate}
              >
                <Icon />{!compact && label}
              </Link>
            </Hint>
          ))}
        </nav>
        <NavFooter {...version} compact={compact} />
      </div>
    </Tooltip.Provider>
  );
}

function MobileNavigation({ current, updateReturnFocus, ...version }: VersionProps & { current: string }) {
  const [open, setOpen] = useState(false);
  const item = navItems.find(entry => entry.id === current);
  const close = () => setOpen(false);
  useEffect(() => {
    window.addEventListener('popstate', close);
    return () => window.removeEventListener('popstate', close);
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <header className="zn-mobile">
        <Dialog.Trigger asChild>
          <button ref={updateReturnFocus} className="zn-icon" aria-label="打开导航"><Menu size={20} /></button>
        </Dialog.Trigger>
        <h1>{item?.title ?? item?.label}</h1>
        <img src="/icons/64.png" alt="Zoaholic" width={24} height={24} />
      </header>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-950/40" />
        <Dialog.Content className="zn-side zn-drawer" aria-describedby={undefined}>
          <Dialog.Title className="sr-only">主导航</Dialog.Title>
          <div className="zn-brand">
            <img src="/icons/64.png" width={32} height={32} alt="" />Zoaholic
            <Dialog.Close className="zn-icon" aria-label="关闭导航"><X size={20} /></Dialog.Close>
          </div>
          <NavContent {...version} current={current} onNavigate={close} onCheckUpdate={() => { close(); version.onCheckUpdate(); }} />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, [query]);
  return matches;
}

export default function Navigation(version: VersionProps) {
  const current = useLocation().pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const desktop = useMedia('(min-width: 768px)');
  const wide = useMedia('(min-width: 1080px)');
  const [folded, setFolded] = useState<boolean | null>(null);
  const compact = folded ?? !wide;
  if (!desktop) return <MobileNavigation {...version} current={current} />;

  const label = compact ? '展开侧栏' : '收起侧栏';
  return (
    <aside className={`zn-side${compact ? ' zn-compact' : ''}`} aria-label="Zoaholic">
      <div className="zn-brand">
        <img src="/icons/64.png" width={32} height={32} alt="" />
        {!compact && 'Zoaholic'}
        <button className="zn-icon" aria-label={label} title={label} aria-expanded={!compact} aria-controls="app-nav" onClick={() => setFolded(!compact)}>
          {compact ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
        </button>
      </div>
      <NavContent {...version} current={current} compact={compact} />
    </aside>
  );
}
