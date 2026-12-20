#!/usr/bin/env python3
"""Find the current Android wireless-debugging ADB endpoint.

The engine can reach the phone's localhost, but Android's random wireless
debugging port changes.  Keep the saved serial when it works; otherwise scan
high local ports (plus the 5555 loopback port) and test each listener with
`adb connect`.
"""

import asyncio
import os
import shutil
import subprocess
from pathlib import Path


BASE = Path(os.environ.get("WECHAT_AGENT_DIR", "/sdcard/Download/DSH-Go/WeChatAgent"))
SERIAL_FILE = BASE / "adb_serial"
ADB = os.environ.get("ADB", "") or shutil.which("adb") or "/usr/bin/adb"
PORT_START = 30000
PORT_END = 65536
LOOPBACK_PORTS = (5555,)
SCAN_CONCURRENCY = 300
SCAN_TIMEOUT = 0.2


def run(args: list[str], timeout: float = 4) -> subprocess.CompletedProcess | None:
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout)
    except Exception:
        return None


def shell_uid(serial: str) -> bool:
    result = run([ADB, "-s", serial, "shell", "id"], timeout=3)
    return bool(result and result.returncode == 0 and "uid=2000" in result.stdout)


def try_serial(serial: str) -> str | None:
    if not serial:
        return None
    if shell_uid(serial):
        return serial
    run([ADB, "connect", serial], timeout=3)
    if shell_uid(serial):
        return serial
    run([ADB, "disconnect", serial], timeout=2)
    return None


async def open_ports() -> list[int]:
    found: list[int] = []
    semaphore = asyncio.Semaphore(SCAN_CONCURRENCY)

    async def check(port: int) -> None:
        async with semaphore:
            try:
                _reader, writer = await asyncio.wait_for(
                    asyncio.open_connection("127.0.0.1", port), timeout=SCAN_TIMEOUT
                )
                found.append(port)
                writer.close()
                try:
                    await writer.wait_closed()
                except Exception:
                    pass
            except Exception:
                pass

    ports = list(range(PORT_START, PORT_END))
    ports.extend(p for p in LOOPBACK_PORTS if not PORT_START <= p < PORT_END)
    await asyncio.gather(*(check(port) for port in ports))
    return sorted(set(found))


async def connect_candidate(candidate: str, timeout: float = 2.5) -> str | None:
    try:
        proc = await asyncio.create_subprocess_exec(
            ADB,
            "connect",
            candidate,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )
    except Exception:
        return None
    try:
        out, err = await asyncio.wait_for(proc.communicate(), timeout=timeout)
    except asyncio.TimeoutError:
        try:
            proc.kill()
        except Exception:
            pass
        try:
            await proc.communicate()
        except Exception:
            pass
        return None
    text = (out + err).decode("utf-8", "replace").lower()
    if "connected to" in text and "failed" not in text and "cannot" not in text:
        return candidate
    return None


async def disconnect_candidate(candidate: str) -> None:
    try:
        proc = await asyncio.create_subprocess_exec(
            ADB,
            "disconnect",
            candidate,
            stdout=asyncio.subprocess.DEVNULL,
            stderr=asyncio.subprocess.DEVNULL,
        )
        try:
            await asyncio.wait_for(proc.wait(), timeout=1.5)
        except asyncio.TimeoutError:
            try:
                proc.kill()
            except Exception:
                pass
    except Exception:
        pass


async def probe_ports(ports: list[int]) -> str | None:
    candidates = [
        f"127.0.0.1:{port}"
        for port in ports
        if port not in {3080, 5037, 8080, 8765}
    ]
    results = await asyncio.gather(
        *(connect_candidate(candidate) for candidate in candidates)
    )
    connected = [candidate for candidate in results if candidate]
    valid = next((candidate for candidate in connected if shell_uid(candidate)), None)
    await asyncio.gather(
        *(
            disconnect_candidate(candidate)
            for candidate in candidates
            if candidate != valid
        )
    )
    return valid


def main() -> None:
    saved = ""
    try:
        saved = SERIAL_FILE.read_text(encoding="utf-8").strip()
    except OSError:
        pass
    serial = try_serial(saved)
    if serial is None:
        for _ in range(2):
            ports = asyncio.run(open_ports())
            serial = asyncio.run(probe_ports(ports))
            if serial:
                break
    if serial:
        SERIAL_FILE.write_text(f"{serial}\n", encoding="utf-8")


if __name__ == "__main__":
    main()
