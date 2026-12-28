package com.xiaomazz.dailymind;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import java.io.File;

/** WorkManager 定时唤醒：调 embedded.tick() 做采集到期 + 到点日报，短时执行后退出。 */
public class TickWorker extends Worker {

    public TickWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        try {
            Context ctx = getApplicationContext();
            File dataDir = new File(ctx.getFilesDir(), "dailymind");
            if (!Python.isStarted()) {
                Python.start(new AndroidPlatform(ctx));
            }
            Python.getInstance().getModule("embedded").callAttr("tick", dataDir.getAbsolutePath());
            return Result.success();
        } catch (Throwable t) {
            // 定时任务失败不重试，避免反复唤醒耗电
            android.util.Log.e("DailyMind", "tick failed", t);
            return Result.success();
        }
    }
}
