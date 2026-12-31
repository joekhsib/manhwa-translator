#!/usr/bin/env bash
# Builds libfoqaa.so, the translation engine for 64-bit phones, from Bergamot's source.
# The finished library is kept in lib/, so this is only needed to change the engine.
# Needs git, cmake, ninja and NDK r23b (set NDK to its folder), the one Bergamot is tested with.
set -euo pipefail
cd "$(dirname "$0")"
COMMIT=9271618ebbdc5d21ac4dc4df9e72beb7ce644774
WORK="${WORK:-$PWD/build}"
HERE="$PWD"

if [ ! -d "$WORK/bergamot-translator" ]; then
  git clone https://github.com/browsermt/bergamot-translator "$WORK/bergamot-translator"
  git -C "$WORK/bergamot-translator" checkout "$COMMIT"
  git -C "$WORK/bergamot-translator" submodule update --init --recursive
  git -C "$WORK/bergamot-translator" apply "$HERE/patches/bergamot-translator.patch"
  git -C "$WORK/bergamot-translator/3rd_party/marian-dev" apply "$HERE/patches/marian-dev.patch"
fi
cd "$WORK/bergamot-translator"
cmake -G Ninja -B build-arm -DCMAKE_BUILD_TYPE=Release -DCMAKE_TOOLCHAIN_FILE="$NDK/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=android-26 -DANDROID_STL=c++_static -DANDROID_ARM_NEON=TRUE \
  -DCOMPILE_CUDA=off -DCOMPILE_CPU=on -DCMAKE_HAVE_THREADS_LIBRARY=1 -DCMAKE_USE_WIN32_THREADS_INIT=0 \
  -DCMAKE_USE_PTHREADS_INIT=1 -DTHREADS_PREFER_PTHREAD_FLAG=ON -DBUILD_ARCH=armv8-a -DSSPLIT_USE_INTERNAL_PCRE2=ON
ninja -C build-arm bergamot-translator

BIN="$NDK/toolchains/llvm/prebuilt/linux-x86_64"
cd build-arm
# The bridge is compiled with the very flags of the engine's own files.
COMPILE="$(ninja -t commands bergamot-translator | grep '/service.cpp' | head -1 | sed 's# -MD .*##')"
$COMPILE -I"$PWD/src/translator" -o translator.o -c "$HERE/translator.cpp"
echo '{ global: Java_*; local: *; };' > exports.map
mkdir -p "$HERE/lib/arm64-v8a"
"$BIN/bin/clang++" --target=aarch64-none-linux-android26 --sysroot="$BIN/sysroot" -shared -static-libstdc++ \
  -o "$HERE/lib/arm64-v8a/libfoqaa.so" translator.o \
  -Wl,--start-group $(find . -name '*.a' | grep -v -E 'gtest|gmock|/pcre2/src|posix') -Wl,--end-group -lm -ldl -llog \
  -Wl,--gc-sections -Wl,--icf=safe -Wl,--version-script=exports.map -Wl,-z,max-page-size=16384 -Wl,--no-undefined -Wl,-s
ls -lh "$HERE/lib/arm64-v8a/libfoqaa.so"
