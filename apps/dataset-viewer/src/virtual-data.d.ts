declare module 'virtual:kxzd/search-data' {
  export const leaves: readonly (readonly [page: number, text: string])[]
}

declare module 'virtual:kxzd/toc-data' {
  export interface TocNode {
    title: string
    page: number
    children?: TocNode[]
  }
  export const toc: TocNode[]
  export const blank: number[]
}
