import '@src/Popup.css';
import { useStorage, withErrorBoundary, withSuspense } from '@extension/shared';
import { exampleThemeStorage, extraStorage } from '@extension/storage';
import { useCallback, useState } from 'react';

const notificationOptions = {
  type: 'basic',
  iconUrl: chrome.runtime.getURL('icon-34.png'),
  title: 'Injecting content script error',
  message: 'You cannot inject script here!',
} as const;

const Popup = () => {
  const theme = useStorage(exampleThemeStorage);
  const extra = useStorage(extraStorage);
  const isLight = theme === 'light';
  const [ws, setWs] = useState(extra.websocketUrl);

  const removeContentScript = useCallback(async () => {
    const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });

    if (tab.url!.startsWith('about:') || tab.url!.startsWith('chrome:')) {
      chrome.notifications.create('inject-error', notificationOptions);
      return;
    }

    // First, remove any existing content scripts by executing a cleanup script
    await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => {
        // Remove any existing script tags that might have been injected
        const existingScripts = document.querySelectorAll('script[src*="content-runtime"]');
        existingScripts.forEach(script => script.remove());
        
        // Remove any existing elements with specific identifiers from our content script
        const existingElements = document.querySelectorAll('#mrdp-extension-main') as NodeListOf<HTMLElement>;
        existingElements.forEach(element => element.remove());
        
        // Clean up any global variables or event listeners that might have been set
        const windowWithExtension = window as any;
        if (windowWithExtension.mrdpExtension) {
          // Clean up any resources, event listeners, etc.
          if (windowWithExtension.mrdpExtension.cleanup) {
            windowWithExtension.mrdpExtension.cleanup();
          }
          delete windowWithExtension.mrdpExtension;
        }
      }
    });
  }, []);

  const injectContentScript = useCallback(async () => {
    if (ws === '') return;
    extraStorage.set({
      ...extra,
      websocketUrl: ws,
    });
    const [tab] = await chrome.tabs.query({ currentWindow: true, active: true });

    if (tab.url!.startsWith('about:') || tab.url!.startsWith('chrome:')) {
      chrome.notifications.create('inject-error', notificationOptions);
      return;
    }

    try {
      await removeContentScript();

      // Then inject the new content script
      await chrome.scripting.executeScript({
        target: { tabId: tab.id! },
        files: ['/content-runtime/index.iife.js'],
      });
    } catch (err: unknown) {
      // Handling errors related to other paths
      if (err instanceof Error && err.message.includes('Cannot access a chrome:// URL')) {
        chrome.notifications.create('inject-error', notificationOptions);
      } else {
        console.error('Error injecting content script:', err);
      }
    }
  }, [ws, extra]);

  return (
    <div className={`App ${isLight ? 'bg-slate-50' : 'bg-gray-800'}`}>
      <header className={`App-header ${isLight ? 'text-gray-900' : 'text-gray-100'}`}>
        <input
          type="checkbox"
          defaultChecked={extra.mode === '1'}
          onChange={e => extraStorage.set({ ...extra, mode: e.target.checked ? '1' : '2' })}
        />
        <input
          type="text"
          placeholder="websocket"
          className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5"
          onChange={e => setWs(e.target.value)}
          value={ws}
          required
        />
        <button
          className={
            'font-bold mt-4 py-1 px-4 rounded shadow hover:scale-105 ' +
            (isLight ? 'bg-blue-200 text-black' : 'bg-gray-700 text-white')
          }
          onClick={injectContentScript}>
          ✅
        </button>
      </header>
    </div>
  );
};

export default withErrorBoundary(withSuspense(Popup, <div> Loading ... </div>), <div> Error Occur </div>);
