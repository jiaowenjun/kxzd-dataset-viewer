import { parseChangelog, type ChangelogVersion } from './changelog'
import markdown from '../../../DATASET_CHANGELOG.md?raw'

/** 数据集版本历史，条目格式与应用更新日志相同，由 `parseChangelog` 统一解析。 */
export const DATASET_CHANGELOG_VERSIONS: readonly ChangelogVersion[] = parseChangelog(markdown)
