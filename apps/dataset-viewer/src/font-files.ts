// 武英殿体按需加载。开发服务和部署脚本使用相同的文件清单。
export const traceFonts = [
  ['GujiWuyingdianPlane0', 'guji-wuyingdian-plane0.ttf'],
  ['GujiWuyingdianPlane2', 'guji-wuyingdian-plane2.ttf'],
  ['GujiWuyingdianPlaneF', 'guji-wuyingdian-planef.ttf'],
] as const

export const fontFiles = [
  'guji-large.ttf', 'guji-plane0.ttf', 'guji-plane2.ttf', 'guji-planef.ttf',
  ...traceFonts.map(([, file]) => file),
]
