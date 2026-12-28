#!/bin/bash
# 构建每日大脑独立安卓应用（WebView 壳，连接本机 127.0.0.1:8790 后台）
# 注意：这是旧的手工 aapt2/javac 构建（构建 android/ 目录）。当前正式构建走 Gradle
# （daily-mind-app/app 模块 + Chaquopy，CI 用 build-apk.yml）；内置离线语音依赖
# sherpa-onnx（JitPack）与 app/src/main/assets/tts/ 模型，只能走 Gradle 构建，
# 构建前先运行 `bash fetch_tts_model.sh` 拉取模型。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ANDROID="$ROOT/android"
TOOL="${DAILY_MIND_TOOLCHAIN:-$ROOT/toolchain}"
SDK_JAR="${ANDROID_JAR:-/usr/lib/android-sdk/platforms/android-23/android.jar}"
JAVA_JAR="${JAVA_ANDROID_JAR:-$TOOL/android-36/android.jar}"
D8_JAR="$TOOL/android-16/lib/d8.jar"
AAPT2="${AAPT2:-/usr/bin/aapt2}"
BUILD="$ROOT/build"
KEYSTORE="${DAILY_MIND_KEYSTORE:-/root/.dsh/dailymind-app.keystore}"
PASSFILE="${DAILY_MIND_KEYPASS:-/root/.dsh/dailymind-app.keystore.pass}"
ALIAS="dailymind"
OUT_APK="$ROOT/dist/dailymind.apk"

rm -rf "$BUILD"
mkdir -p "$BUILD/res-compiled" "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$ROOT/dist"

echo "[1/6] compile resources"
"$AAPT2" compile --dir "$ANDROID/res" -o "$BUILD/res-compiled/resources.zip"

echo "[2/6] link resources"
"$AAPT2" link \
  -I "$SDK_JAR" \
  --manifest "$ANDROID/AndroidManifest.xml" \
  -R "$BUILD/res-compiled/resources.zip" \
  --java "$BUILD/gen" \
  --auto-add-overlay \
  -A "$ANDROID/assets" \
  --min-sdk-version 23 \
  --target-sdk-version 34 \
  -o "$BUILD/base.apk"

echo "[3/6] compile java"
find "$BUILD/gen" "$ANDROID/src" -name '*.java' > "$BUILD/sources.txt"
javac -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -classpath "$JAVA_JAR" -d "$BUILD/classes" @"$BUILD/sources.txt"

echo "[4/6] dex"
find "$BUILD/classes" -name '*.class' > "$BUILD/classes.txt"
java -cp "$D8_JAR" com.android.tools.r8.D8 \
  --lib "$JAVA_JAR" --min-api 23 --output "$BUILD/dex" @"$BUILD/classes.txt"

echo "[5/6] package dex"
python3 - "$BUILD/base.apk" "$BUILD/dex/classes.dex" "$BUILD/unaligned.apk" <<'PY'
import sys, zipfile, shutil
base, dex, out = sys.argv[1], sys.argv[2], sys.argv[3]
shutil.copyfile(base, out)
with zipfile.ZipFile(out, 'a', zipfile.ZIP_DEFLATED) as zf:
    zf.write(dex, 'classes.dex')
print('added classes.dex')
PY
zipalign -f -p 4 "$BUILD/unaligned.apk" "$BUILD/aligned.apk"

echo "[6/6] sign"
if [ ! -f "$KEYSTORE" ]; then
  python3 - "$PASSFILE" <<'PY'
import secrets, sys, os
path = sys.argv[1]
with open(path, 'w') as f:
    f.write(secrets.token_urlsafe(24))
os.chmod(path, 0o600)
PY
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" -alias "$ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
    -storepass "$(cat "$PASSFILE")" -keypass "$(cat "$PASSFILE")" \
    -dname "CN=DailyMind, OU=Personal, O=DailyMind, L=Local, C=CN" >/dev/null 2>&1
  chmod 600 "$KEYSTORE"
  echo "created keystore at $KEYSTORE"
fi
apksigner sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" \
  --ks-pass "file:$PASSFILE" \
  --out "$OUT_APK" "$BUILD/aligned.apk"
apksigner verify --verbose "$OUT_APK" | head -5
ls -lh "$OUT_APK"
echo "APK: $OUT_APK"
