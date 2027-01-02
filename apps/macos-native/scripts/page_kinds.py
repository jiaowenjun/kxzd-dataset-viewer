"""Build the native reader's small non-text page directory from the locked annotations."""
import argparse
import hashlib
import json
from collections import defaultdict
from pathlib import Path

APP = Path(__file__).resolve().parents[1]
MANIFEST = APP.parent / "dataset-desktop/src/modelscope.json"
OUTPUT = APP / "KangxiDictionary/KangxiDictionary/PageKinds.json"


def directory(root):
    release = json.loads(MANIFEST.read_text())
    groups = defaultdict(list)
    for path, _, expected in release["files"]:
        if "/labels/annotations/" not in path:
            continue
        data = (root / path).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(f"标注与内置下载清单不一致 {path}")
        if b'"page_content"' in data:
            doc = json.loads(data)
            groups[doc["page_content"]["kind"]].append(doc["source"]["source_page"])
    return {kind: sorted(pages) for kind, pages in sorted(groups.items())}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    index = directory(args.dataset)
    if args.check:
        if index != json.loads(OUTPUT.read_text()):
            raise SystemExit("请重新生成 PageKinds.json")
    else:
        OUTPUT.write_text("{\n" + ",\n".join(
            f'  "{k}": {json.dumps(v)}' for k, v in index.items()
        ) + "\n}\n")
    print({k: len(v) for k, v in index.items()})
