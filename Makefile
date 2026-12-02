SHELL := /bin/bash
GODOT ?= godot
# Nothing make runs writes __pycache__/ beside the Python it imports, addon/checks/ among it.
export PYTHONDONTWRITEBYTECODE := 1
# The downloads every checkout shares. CMakeLists.txt works out the same folder for a build from the presets alone;
# tools/install-emscripten.sh and the debugger test read this variable.
TYPESCRIPT_CACHE_DIR ?= $(if $(XDG_CACHE_HOME),$(XDG_CACHE_HOME),$(HOME)/.cache)/godot-typescript
export TYPESCRIPT_CACHE_DIR

# PLATFORMS: any of macos, linux, android, web; this computer's by default. This computer's library is always built:
# Godot's editor loads it to export anything, the web and Android included.
HOST := $(if $(filter Darwin,$(shell uname -s)),macos,linux)
PLATFORMS ?= $(HOST)
BUILDS = $(strip $(HOST) $(filter-out $(HOST),$(sort $(PLATFORMS))))
CMAKE_BUILDS := build/intermediate/cmake
ADDON := build/addon

# $(call in_platform,<platform>): the web's commands run in Emscripten's environment, set up in the same shell.
in_platform = $(if $(filter web,$(1)),tools/install-emscripten.sh >&2 && EMSDK_QUIET=1 . "$$TYPESCRIPT_CACHE_DIR/emsdk/emsdk_env.sh" > /dev/null &&)

.PHONY: build help install test test-export test-debugger bench test-device debug-device clean

build:
	@for platform in $(PLATFORMS); do \
	  case "$$platform" in \
	    $(HOST)|web) ;; \
	    macos) echo "make: macos is built on a Mac" >&2; exit 1 ;; \
	    linux) echo "make: linux is built on a Linux computer" >&2; exit 1 ;; \
	    android) python3 tools/godot_android_settings.py check ANDROID_NDK_ROOT || exit 1 ;; \
	    *) echo "make: PLATFORMS names $$platform, which is none of macos, linux, android, web" >&2; exit 1 ;; \
	  esac; \
	done
	@$(MAKE) --no-print-directory -s $(foreach platform,$(BUILDS),$(CMAKE_BUILDS)/$(platform)/configured.stamp) >&2
	@set -e; $(foreach platform,$(BUILDS),( $(call in_platform,$(platform)) cmake --build --preset $(platform) && \
	  cmake --install $(CMAKE_BUILDS)/$(platform) --prefix "$(CURDIR)/$(ADDON)" ) >&2;)
	@echo "built $(ADDON)/ ($(BUILDS))"

# Configures a build only when its folder is new or the presets changed; `cmake --build` configures again by itself
# when CMakeLists.txt changes. A stamp, not CMakeCache.txt: CMake leaves an unchanged cache's time alone, and touching
# the cache makes the next `cmake --build` configure again.
$(CMAKE_BUILDS)/%/configured.stamp: CMakePresets.json
	@$(call in_platform,$*) cmake --preset $* >&2
	@touch $@

help:
	@echo "PLATFORMS: any of macos, linux, android, web (this computer's, $(HOST), by default)"
	@echo "make [PLATFORMS=…]           build this computer's library and PLATFORMS' into build/addon/"
	@echo "make install ADDON_DIR=<game>/addons/typescript [PLATFORMS=…]"
	@echo "                             build, then install the files every platform shares and PLATFORMS' into ADDON_DIR,"
	@echo "                             printing each installed path, relative to ADDON_DIR"
	@echo "make test                    the type checks, the tools' tests, the suite, the editor and export checks, the hello game headless"
	@echo "make test-debugger           the debugger, through the adapter Zed and VS Code use, headless"
	@echo "make bench                   BunnyMark and the single operations, GDScript against TypeScript"
	@echo "make clean                   delete build/ (the downloads in $(TYPESCRIPT_CACHE_DIR) stay)"

# Prints only the installed paths on standard output, relative to ADDON_DIR, one per line: a game marks exactly those.
install:
	@[ -n "$(ADDON_DIR)" ] || { echo "make install: name the addon folder, ADDON_DIR=<game>/addons/typescript" >&2; exit 1; }
	@$(MAKE) --no-print-directory build >&2
	@set -e; mkdir -p "$(ADDON_DIR)"; addon="$$(cd "$(ADDON_DIR)" && pwd)"; \
	for build_and_component in $(HOST):common $(foreach platform,$(sort $(PLATFORMS)),$(platform):$(platform)); do \
	  build="$(CMAKE_BUILDS)/$${build_and_component%%:*}"; component="$${build_and_component#*:}"; \
	  cmake --install "$$build" --prefix "$$addon" --component "$$component" >&2; \
	  awk -v prefix="$$addon/" 'index($$0, prefix) == 1 { print substr($$0, length(prefix) + 1) }' \
	    "$$build/install_manifest_$$component.txt"; \
	done

node_modules: package-lock.json
	npm ci --registry https://registry.npmjs.org --no-audit --no-fund
	@touch node_modules

test: node_modules
	node_modules/.bin/tsc -p generator/tsconfig.json
	node_modules/.bin/tsc -p test/tsconfig.json
	python3 -m unittest discover -s tools/tests
	python3 -m unittest discover -s test/export
	GODOT=$(GODOT) test/run.sh

test-debugger: node_modules
	@$(MAKE) --no-print-directory build PLATFORMS=$(HOST)
	GODOT=$(GODOT) test/debugger/run.sh
	@echo "make test-debugger: passed; its checks are above"

# BunnyMark takes DURATION, WARMUP, COUNT, MODES, LANGUAGES, ANIMATIONS, HUD and OUT, and on this computer HEADLESS
# (docs/performance.md, "BunnyMark"). The emulator renders in software: COUNT=500 DURATION=10 proves the path there
# in minutes, where the defaults take twenty.
bench:
	@$(MAKE) --no-print-directory build PLATFORMS=$(HOST)
	GODOT=$(GODOT) test/bunnymark/run.sh
	GODOT=$(GODOT) test/bench/run.sh
	@echo "make bench: BunnyMark's runs and report.md in build/test-results/bunnymark/; the single operations above"

clean:
	rm -rf build
