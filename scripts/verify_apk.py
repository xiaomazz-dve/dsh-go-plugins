#!/usr/bin/env python3
"""Pre-release APK verification for 今日大脑 (DailyMind).

Usage:
    python3 scripts/verify_apk.py path/to/app-release.apk

Requires Android build-tools (`aapt2`, `apksigner`) on PATH or in
$ANDROID_HOME/build-tools/<version>/.  This script is intentionally read-only.
"""
from __future__ import annotations

import argparse
import glob
import os
import re
import shutil
import subprocess
import sys
import zipfile

EXPECTED_PACKAGE = "com.xiaomazz.dailymind"
EXPECTED_VERSION_NAME = "2.0.2"
EXPECTED_VERSION_CODE = "7"
EXPECTED_SIGNER_SHA256 = "a1fb4d86adb6e244923b0d5874fb9c36054cc71c31929bed49b6afd55002611d"
EXPECTED_LABEL = "今日大脑"
EXPECTED_ABI = "arm64-v8a"
EXPECTED_MIN_SDK = "26"
EXPECTED_TARGET_SDK = "36"
MAX_SIZE_MB = 45

REQUIRED_PERMISSIONS = {
    "android.permission.INTERNET",
    "android.permission.MANAGE_EXTERNAL_STORAGE",
}
# Permissions that must never appear in this text-only, local-first app.
FORBIDDEN_PERMISSIONS = {
    "android.permission.RECORD_AUDIO",
    "android.permission.CAMERA",
    "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_COARSE_LOCATION",
    "android.permission.READ_CONTACTS",
    "android.permission.WRITE_CONTACTS",
    "android.permission.READ_SMS",
    "android.permission.SEND_SMS",
    "android.permission.READ_CALL_LOG",
    "android.permission.WRITE_CALL_LOG",
    "android.permission.READ_PHONE_STATE",
    "android.permission.BODY_SENSORS",
    "android.permission.POST_NOTIFICATIONS",
    "android.permission.QUERY_ALL_PACKAGES",
    "android.permission.READ_MEDIA_IMAGES",
    "android.permission.READ_MEDIA_VIDEO",
    "android.permission.READ_MEDIA_AUDIO",
    "android.permission.SYSTEM_ALERT_WINDOW",
    "android.permission.REQUEST_INSTALL_PACKAGES",
}

REQUIRED_ENTRIES = [
    "AndroidManifest.xml",
    "classes.dex",
    "assets/app/index.html",
    "assets/app/app.js",
    "assets/app/share_logic.js",
    "assets/app/guide/00-map.md",
    "assets/app/docs/usage-guide.md",
    f"lib/{EXPECTED_ABI}/libpython3.12.so",
]


def find_tool(env_name: str, *names: str) -> str:
    value = os.environ.get(env_name)
    if value:
        return value
    for name in names:
        found = shutil.which(name)
        if found:
            return found
    for sdk_var in ("ANDROID_HOME", "ANDROID_SDK_ROOT"):
        sdk = os.environ.get(sdk_var)
        if not sdk:
            continue
        for name in names:
            matches = sorted(glob.glob(os.path.join(sdk, "build-tools", "*", name)))
            if matches:
                return matches[-1]
    raise SystemExit(f"missing required tool: {env_name} / {' / '.join(names)}")


