/// <reference types="vite/client" />

// vite.config.ts 在构建时注入的查看器版本号和部署日期，推广页页脚使用。
interface ImportMetaEnv {
  readonly VITE_APP_VERSION: string
  readonly VITE_BUILD_DATE: string
}
