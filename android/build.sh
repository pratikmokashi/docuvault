#!/usr/bin/env bash
# Builds DocuVault.apk from ../app (web app) + this Android shell.
# Usage: VERSION_CODE=5 VERSION_NAME=1.2.2 KS_PASS=... ./build.sh
# Needs: JDK, aapt, dalvik-exchange (dx), zipalign, apksigner, android.jar (API 23)
#   Ubuntu: apt-get install aapt apksigner zipalign android-sdk-platform-23 dalvik-exchange
set -euo pipefail
cd "$(dirname "$0")"
ANDROID_JAR=${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}
WEB=${WEB:-../app}
OUT=build
rm -rf "$OUT"; mkdir -p "$OUT/classes" "$OUT/assets/www" "$OUT/gen"

# 1. bundle the web app (no service worker / manifest needed inside the app)
cp "$WEB"/{index.html,app.js,imgproc.js,vault.js,pdf.js,worker.js,ocr.js,ocrparse.js} "$OUT/assets/www/"
cp -r "$WEB"/ocr "$OUT/assets/www/ocr"
mkdir -p "$OUT/assets/www/icons" && cp "$WEB"/icons/*.png "$OUT/assets/www/icons/"

# 2. resources + manifest -> R.java and base apk
aapt package -f -m -J "$OUT/gen" -M AndroidManifest.xml -S res -I "$ANDROID_JAR" \
     -A "$OUT/assets" -F "$OUT/base.apk" --min-sdk-version 24 --target-sdk-version 34 \
     --version-code "${VERSION_CODE:-1}" --version-name "${VERSION_NAME:-1.0}"

# 3. compile Java (Java 8 bytecode for dx)
javac --release 8 -nowarn -Xlint:-options -cp "$ANDROID_JAR" -d "$OUT/classes" \
      $(find src "$OUT/gen" -name '*.java')

# 4. dex
dalvik-exchange --dex --min-sdk-version=24 --output="$OUT/classes.dex" "$OUT/classes"

# 5. add dex, align, sign
(cd "$OUT" && aapt add base.apk classes.dex >/dev/null)
zipalign -f -p 4 "$OUT/base.apk" "$OUT/aligned.apk"
# Signing key: keep it OUT of git. Same key = updates install over older versions.
KEYSTORE=${KEYSTORE:-docuvault-release.jks}
if [ -z "${KS_PASS:-}" ]; then read -r -s -p "Keystore password: " KS_PASS; echo; fi
if [ ! -f "$KEYSTORE" ]; then
  echo "No keystore found: creating a new signing key in $KEYSTORE (back it up!)"
  keytool -genkeypair -keystore "$KEYSTORE" -alias docuvault -keyalg RSA -keysize 3072 \
          -validity 10000 -storepass "$KS_PASS" -keypass "$KS_PASS" -dname "CN=DocuVault"
fi
apksigner sign --ks "$KEYSTORE" --ks-key-alias docuvault --ks-pass "pass:$KS_PASS" --key-pass "pass:$KS_PASS" \
               --min-sdk-version 24 --out DocuVault.apk "$OUT/aligned.apk"
apksigner verify --print-certs DocuVault.apk | head -3
ls -lh DocuVault.apk