def run(cmd: list[str]) -> str:
    proc = subprocess.run(cmd, text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if proc.returncode != 0:
        raise RuntimeError(f"command failed ({proc.returncode}): {' '.join(cmd)}\n{proc.stdout}")
    return proc.stdout


def parse_badging(text: str) -> dict:
    result: dict = {"permissions": {}}
    pkg = re.search(
        r"package: name='([^']+)' versionCode='([^']+)' versionName='([^']+)'", text
    )
    if pkg:
        result["package"] = pkg.group(1)
        result["version_code"] = pkg.group(2)
        result["version_name"] = pkg.group(3)
    for key, pattern in (
        ("min_sdk", r"(?:minSdkVersion|sdkVersion):'([^']+)'"),
        ("target_sdk", r"targetSdkVersion:'([^']+)'"),
        ("label", r"application-label:'([^']+)'"),
        ("native_code", r"native-code: '([^']+)'"),
    ):
        m = re.search(pattern, text)
        if m:
            result[key] = m.group(1)
    result["debuggable"] = "application-debuggable" in text
    for line in text.splitlines():
        m = re.search(r"uses-permission: name='([^']+)'(?: maxSdkVersion='(\d+)')?", line)
        if m:
            result["permissions"][m.group(1)] = m.group(2)
    return result


def parse_xmltree_manifest(text: str) -> dict:
    def attr(name: str) -> str | None:
        m = re.search(rf"android:{name}\([^)]*\)=([^\s]+)", text)
        return m.group(1) if m else None

    return {
        "debuggable": attr("debuggable"),
        "allow_backup": attr("allowBackup"),
        "uses_cleartext": attr("usesCleartextTraffic"),
        "network_security_config": attr("networkSecurityConfig"),
    }


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("apk")
    parser.add_argument("--version-name", default=EXPECTED_VERSION_NAME)
    parser.add_argument("--version-code", default=EXPECTED_VERSION_CODE)
    parser.add_argument("--signer-sha256", default=EXPECTED_SIGNER_SHA256)
    parser.add_argument("--allow-debug", action="store_true",
                        help="local smoke only: skip signature and debuggable checks")
    args = parser.parse_args()

    apk = args.apk
    if not os.path.isfile(apk):
        raise SystemExit(f"APK not found: {apk}")

    aapt2 = find_tool("AAPT2", "aapt2")
    apksigner = find_tool("APKSIGNER", "apksigner")
    failures: list[str] = []

    def check(ok: bool, message: str) -> None:
        print(("OK   " if ok else "FAIL "), message)
        if not ok:
            failures.append(message)

    size_mb = os.path.getsize(apk) / (1024 * 1024)
    print(f"file: {apk} ({size_mb:.2f} MiB)")
    check(size_mb <= MAX_SIZE_MB, f"APK size <= {MAX_SIZE_MB} MiB")

    badging_text = run([aapt2, "dump", "badging", apk])
    badging = parse_badging(badging_text)
    check(badging.get("package") == EXPECTED_PACKAGE,
          f"package is {EXPECTED_PACKAGE} (got {badging.get('package')})")
    check(badging.get("version_name") == args.version_name,
          f"versionName is {args.version_name} (got {badging.get('version_name')})")
    check(badging.get("version_code") == args.version_code,
          f"versionCode is {args.version_code} (got {badging.get('version_code')})")
    check(badging.get("label") == EXPECTED_LABEL,
          f"application label is {EXPECTED_LABEL} (got {badging.get('label')})")
    check(badging.get("min_sdk") == EXPECTED_MIN_SDK,
          f"minSdk is {EXPECTED_MIN_SDK} (got {badging.get('min_sdk')})")
    check(badging.get("target_sdk") == EXPECTED_TARGET_SDK,
          f"targetSdk is {EXPECTED_TARGET_SDK} (got {badging.get('target_sdk')})")
    check(badging.get("native_code") == EXPECTED_ABI,
          f"native ABI is {EXPECTED_ABI} (got {badging.get('native_code')})")

    permissions = set(badging["permissions"])
    missing_permissions = REQUIRED_PERMISSIONS - permissions
    check(not missing_permissions, f"required permissions present (missing: {sorted(missing_permissions)})")
    forbidden_found = sorted(FORBIDDEN_PERMISSIONS & permissions)
    check(not forbidden_found, f"no forbidden sensitive permissions (found: {forbidden_found})")
    print("permissions:", ", ".join(sorted(permissions)))

    tree_text = run([aapt2, "dump", "xmltree", apk, "--file", "AndroidManifest.xml"])
    manifest = parse_xmltree_manifest(tree_text)
    if args.allow_debug:
        print("SKIP debuggable check (--allow-debug)")
        print("SKIP signature check (--allow-debug)")
    else:
        check(not badging.get("debuggable") and manifest["debuggable"] not in ("true", "0xffffffff"),
              "release APK is not debuggable")
        cert_text = run([apksigner, "verify", "--verbose", "--print-certs", apk])
        signer_digests = re.findall(
            r"Signer #\d+ certificate SHA-256 digest:\s*([0-9a-fA-F:]+)", cert_text
        )
        normalized = [d.replace(":", "").lower() for d in signer_digests]
        check(len(normalized) == 1, f"exactly one signer (got {len(normalized)})")
        check(normalized and normalized[0] == args.signer_sha256.lower(),
              f"release signer certificate matches {args.signer_sha256}")
        check("Verified using v2 scheme (APK Signature Scheme v2): true" in cert_text
              or "Verified using v3 scheme (APK Signature Scheme v3): true" in cert_text,
              "APK Signature Scheme v2 or v3 verified")
        check("Signer #1 certificate DN: C=US, O=Android, CN=Android Debug" not in cert_text,
              "not signed with the Android debug certificate")

    check(manifest["allow_backup"] in ("false", "0x0"),
          f"allowBackup=false (got {manifest['allow_backup']})")
    check(manifest["uses_cleartext"] in ("false", "0x0"),
          f"usesCleartextTraffic=false (got {manifest['uses_cleartext']})")
    check(bool(manifest["network_security_config"] and manifest["network_security_config"].startswith("@")),
          f"networkSecurityConfig points to a resource (got {manifest['network_security_config']})")

    with zipfile.ZipFile(apk) as zf:
        names = set(zf.namelist())
    missing_entries = [name for name in REQUIRED_ENTRIES if name not in names]
    check(not missing_entries, f"required APK entries present (missing: {missing_entries})")
    native_libs = sorted(n for n in names if n.startswith("lib/") and n.endswith(".so"))
    bad_abis = sorted(n for n in native_libs if not n.startswith(f"lib/{EXPECTED_ABI}/"))
    check(not bad_abis, f"only {EXPECTED_ABI} native libs (unexpected: {bad_abis})")

    # Optional 16 KB page-alignment check when zipalign supports -P.
    zipalign = shutil.which("zipalign")
    if zipalign:
        try:
            help_proc = subprocess.run(
                [zipalign, "-h"], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
            )
            help_text = help_proc.stdout
            if "-P" in help_text:
                result = subprocess.run(
                    [zipalign, "-c", "-P", "16", "-v", "4", apk],
                    text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                )
                check(result.returncode == 0, "zipalign 16 KB page alignment")
            else:
                print("SKIP zipalign 16 KB check (older zipalign without -P)")
        except Exception as exc:  # pragma: no cover - environment-specific
            print(f"SKIP zipalign check: {exc}")

    if failures:
        print(f"\nAPK verification failed: {len(failures)} check(s) failed.")
        return 1
    print("\nAPK verification passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
