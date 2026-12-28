import sys
import os
import hashlib
import sqlite3
import zoneinfo
import fcntl


def info():
    lines = []
    lines.append("python " + sys.version.split()[0])
    lines.append("tz " + str(zoneinfo.ZoneInfo("Asia/Shanghai")))
    lines.append("fcntl ok")
    lines.append("sqlite " + sqlite3.sqlite_version)
    lines.append("sha1 " + hashlib.sha1(b"hello").hexdigest()[:12])
    return "\n".join(lines)
