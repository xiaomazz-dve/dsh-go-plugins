"""今日大脑 · 内嵌运行入口（Android / Chaquopy 专用）。

Android 通过 Chaquopy 调用本模块的公开接口：

    embedded.start(port, token, dataDir, secretProvider) -> {"ok": True, "port": port}
    embedded.tick(dataDir=None) -> dict
    embedded.stop() -> None

独立模式要点（对照 phase0/06 模块接口规范）：

- 数据根指向应用私有目录（`filesDir/dailymind/`），锁放在数据目录内，不依赖 `/tmp`；
- 本地 HTTP 只监听 `127.0.0.1` 随机端口，每次启动由原生生成 token；
- 模型只走 Bearer Key，不复用 DSH 登录态，`SECRET_PATH` 不用；
- API Key 由原生 secretProvider 注入内存明文，不落盘；支持按名称读写
  （get_secret(name)/set_secret(name, value)，"model" 兼容旧 get_api_key/set_api_key）。

必须先在调用 `start` 时设置好环境变量再导入 daily_mind，这样 daily_mind 模块级
路径（BASE_DIR / 锁 / SECRET_PATH 等）才会绑定到私有目录。
"""

from __future__ import annotations

import os
from pathlib import Path

_daily_mind = None
_server = None
_started = False


def _prepare_env(data_dir: str) -> None:
    """把进程环境切到独立模式，必须在导入 daily_mind 之前调用。"""
    os.environ["DAILY_MIND_DIR"] = os.fspath(data_dir)
    os.environ["DAILY_MIND_STANDALONE"] = "1"
    # 独立模式不读 DSH 凭据 / 学习空间，避免误触宿主环境
    os.environ.pop("DSH_CREDENTIALS_PATH", None)
    os.environ.pop("DSH_LEARN_SPACE_ROOT", None)


def _load_daily_mind():
    global _daily_mind
    if _daily_mind is None:
        import daily_mind

        _daily_mind = daily_mind
    return _daily_mind


def start(port, token, dataDir, secretProvider=None, webDir=None):
    """启动独立模式后台，返回 {"ok": True, "port": port}。

    port：只监听 127.0.0.1 的随机端口（由原生分配）。
    token：每次启动随机生成，HTTP 请求需携带。
    dataDir：应用私有数据目录（filesDir/dailymind/）。
    secretProvider：原生对象，提供 get_secret(name)/set_secret(name, value)，
    并兼容旧 get_api_key()/set_api_key(key)。
    webDir：Web 前端目录（原生从 assets 解包到私有目录后传入）。
    """
    global _server, _started
    _prepare_env(os.fspath(dataDir))
    dm = _load_daily_mind()
    dm.set_standalone(str(token or ""), secretProvider)
    if webDir is not None:
        dm.APP_DIR = Path(os.fspath(webDir))
    dm.init_config()
    try:
        dm.seed_welcome_docs()
    except Exception:  # noqa: BLE001
        # 说明文档写入失败不能挡住 App 启动
        dm.log("seed welcome docs failed")
    server = dm.start_server(int(port))
    _server = server
    _started = True
    return {"ok": True, "port": int(port)}


def tick(dataDir=None):
    """执行一轮定时任务（采集到期来源 + 到点日报），短时执行后返回。

    供 WorkManager 唤醒调用；dataDir 由原生传入（进程可能被系统重建，
    此时需要重新绑定数据目录）。
    """
    if dataDir is not None:
        _prepare_env(os.fspath(dataDir))
    dm = _load_daily_mind()
    return dm.tick_once()


def stop():
    """关闭 HTTP 服务。"""
    global _server, _started
    if _server is not None:
        try:
            _server.shutdown()
        except Exception:  # noqa: BLE001
            pass
        try:
            _server.server_close()
        except Exception:  # noqa: BLE001
            pass
    _server = None
    _started = False
    return None
