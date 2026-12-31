#!/usr/bin/env bash
# Builds foqaa.apk with the plain Android tools, no Gradle.
# Needs ANDROID_HOME with platforms;android-35 and build-tools;35.0.1, and a JDK 17 or newer.
set -euo pipefail
cd "$(dirname "$0")"
TOOLS="$ANDROID_HOME/build-tools/35.0.1"
JAR="$ANDROID_HOME/platforms/android-35/android.jar"
OUT=build
CODE="${CODE:-1}"
NAME="${NAME:-1.0}"
KEYSTORE="${KEYSTORE:-$PWD/release.keystore}"
# The password sits next to the key. Neither ever goes into the repository.
if [ -z "${KEY_PASSWORD:-}" ]; then
  [ -f "$KEYSTORE.password" ] || (umask 077 && openssl rand -hex 24 > "$KEYSTORE.password")
  KEY_PASSWORD="$(cat "$KEYSTORE.password")"
fi
export KEY_PASSWORD

rm -rf "$OUT" && mkdir -p "$OUT/assets" "$OUT/classes" "$OUT/gen"
(cd .. && node scripts/prepare-engine.mjs && npx vite build --mode android --outDir "android/$OUT/assets/www" --emptyOutDir)
# The model that every language needs travels with the app: English to Arabic. The
# phone downloads the others when a chapter calls for them.
rm -rf "$OUT/assets/www/models" "$OUT/assets/www/isolate.js"
(cd .. && node scripts/fetch-models.mjs en)
mkdir -p "$OUT/assets/www/models"
for path in $(node -p "const m=require('../src/mt/models.json');['en-ar'].flatMap(p=>Object.values(m[p]).filter(f=>f.path).map(f=>f.path)).join(' ')"); do
  mkdir -p "$OUT/assets/www/$(dirname "$path")" && cp "../public/$path" "$OUT/assets/www/$path"
done

# The text recognition engine, from Maven Central and checked against a known hash.
ENGINE=1.32.0
ENGINE_SHA256=8e8dbb412ed4939675a157702f0c1e3621b436a645af7f7244536ac20bfad628
AAR="libs/onnxruntime-android-$ENGINE.aar"
if [ ! -f "$AAR" ]; then
  mkdir -p libs
  curl -fsSL -o "$AAR" "https://maven-central.storage-download.googleapis.com/maven2/com/microsoft/onnxruntime/onnxruntime-android/$ENGINE/onnxruntime-android-$ENGINE.aar"
fi
echo "$ENGINE_SHA256  $AAR" | sha256sum -c --quiet
unzip -q -o "$AAR" classes.jar 'jni/*' -d "$OUT/engine"
# Both, because an app with only 64-bit code can't be installed on a 32-bit phone.
ABIS="${ABIS:-arm64-v8a armeabi-v7a}"
for abi in $ABIS; do mkdir -p "$OUT/lib" && cp -r "$OUT/engine/jni/$abi" "$OUT/lib/$abi"; done
# The translation engine, built by native/build.sh. Where it is missing, the page translates.
for abi in $ABIS; do if [ -d "native/lib/$abi" ]; then cp native/lib/"$abi"/*.so "$OUT/lib/$abi/"; fi; done

"$TOOLS/aapt2" compile --dir res -o "$OUT/res.zip"
"$TOOLS/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --java "$OUT/gen" -A "$OUT/assets" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "$CODE" --version-name "$NAME" \
  -o "$OUT/unsigned.apk" "$OUT/res.zip"
javac -nowarn --release 17 -classpath "$JAR:$OUT/engine/classes.jar" -d "$OUT/classes" $(find src "$OUT/gen" -name '*.java')
"$TOOLS/d8" --release --min-api 26 --lib "$JAR" --output "$OUT" "$OUT/engine/classes.jar" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && zip -q -r unsigned.apk classes.dex lib)
"$TOOLS/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass:env KEY_PASSWORD -alias foqaa -keyalg RSA -keysize 3072 \
    -validity 20000 -dname "CN=Foqaa"
fi
"$TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEY_PASSWORD --out "$OUT/foqaa.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/foqaa.apk" && ls -lh "$OUT/foqaa.apk"
