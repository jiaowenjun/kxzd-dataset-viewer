/// <reference types="vite/client" />

interface Window {
  __KXZD_DESKTOP__?: boolean
}

// vite.config.ts 在构建时注入的查看器版本号（tauri.conf.json）与数据集版本号（dataset.lock.json），推广页页脚使用。
interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string
  readonly VITE_DATASET_VERSION: string
}
