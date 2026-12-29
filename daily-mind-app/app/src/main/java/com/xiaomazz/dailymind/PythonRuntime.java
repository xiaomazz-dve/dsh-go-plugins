package com.xiaomazz.dailymind;

import android.content.Context;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

/**
 * 进程级 Python 启动锁。
 *
 * 主界面启动后台和 WorkManager 定时任务可能同时开始，而 Chaquopy 的
 * Python.start() 一个进程只能调用一次；两边都用这里同步启动，避免其中一边
 * 抛出 "Python already started" 把正常启动当成失败。
 */
final class PythonRuntime {
    private static final Object LOCK = new Object();

    private PythonRuntime() {
    }

    static void ensureStarted(Context context) {
        synchronized (LOCK) {
            if (Python.isStarted()) return;
            Context app = context.getApplicationContext();
            Python.start(new AndroidPlatform(app != null ? app : context));
        }
    }
}
