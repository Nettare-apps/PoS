import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { openDeviceStore, StorageNotices } from './storage/idb';
import { MemoryKV, type KV } from './storage/kv';
import './app.css';

const notices = new StorageNotices();
const root = createRoot(document.getElementById('root')!);

// the device's saved data is read once, before the app starts; whatever
// happens to storage, the app still opens and says what it could not do
const opened: Promise<KV> = openDeviceStore({ onError: notices.report }).catch(() => {
  notices.report('This device cannot save data. Changes will not survive a reload.');
  return new MemoryKV();
});

void opened.then((kv) => {
  // ask the browser not to clear this site's data on its own (no prompt on iPad/iPhone)
  try {
    void navigator.storage?.persist?.().catch(() => {});
  } catch {
    /* not supported: nothing to ask */
  }
  root.render(
    <StrictMode>
      <App kv={kv} notices={notices} />
    </StrictMode>,
  );
});
