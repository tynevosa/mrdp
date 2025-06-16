import { createStorage } from './base';
import { StorageEnum } from './enums';
import type { Extra, BaseStorage } from './types';

const storage = createStorage<Extra>(
  'extra-storage-key',
  { websocketUrl: 'ws://localhost:8888/ws', mode: '1' },
  {
    storageEnum: StorageEnum.Local,
    liveUpdate: true,
  },
);

// You can extend it with your own methods
export const extraStorage: BaseStorage<Extra> = {
  ...storage,
};
