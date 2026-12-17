SHELL := /bin/bash
STELLAR_BUILD := node_modules/.bin/stellar-build
GODOT_VERSION := 4.7.2
# godot-cpp's build rules run Python inside stellar-build's shared source cache, where __pycache__/ must not be
# written. CMake's set(ENV{...}) only affects configure, not build rules, so export the variable here.
export PYTHONDONTWRITEBYTECODE := 1
# The downloads every checkout shares. CMakeLists.txt works out the same folder for a build from the presets alone;
# tools/install-emscripten.sh and the debugger test read this variable.
TYPESCRIPT_CACHE_DIR ?= $(if $(XDG_CACHE_HOME),$(XDG_CACHE_HOME),$(HOME)/.cache)/godot-typescript
export TYPESCRIPT_CACHE_DIR
# Playwright's Firefox and WebKit, which the web's tests run in (test/web/run_browser.mjs), go among those downloads.
PLAYWRIGHT_BROWSERS_PATH := $(TYPESCRIPT_CACHE_DIR)/playwright
export PLAYWRIGHT_BROWSERS_PATH

# PLATFORMS: any of macos, linux, android, web; this computer's by default. This computer's library is always built:
# Godot's editor loads it to export anything, the web and Android included.
HOST := $(if $(filter Darwin,$(shell uname -s)),macos,linux)
PLATFORMS ?= $(HOST)
BUILDS = $(strip $(HOST) $(filter-out $(HOST),$(sort $(PLATFORMS))))
CMAKE_BUILDS := build/intermediate/cmake
TEMPLATES_macos := macos.zip
TEMPLATES_linux := linux_release.x86_64
# test/web/run.sh also tests refused exports (threads on, extensions off); Godot checks for the template before our
# export plugin runs, so all three templates must be installed.
TEMPLATES_web := web_dlink_nothreads_release.zip web_dlink_release.zip web_nothreads_release.zip
TEMPLATES_android := android_debug.apk
MACOS_FLOOR = $(shell sed -n 's/^ *set.CMAKE_OSX_DEPLOYMENT_TARGET "\([0-9.]*\)".*/\1/p' CMakeLists.txt)
# Ubuntu 22.04's glibc, matching CI's linux-x64 build runner.
GLIBC_FLOOR := 2.35
NATIVE_TESTS = $(CMAKE_BUILDS)/$(HOST)/typescript-native-tests
ADDON := build/addon
HELLO_ADDON := examples/hello/addons/typescript

# On a device: DEVICE=usb (the default), emulator, or a serial number.
DEVICE ?= usb
RUN ?= suite
SCENE ?= res://debugger/demo.tscn
ANDROID_RUNNER = $(with_godot) node test/android/run-on-android-command.ts --device $(DEVICE)

# Resolves GODOT inside the recipe because node_modules may not exist when make parses this file.
# Assigning before && aborts on a godot-path failure instead of running the command with an empty GODOT.
with_godot = godot="$$($(MAKE) --no-print-directory -s godot-path)" && GODOT="$$godot"

# $(call in_platform,<platform>): the web's commands run in Emscripten's environment, set up in the same shell.
in_platform = $(if $(filter web,$(1)),tools/install-emscripten.sh >&2 && EMSDK_QUIET=1 . "$$TYPESCRIPT_CACHE_DIR/emsdk/emsdk_env.sh" > /dev/null &&)

.PHONY: build configure help install godot-path export-templates check-libraries test test-export test-debugger \
  bench test-device debug-device clean

build: node_modules
	@for platform in $(PLATFORMS); do \
	  case "$$platform" in \
	    $(HOST)|web) ;; \
	    macos) echo "make: macos is built on a Mac" >&2; exit 1 ;; \
	    linux) echo "make: linux is built on a Linux computer" >&2; exit 1 ;; \
	    android) node tools/android-environment-command.ts check ANDROID_NDK_ROOT || exit 1 ;; \
	    *) echo "make: PLATFORMS names $$platform, which is none of macos, linux, android, web" >&2; exit 1 ;; \
	  esac; \
	done
	@$(MAKE) --no-print-directory -s configure
	@set -e; $(foreach platform,$(BUILDS),( $(call in_platform,$(platform)) cmake --build --preset $(platform) && \
	  cmake --install $(CMAKE_BUILDS)/$(platform) --prefix "$(CURDIR)/$(ADDON)" ) >&2;)
	@echo "built $(ADDON)/ ($(BUILDS))"

configure: node_modules
	@$(MAKE) --no-print-directory -s $(foreach platform,$(BUILDS),$(CMAKE_BUILDS)/$(platform)/configured.stamp) >&2

