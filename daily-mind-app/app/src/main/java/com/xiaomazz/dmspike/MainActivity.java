package com.xiaomazz.dmspike;

import android.app.Activity;
import android.os.Bundle;
import android.widget.TextView;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

public class MainActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        TextView tv = new TextView(this);
        tv.setPadding(48, 48, 48, 48);
        setContentView(tv);
        try {
            if (!Python.isStarted()) {
                Python.start(new AndroidPlatform(this));
            }
            Python py = Python.getInstance();
            Object result = py.getModule("hello").callAttr("info");
            tv.setText("OK\n\n" + result);
        } catch (Throwable t) {
            tv.setText("ERR\n\n" + t.getClass().getSimpleName() + ": " + t.getMessage());
        }
    }
}
