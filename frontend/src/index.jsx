import React from 'react';
import { AppRegistry } from 'react-native';
import App from './App';
import PwaStatusBar from './components/PwaStatusBar';

function Root() {
  return (
    <>
      <App />
      <PwaStatusBar />
    </>
  );
}

// Register the React Native application
AppRegistry.registerComponent('App', () => Root);

// Run the application on the web root
AppRegistry.runApplication('App', {
  initialProps: {},
  rootTag: document.getElementById('root'),
});

// Register service worker in production builds and notify UI when an update is ready
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        const notifyUpdate = (worker) => {
          if (!worker) return;
          window.dispatchEvent(
            new CustomEvent('breadcrumbs:sw-update', { detail: { worker } })
          );
        };

        if (registration.waiting && navigator.serviceWorker.controller) {
          notifyUpdate(registration.waiting);
        }

        registration.addEventListener('updatefound', () => {
          const installing = registration.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (
              installing.state === 'installed' &&
              navigator.serviceWorker.controller
            ) {
              notifyUpdate(installing);
            }
          });
        });
      })
      .catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
  });
}