# Configures a build only when its folder is new or the presets changed; `cmake --build` configures again by itself
# when CMakeLists.txt changes. A stamp, not CMakeCache.txt: CMake leaves an unchanged cache's time alone, and touching
# the cache makes the next `cmake --build` configure again.
$(CMAKE_BUILDS)/%/configured.stamp: CMakePresets.json | node_modules
	@$(call in_platform,$*) cmake --preset $* >&2
	@touch $@

help:
	@echo "PLATFORMS: any of macos, linux, android, web (this computer's, $(HOST), by default)"
	@echo "make [PLATFORMS=…]           build this computer's library and PLATFORMS' into build/addon/"
	@echo "make install ADDON_DIR=<game>/addons/typescript [PLATFORMS=…]"
	@echo "                             build, then install the files every platform shares and PLATFORMS' into ADDON_DIR,"
	@echo "                             printing each installed path, relative to ADDON_DIR"
	@echo "make configure [PLATFORMS=…]  configure this computer's build and PLATFORMS' without building them"
	@echo "make -s godot-path           print the Godot every target runs: GODOT, else pinned-files.json's editor,"
	@echo "                             fetched; either way it fails unless that Godot reports $(GODOT_VERSION)"
	@echo "make export-templates [PLATFORMS=…]  install PLATFORMS' pinned export templates where Godot finds them"
	@echo "make check-libraries DIR=<folder>  check the libraries in <folder>/bin/: the macOS one needs at most"
	@echo "                             macOS $(MACOS_FLOOR), the Linux one glibc $(GLIBC_FLOOR), and each exports"
	@echo "                             only typescript.gdextension's entry symbol"
	@echo "make test                    the type checks, the tools' and host tests, the suite, the editor and export checks, the hello game headless"
	@echo "make test-export [PLATFORMS=…]  export the test project and the hello game and run them (android: the hello game's and the test project's APKs, checked)"
	@echo "make test-debugger           the debugger, through the adapter Zed and VS Code use, headless"
	@echo "make bench                   BunnyMark and the single operations, GDScript against TypeScript"
	@echo "make test-device [RUN=suite|bench|debugger] [DEVICE=usb|emulator|<serial>]  on an Android device"
	@echo "make debug-device [SCENE=…] [DEVICE=…]  a scene on the device, waiting for a debugger on port 9229"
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

# Redirect stdout to stderr so targets depending on node_modules (such as make install) keep clean stdout.
node_modules: package-lock.json
	npm ci --registry https://registry.npmjs.org --no-audit --no-fund >&2
	@touch node_modules

# stellar-build godot version reads GODOT when set, otherwise fetches pinned-files.json's host editor, and verifies $(GODOT_VERSION).
godot-path: node_modules
	@$(STELLAR_BUILD) godot version --version $(GODOT_VERSION)

export-templates: node_modules
	$(STELLAR_BUILD) godot export-templates install --version $(GODOT_VERSION)-stable \
	  --only $(foreach platform,$(PLATFORMS),$(TEMPLATES_$(platform)))

