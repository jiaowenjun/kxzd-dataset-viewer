.DEFAULT_GOAL := help
VIEWER := apps/dataset-viewer
APP := apps/dataset-desktop

.PHONY: help dev test build app app-dev app-windows check-dataset release-web

help:
	@printf '%s\n' 'make dev          本地浏览（5176）并启动勘误 API（39315）' 'make test         查看器单元测试' \
	  'make build        构建 Web 查看器' 'make app           构建 macOS 桌面 App' \
	  'make app-dev      运行桌面开发版' 'make app-windows   在 Windows 上构建安装包' \
	  'make check-dataset 核对锁定的数据仓库提交与清单摘要' \
	  'make release-web  从锁定数据仓库构建 Web 发布包'

dev:
	@set -eu; \
	export KXZD_CORRECTIONS_BIND="$${KXZD_CORRECTIONS_BIND:-127.0.0.1:39315}"; \
	export KXZD_CORRECTIONS_API="$${KXZD_CORRECTIONS_API:-http://127.0.0.1:39315}"; \
	export KXZD_CORRECTIONS_DATA="$${KXZD_CORRECTIONS_DATA:-$(CURDIR)/var/corrections/corrections.json}"; \
	export CARGO_TARGET_DIR="$${CARGO_TARGET_DIR:-$(CURDIR)/var/corrections-api-target}"; \
	mkdir -p "$$(dirname "$$KXZD_CORRECTIONS_DATA")" "$$CARGO_TARGET_DIR"; \
	cargo run --manifest-path apps/corrections-api/Cargo.toml & \
	api_pid=$$!; \
	stop_corrections_api() { kill "$$api_pid" 2>/dev/null || true; wait "$$api_pid" 2>/dev/null || true; }; \
	trap stop_corrections_api EXIT; \
	trap 'exit 130' INT; \
	trap 'exit 143' TERM; \
	while ! curl --fail --silent --max-time 1 "$$KXZD_CORRECTIONS_API/__app/corrections" >/dev/null; do \
		api_state=$$(ps -p "$$api_pid" -o stat= 2>/dev/null || true); \
		case "$$api_state" in ''|*Z*) wait "$$api_pid" || exit "$$?"; exit 1 ;; esac; \
		sleep 1; \
	done; \
	pnpm --dir $(VIEWER) dev

test:
	pnpm --dir $(VIEWER) test

build:
	pnpm --dir $(VIEWER) build:viewer

app:
	APPLE_SIGNING_IDENTITY="$${APPLE_SIGNING_IDENTITY:--}" pnpm --dir $(APP) tauri build

app-dev:
	pnpm --dir $(APP) tauri dev

app-windows:
	@case "$$(uname -s)" in *MINGW*|*MSYS*|*CYGWIN*) ;; *) echo "Windows 安装包需在 Windows 上构建"; exit 1 ;; esac
	pnpm --dir $(APP) tauri build --bundles nsis

check-dataset:
	node scripts/check-dataset-lock.mjs

release-web:
	@test -n "$(VIEWER_VERSION)" && test -n "$(OUT)" || { echo "请指定 VIEWER_VERSION 和外置 OUT 目录"; exit 1; }
	VIEWER_VERSION=$(VIEWER_VERSION) bash $(VIEWER)/scripts/full/build.sh "$(OUT)"
