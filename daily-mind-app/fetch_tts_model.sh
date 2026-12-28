#!/bin/bash
# 下载并解压内置离线语音模型（vits-icefall-zh-aishell3，多说话人，约 31.6MB 下载 / 解压后约 30MB）。
# 模型不进 git；本地构建前先跑一次本脚本，把模型放进 app/src/main/assets/tts/。
# CI（.github/workflows/build-apk.yml）会在构建前自动执行同样的下载。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$ROOT/app/src/main/assets/tts"
URL="https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-icefall-zh-aishell3.tar.bz2"
TMP_TAR="$(mktemp -t tts-model-XXXXXX.tar.bz2)"
TMP_DIR="$(mktemp -d)"

cleanup() { rm -f "$TMP_TAR"; rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "[1/2] 下载模型：$URL"
curl -L --retry 3 -o "$TMP_TAR" "$URL"

echo "[2/2] 解压到 $DEST"
rm -rf "$DEST"
mkdir -p "$DEST"
tar xjf "$TMP_TAR" -C "$TMP_DIR"
# 只拷贝 TTS 需要的文件；rule.far（约 180MB，多语言规则）用不到，不放进 APK
for f in model.onnx lexicon.txt tokens.txt phone.fst date.fst number.fst; do
  cp "$TMP_DIR/vits-icefall-zh-aishell3/$f" "$DEST/"
done
ls -lh "$DEST"
echo "完成：离线语音模型已就绪（$DEST）"