# --max-other-exports 0 counts non-C++-runtime symbols beyond entry_symbol; weak and unique standard-library symbols still pass.
check-libraries: node_modules
	@[ -n "$(DIR)" ] || { echo "make check-libraries: name the folder bin/ is in, DIR=<folder>" >&2; exit 1; }
	@[ -n "$(MACOS_FLOOR)" ] || \
	  { echo "make check-libraries: CMakeLists.txt sets no CMAKE_OSX_DEPLOYMENT_TARGET" >&2; exit 1; }
	@set -e; shopt -s nullglob; libraries=("$(DIR)"/bin/*.dylib "$(DIR)"/bin/*.so); \
	[ $${#libraries[@]} -gt 0 ] || { echo "make check-libraries: no library in $(DIR)/bin/" >&2; exit 1; }; \
	ls -la "$${libraries[@]}"; \
	for library in "$${libraries[@]}"; do \
	  case "$$library" in \
	    *.macos.*) otool -L "$$library"; \
	      $(STELLAR_BUILD) native-library floor "$$library" --macos $(MACOS_FLOOR) ;; \
	    *.linux.*) objdump -p "$$library" | grep NEEDED; \
	      $(STELLAR_BUILD) native-library floor "$$library" --glibc $(GLIBC_FLOOR) ;; \
	  esac; \
	done; \
	$(STELLAR_BUILD) godot library-exports "$${libraries[@]}" --gdextension addon/typescript.gdextension \
	  --max-other-exports 0

test: node_modules godot-path
	@$(MAKE) --no-print-directory install ADDON_DIR=$(HELLO_ADDON) PLATFORMS=$(HOST) > /dev/null
	node_modules/.bin/tsc -p generator/tsconfig.json
	node_modules/.bin/tsc -p tools/tsconfig.json
	node_modules/.bin/tsc -p test/tsconfig.json
	node_modules/.bin/tsc -p test/src/workers
	node_modules/.bin/tsc -p examples/hello
	node_modules/.bin/tsc -p test/types/game
	node_modules/.bin/tsc -p test/types/plugin
	node_modules/.bin/tsc -p test/types/worker
	node_modules/.bin/tsc -p test/types/dom
	node_modules/.bin/tsc -p test/addons/ts_plugin
	node test/types/check.mjs
	node_modules/.bin/biome check
	node_modules/.bin/vitest run
	python3 -m unittest discover -s tools/tests
	$(NATIVE_TESTS)
	node test/native/compare_patterns.mjs $(NATIVE_TESTS)
	node --experimental-vm-modules --no-warnings test/native/compare_imports.mjs $(NATIVE_TESTS)
	$(with_godot) node --no-warnings test/native/compare_fingerprints.mjs
	node test/web/check_import_until_evaluated.mjs
	$(with_godot) test/run.sh
	$(with_godot) node test/export/run-export-command.ts --target headless
	@echo "make test: passed; the hello game's run in build/test-results/headless/"

# The hello game's addon holds this computer's files too: its editor exports every platform. `playwright install`
# downloads only the browsers PLAYWRIGHT_BROWSERS_PATH lacks.
test-export: node_modules godot-path export-templates
	@$(MAKE) --no-print-directory install ADDON_DIR=$(HELLO_ADDON) PLATFORMS="$(BUILDS)" > /dev/null
	$(if $(filter web,$(PLATFORMS)),node_modules/.bin/playwright install firefox webkit)
	$(with_godot) node test/export/run-export-command.ts $(foreach platform,$(PLATFORMS),--target $(platform))
	@echo "make test-export: passed; the exports in $(foreach platform,$(PLATFORMS),build/hello/$(platform)/), \
	the logs and screenshots in $(foreach platform,$(PLATFORMS),build/test-results/$(platform)/)"

test-debugger: node_modules godot-path
	@$(MAKE) --no-print-directory build PLATFORMS=$(HOST)
	$(with_godot) test/debugger/run.sh
	@echo "make test-debugger: passed; its checks are above"

# BunnyMark takes DURATION, WARMUP, COUNT, MODES, LANGUAGES, ANIMATIONS, HUD and OUT, and on this computer HEADLESS
# (docs/performance.md, "BunnyMark"). The emulator renders in software: COUNT=500 DURATION=10 proves the path there
# in minutes, where the defaults take twenty.
bench: godot-path
	@$(MAKE) --no-print-directory build PLATFORMS=$(HOST)
	$(with_godot) test/bunnymark/run.sh
	$(with_godot) test/bench/run.sh
	@echo "make bench: BunnyMark's runs and report.md in build/test-results/bunnymark/; the single operations above"

# RUN=debugger: the protocol suite against the device's inspector, forwarded by the runner. The security suite stays
# desktop-only: it inspects this computer's listening sockets.
test-device: godot-path
	@$(MAKE) --no-print-directory build PLATFORMS=android
	@case "$(RUN)" in \
	  suite) $(ANDROID_RUNNER) ;; \
	  bench) $(ANDROID_RUNNER) --scene res://bench/bench.tscn && $(with_godot) DEVICE=$(DEVICE) test/bunnymark/run_on_android.sh ;; \
	  debugger) $(ANDROID_RUNNER) --scene res://debugger/target.tscn --inspect-brk \
	    --while-running 'node test/debugger/run.mjs protocol --endpoint "$$V8_INSPECTOR_URL"' ;; \
	  *) echo "make test-device: RUN is suite, bench or debugger, not $(RUN)" >&2; exit 1 ;; \
	esac
	@echo "make test-device: passed; $(if $(filter bench,$(RUN)),BunnyMark's runs in build/test-results/bunnymark-android/,its results are above)"

# A scene on the device, waiting for a debugger, with this computer's port 9229 forwarded to it for
# .vscode/launch.json's "Godot TypeScript: attach to Android". Ctrl-C stops it.
debug-device: godot-path
	@$(MAKE) --no-print-directory build PLATFORMS=android
	$(ANDROID_RUNNER) --scene $(SCENE) --inspect-brk --local-port 9229 --until-interrupted

clean:
	rm -rf build
