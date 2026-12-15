import { useState, useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router-dom';
import { Loader2, ArrowUpCircle, Download, ExternalLink, Copy } from 'lucide-react';
import { useAuthStore } from '../store/authStore';
import Navigation from './Navigation';
import { apiFetch } from '../lib/api';
import { toastSuccess, toastError } from './Toast';
import * as Dialog from '@radix-ui/react-dialog';

export default function Layout() {
  const token = useAuthStore(state => state.token);
  const { pathname } = useLocation();

  // Version & Update
  const [currentVersion, setCurrentVersion] = useState('');
  const [deployType, setDeployType] = useState('');
  const [gitInfo, setGitInfo] = useState<{commit?: string}>({});
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updating, setUpdating] = useState(false);
  const [showUpdateDialog, setShowUpdateDialog] = useState(false);
  const updateReturnFocus = useRef<HTMLButtonElement>(null);
  const [hasUpdate, setHasUpdate] = useState(false);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [updateInfo, setUpdateInfo] = useState<any>(null);

  // 检查是否被用户跳过或延后
  const isUpdateDismissed = (latestVersion: string): boolean => {
    const skipped = localStorage.getItem('zoaholic_skip_version');
    if (skipped === latestVersion) return true;
    const snoozeUntil = localStorage.getItem('zoaholic_snooze_until');
    if (snoozeUntil && Date.now() < parseInt(snoozeUntil, 10)) return true;
    return false;
  };

  // 页面加载：拉版本 + 静默检查更新
  useEffect(() => {
    if (!token) return;
    (async () => {
      try {
        // 拉版本
        const vRes = await apiFetch('/v1/system/version', { headers: { Authorization: `Bearer ${token}` } });
        if (vRes.ok) {
          const data = await vRes.json();
          setCurrentVersion(data.version || '');
          setDeployType(data.deploy_type || '');
          setGitInfo(data.git || {});
        }
        // 静默检查更新
        const uRes = await apiFetch('/v1/system/check-update', { headers: { Authorization: `Bearer ${token}` } });
        if (uRes.ok) {
          const data = await uRes.json();
          setUpdateInfo(data);
          const latestVer = data.latest_release?.version || data.latest_pypi?.version || data.latest_docker?.version || '';
          setHasUpdate(data.has_update && !isUpdateDismissed(latestVer));
        }
      } catch {
        // 自动检查失败不打断用户操作，手动检查时再提示错误。
      }
    })();
  }, [token]);

  const handleSkipVersion = () => {
    const ver = updateInfo?.latest_release?.version || updateInfo?.latest_pypi?.version || '';
    if (ver) localStorage.setItem('zoaholic_skip_version', ver);
    setHasUpdate(false);
    setShowUpdateDialog(false);
    toastSuccess('已跳过此版本');
  };

  const handleSnooze = () => {
    localStorage.setItem('zoaholic_snooze_until', String(Date.now() + 24 * 60 * 60 * 1000));
    setHasUpdate(false);
    setShowUpdateDialog(false);
    toastSuccess('24 小时内不再提醒');
  };

  const handleCheckUpdate = async () => {
    if (!token) return;
    if (updateInfo?.has_update) {
      // 手动点击时无视 dismiss，直接弹
      setShowUpdateDialog(true);
      return;
    }
    setCheckingUpdate(true);
    try {
      const res = await apiFetch('/v1/system/check-update', { headers: { Authorization: `Bearer ${token}` } });
      if (res.ok) {
        const data = await res.json();
        setUpdateInfo(data);
        setHasUpdate(data.has_update || false);
        if (data.has_update) {
          setShowUpdateDialog(true);
        } else {
          toastSuccess('已是最新版本');
        }
      } else {
        toastError(await res.text(), '检查更新失败');
      }
    } catch (err) {
      toastError(err, '检查更新失败');
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handlePerformUpdate = async () => {
    if (!token) return;
    setUpdating(true);
    try {
      const res = await apiFetch('/v1/system/update', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      });
      if (res.ok) {
        const data = await res.json();
        toastSuccess(`更新到 v${data.new_version}，服务即将重启...`);
        setShowUpdateDialog(false);
        setTimeout(() => window.location.reload(), 5000);
      } else {
        toastError(await res.text(), '更新失败');
      }
    } catch (err) {
      toastError(err, '更新失败');
    } finally {
      setUpdating(false);
    }
  };

  const versionLabel = currentVersion
    ? `v${currentVersion}${deployType === 'git' && gitInfo.commit ? ` (${gitInfo.commit})` : deployType === 'docker' ? ' (docker)' : deployType === 'pip' ? ' (pip)' : ''}`
    : '';

  return (
    <div className="flex flex-col md:flex-row h-screen supports-[height:100dvh]:h-dvh bg-void text-foreground font-sans">
      <Navigation
        versionLabel={versionLabel} checkingUpdate={checkingUpdate}
        onCheckUpdate={handleCheckUpdate} hasUpdate={hasUpdate} updateReturnFocus={updateReturnFocus}
      />
      {/* 保留 main 作为各页面的滚动容器，切换路由时重置滚动位置，折叠导航时保持不变。 */}
      <main key={pathname} className="flex-1 min-h-0 min-w-0 overflow-auto px-4 pb-4 pt-1 md:p-8">
        <div className={`${pathname === '/' || pathname === '/playground' ? 'max-w-[1520px]' : 'max-w-6xl'} mx-auto h-full`}>
          <Outlet />
        </div>
      </main>

      {/* Update Dialog */}
      <Dialog.Root open={showUpdateDialog} onOpenChange={setShowUpdateDialog}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 bg-black/50 z-[60]" />
          <Dialog.Content
            aria-describedby={undefined}
            onCloseAutoFocus={event => {
              // 手机端版本按钮随抽屉卸载，焦点应返回仍可操作的菜单入口。
              event.preventDefault();
              updateReturnFocus.current?.focus();
            }}
            className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[480px] max-w-[95vw] bg-background border border-border rounded-xl shadow-2xl z-[61] p-6"
          >
            <Dialog.Title className="text-lg font-bold text-foreground flex items-center gap-2 mb-4">
              <ArrowUpCircle className="w-5 h-5 text-blue-500" /> 发现新版本
            </Dialog.Title>

            {updateInfo && (
              <div className="space-y-3 mb-6">
                <div className="flex items-center justify-between bg-muted p-3 rounded-lg border border-border">
                  <div>
                    <span className="text-sm text-muted-foreground">当前版本</span>
                    <div className="font-mono text-foreground">v{updateInfo.current_version || currentVersion}</div>
                    <span className="text-xs text-muted-foreground">{updateInfo.deploy_type}</span>
                  </div>
                  <div className="text-muted-foreground">→</div>
                  <div className="text-right">
                    <span className="text-sm text-muted-foreground">最新版本</span>
                    <div className="font-mono text-blue-500 font-bold">
                      {updateInfo.latest_release?.tag || updateInfo.latest_pypi?.version || updateInfo.latest_docker?.tag || '—'}
                    </div>
                  </div>
                </div>

                {updateInfo.latest_release?.body && (
                  <div className="text-sm text-muted-foreground bg-muted/50 p-3 rounded-lg border border-border max-h-40 overflow-y-auto whitespace-pre-wrap">
                    {updateInfo.latest_release.body}
                  </div>
                )}

                {updateInfo.pending_count > 0 && (
                  <div className="text-sm">
                    <span className="text-muted-foreground">待拉取 </span>
                    <span className="text-foreground font-medium">{updateInfo.pending_count} 个 commit</span>
                    <div className="mt-1.5 bg-muted p-2 rounded-lg border border-border max-h-28 overflow-y-auto font-mono text-xs text-muted-foreground">
                      {updateInfo.pending_commits?.map((c: string, i: number) => <div key={i}>{c}</div>)}
                    </div>
                  </div>
                )}

                {updateInfo.update_instructions?.type === 'docker' && !updateInfo.update_instructions.can_auto_update && (
                  <div className="text-sm">
                    <span className="text-amber-500 font-medium">⚠ 容器未挂载 docker.sock，需手动更新：</span>
                    <div className="mt-1.5 bg-muted p-2 rounded-lg border border-border font-mono text-xs text-foreground">
                      {updateInfo.update_instructions.commands?.map((c: string, i: number) => <div key={i}>$ {c}</div>)}
                    </div>
                  </div>
                )}

                {(updateInfo.latest_release?.html_url || updateInfo.latest_pypi?.html_url) && (
                  <a
                    href={updateInfo.latest_release?.html_url || updateInfo.latest_pypi?.html_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                  >
                    <ExternalLink className="w-3 h-3" />
                    {updateInfo.deploy_type === 'pip' ? '在 PyPI 查看' : '在 GitHub 查看'}
                  </a>
                )}
              </div>
            )}

            <div className="flex items-center gap-2">
              <button onClick={handleSkipVersion} className="px-3 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">跳过此版本</button>
              <button onClick={handleSnooze} className="px-3 py-2 text-xs text-muted-foreground hover:text-foreground transition-colors">24h 后提醒</button>
              <div className="flex-1" />
              <Dialog.Close className="px-4 py-2 text-sm font-medium text-foreground bg-muted hover:bg-muted/80 rounded-lg">取消</Dialog.Close>
              {updateInfo?.update_instructions?.type === 'docker' && !updateInfo.update_instructions.can_auto_update ? (
                <button
                  onClick={() => {
                    const cmds = updateInfo.update_instructions?.commands?.join('\n') || '';
                    navigator.clipboard.writeText(cmds).then(() => toastSuccess('命令已复制到剪贴板'));
                  }}
                  className="px-4 py-2 text-sm font-medium text-white bg-amber-600 hover:bg-amber-500 rounded-lg flex items-center gap-2"
                >
                  <Copy className="w-4 h-4" /> 复制更新命令
                </button>
              ) : (
                <button
                  onClick={handlePerformUpdate}
                  disabled={updating}
                  className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg flex items-center gap-2 disabled:opacity-50"
                >
                  {updating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
                  {updating ? '更新中...' : '立即更新'}
                </button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}
