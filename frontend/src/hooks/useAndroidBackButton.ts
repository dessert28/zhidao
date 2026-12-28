import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Capacitor } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';

/**
 * Android 物理返回键：能退历史就退历史，否则回首页，首页再按退出应用。
 * 非原生环境（Web 预览）不注册监听。
 */
export function useAndroidBackButton(): void {
  const navigate = useNavigate();
  const { pathname } = useLocation();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;

    let removed = false;
    let handle: PluginListenerHandle | null = null;

    void App.addListener('backButton', ({ canGoBack }) => {
      if (canGoBack) {
        window.history.back();
      } else if (pathname !== '/') {
        navigate('/', { replace: true });
      } else {
        void App.exitApp();
      }
    }).then((resolved) => {
      if (removed) {
        void resolved.remove();
      } else {
        handle = resolved;
      }
    });

    return () => {
      removed = true;
      if (handle) {
        void handle.remove();
        handle = null;
      }
    };
  }, [navigate, pathname]);
}
