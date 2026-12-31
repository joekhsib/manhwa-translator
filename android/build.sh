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
# Only GitHub Pages needs these: the phone downloads its translation models by itself.
rm -rf "$OUT/assets/www/models" "$OUT/assets/www/isolate.js"

"$TOOLS/aapt2" compile --dir res -o "$OUT/res.zip"
"$TOOLS/aapt2" link -I "$JAR" --manifest AndroidManifest.xml --java "$OUT/gen" -A "$OUT/assets" \
  --min-sdk-version 26 --target-sdk-version 34 --version-code "$CODE" --version-name "$NAME" \
  -o "$OUT/unsigned.apk" "$OUT/res.zip"
javac -nowarn --release 17 -classpath "$JAR" -d "$OUT/classes" $(find src "$OUT/gen" -name '*.java')
"$TOOLS/d8" --release --min-api 26 --lib "$JAR" --output "$OUT" $(find "$OUT/classes" -name '*.class')
(cd "$OUT" && zip -q unsigned.apk classes.dex)
"$TOOLS/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"

if [ ! -f "$KEYSTORE" ]; then
  keytool -genkeypair -keystore "$KEYSTORE" -storepass:env KEY_PASSWORD -alias foqaa -keyalg RSA -keysize 3072 \
    -validity 20000 -dname "CN=Foqaa"
fi
"$TOOLS/apksigner" sign --ks "$KEYSTORE" --ks-pass env:KEY_PASSWORD --out "$OUT/foqaa.apk" "$OUT/aligned.apk"
"$TOOLS/apksigner" verify "$OUT/foqaa.apk" && ls -lh "$OUT/foqaa.apk"
