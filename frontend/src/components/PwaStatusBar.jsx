import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';

const DISMISS_KEY = 'breadcrumbs_pwa_install_dismissed';

function isStandaloneMode() {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches ||
    window.navigator?.standalone === true
  );
}

function isIosSafari() {
  if (typeof window === 'undefined' || !window.navigator) return false;
  const ua = window.navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isSafari = /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS/.test(ua);
  return isIos && isSafari;
}

export default function PwaStatusBar() {
  const [deferredPrompt, setDeferredPrompt] = useState(null);
  const [showIosHint, setShowIosHint] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [offline, setOffline] = useState(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const [waitingWorker, setWaitingWorker] = useState(null);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    try {
      if (window.localStorage?.getItem(DISMISS_KEY) === '1') {
        setDismissed(true);
      }
    } catch {}

    const standalone = isStandaloneMode();
    if (!standalone && isIosSafari()) {
      setShowIosHint(true);
    }

    const onBeforeInstallPrompt = (e) => {
      e.preventDefault();
      if (!isStandaloneMode()) {
        setDeferredPrompt(e);
      }
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setShowIosHint(false);
    };

    const onOnline = () => setOffline(false);
    const onOffline = () => setOffline(true);

    const onSwUpdate = (e) => {
      if (e?.detail?.worker) {
        setWaitingWorker(e.detail.worker);
      }
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    window.addEventListener('breadcrumbs:sw-update', onSwUpdate);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('breadcrumbs:sw-update', onSwUpdate);
    };
  }, []);

  const handleInstall = async () => {
    if (!deferredPrompt) return;
    try {
      deferredPrompt.prompt();
      await deferredPrompt.userChoice;
    } finally {
      setDeferredPrompt(null);
    }
  };

  const handleDismiss = () => {
    setDismissed(true);
    try {
      window.localStorage?.setItem(DISMISS_KEY, '1');
    } catch {}
  };

  const handleApplyUpdate = () => {
    if (!waitingWorker) return;
    let reloaded = false;
    navigator.serviceWorker?.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      window.location.reload();
    });
    waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  };

  const showInstallBanner = !dismissed && (Boolean(deferredPrompt) || showIosHint);

  if (!offline && !waitingWorker && !showInstallBanner) return null;

  return (
    <View style={styles.container} pointerEvents="box-none">
      {offline ? (
        <View style={[styles.banner, styles.offlineBanner]}>
          <Text style={styles.offlineText}>
            You&apos;re offline — check-ins will sync once you reconnect.
          </Text>
        </View>
      ) : null}

      {waitingWorker ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>A new version of Breadcrumbs is ready.</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={handleApplyUpdate}>
            <Text style={styles.primaryBtnText}>Update</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {showInstallBanner && !waitingWorker ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>
            {deferredPrompt
              ? 'Install Breadcrumbs for quick full-screen access.'
              : 'Install on iPhone: tap Share, then "Add to Home Screen".'}
          </Text>
          <View style={styles.actions}>
            {deferredPrompt ? (
              <TouchableOpacity style={styles.primaryBtn} onPress={handleInstall}>
                <Text style={styles.primaryBtnText}>Install</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity style={styles.dismissBtn} onPress={handleDismiss}>
              <Text style={styles.dismissText}>✕</Text>
            </TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'fixed',
    left: 12,
    right: 12,
    bottom: 14,
    zIndex: 9999,
    alignItems: 'center',
    gap: 8,
  },
  banner: {
    width: '100%',
    maxWidth: 460,
    backgroundColor: '#FFFDF7',
    borderRadius: 14,
    borderWidth: 1,
    borderColor: 'rgba(74, 46, 24, 0.16)',
    paddingVertical: 10,
    paddingHorizontal: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    shadowColor: '#4A2E18',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },
  offlineBanner: {
    backgroundColor: '#FEF3C7',
    borderColor: 'rgba(180, 83, 9, 0.25)',
    justifyContent: 'center',
  },
  offlineText: {
    fontSize: 12,
    fontWeight: '600',
    color: '#92400E',
    textAlign: 'center',
  },
  bannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#4A2E18',
    lineHeight: 16,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  primaryBtn: {
    backgroundColor: '#6D4330',
    borderRadius: 9,
    paddingVertical: 6,
    paddingHorizontal: 12,
    cursor: 'pointer',
  },
  primaryBtnText: {
    color: '#FFFDF7',
    fontSize: 12,
    fontWeight: '700',
  },
  dismissBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: '#EAD7B5',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
  },
  dismissText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#4A2E18',
  },
});
