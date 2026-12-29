package com.xiaomazz.dailymind;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.ShortcutInfo;
import android.content.pm.ShortcutManager;
import android.graphics.drawable.Icon;
import android.os.Build;

/** 请求系统把「今日大脑」固定到主屏幕（需要桌面支持且由用户确认）。 */
final class ShortcutHelper {
    private ShortcutHelper() {
    }

    static void pin(Activity activity) {
        if (Build.VERSION.SDK_INT < 26) {
            throw new IllegalStateException("系统版本不支持添加主屏幕快捷方式");
        }
        ShortcutManager manager = activity.getSystemService(ShortcutManager.class);
        if (manager == null || !manager.isRequestPinShortcutSupported()) {
            throw new IllegalStateException("这个桌面不支持添加主屏幕快捷方式");
        }
        Intent intent = new Intent(activity, MainActivity.class);
        intent.setAction(Intent.ACTION_MAIN);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        ShortcutInfo info = new ShortcutInfo.Builder(activity, "dailymind-home")
                .setShortLabel("今日大脑")
                .setLongLabel("今日大脑")
                .setIcon(Icon.createWithResource(activity, R.mipmap.ic_launcher))
                .setIntent(intent)
                .build();
        manager.requestPinShortcut(info, null);
    }
}
