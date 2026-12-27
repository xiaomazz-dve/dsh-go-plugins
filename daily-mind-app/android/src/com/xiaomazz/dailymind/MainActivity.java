package com.xiaomazz.dailymind;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONArray;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String APP_URL = "http://127.0.0.1:8790/app/";
    private static final String PREFS = "daily_mind_app";
    private WebView webView;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.parseColor("#F7F5F0"));
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#F7F5F0"));
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setAllowFileAccess(false);
        if (Build.VERSION.SDK_INT >= 21) {
            settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        }
        webView.addJavascriptInterface(new Bridge(), "DailyMindAndroid");
        webView.setWebChromeClient(new WebChromeClient());
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && url.startsWith(APP_URL)) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                } catch (Exception ignored) {
                    // 没有可打开链接的应用时忽略
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, int errorCode, String description, String failingUrl) {
                if (failingUrl != null && failingUrl.startsWith(APP_URL)) {
                    // 清掉失败页的历史，返回键不再回到已经失败的页面
                    view.clearHistory();
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith(APP_URL)) {
                    view.evaluateJavascript(
                        "window.__dshSharePing && window.__dshSharePing();", null);
                }
            }
        });
        setContentView(webView);
        boolean shared = handleIntent(getIntent(), true);
        if (!shared) {
            webView.loadUrl(APP_URL);
        }
    }

    private boolean handleIntent(Intent intent, boolean initial) {
        if (intent == null || !Intent.ACTION_SEND.equals(intent.getAction())) {
            return false;
        }
        String type = intent.getType();
        if (type == null || !type.startsWith("text/")) {
            return false;
        }
        String text = intent.getStringExtra(Intent.EXTRA_TEXT);
        String subject = intent.getStringExtra(Intent.EXTRA_SUBJECT);
        if ((text == null || text.trim().isEmpty())
                && (subject == null || subject.trim().isEmpty())) {
            return false;
        }
        queueShare(subject == null ? "" : subject, text == null ? "" : text);
        webView.loadUrl(APP_URL + "?share=1");
        return true;
    }

    private void queueShare(String subject, String text) {
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String raw = prefs.getString("shares", "[]");
        try {
            JSONArray array = new JSONArray(raw);
            JSONObject item = new JSONObject();
            item.put("subject", subject);
            item.put("text", text);
            item.put("at", System.currentTimeMillis());
            array.put(item);
            prefs.edit().putString("shares", array.toString()).apply();
        } catch (Exception ignored) {
            // 队列解析失败时重置为空，避免永久卡住
            prefs.edit().putString("shares", "[]").apply();
        }
    }

    private class Bridge {
        @JavascriptInterface
        public String consumeShares() {
            // 只读不删：网页端保存成功后会调用 commitShares 确认，防止保存失败时丢内容
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            return prefs.getString("shares", "[]");
        }

        @JavascriptInterface
        public void commitShares(final String raw) {
            if (raw == null) return;
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            prefs.edit().putString("shares", raw).apply();
        }

        @JavascriptInterface
        public void toast(final String message) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    android.widget.Toast.makeText(MainActivity.this, message,
                            android.widget.Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public String version() {
            return "1.3";
        }

        @JavascriptInterface
        public void pinShortcut() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        ShortcutHelper.pin(MainActivity.this);
                    } catch (Exception exc) {
                        android.widget.Toast.makeText(MainActivity.this,
                                exc.getMessage() == null ? "添加主屏幕失败" : exc.getMessage(),
                                android.widget.Toast.LENGTH_SHORT).show();
                    }
                }
            });
        }

        @JavascriptInterface
        public void openDsh() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent launch = getPackageManager()
                            .getLaunchIntentForPackage("io.github.ccch1mneyyy.dsh_app");
                    if (launch == null) {
                        android.widget.Toast.makeText(MainActivity.this,
                                "没有找到 DSH Go", android.widget.Toast.LENGTH_SHORT).show();
                        return;
                    }
                    launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    startActivity(launch);
                }
            });
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (!handleIntent(intent, false)) {
            webView.loadUrl(APP_URL);
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        String url = webView.getUrl();
        // 离线页按返回直接退出应用，不回退到失败的页面
        if (url != null && url.startsWith("file:///android_asset/offline.html")) {
            finish();
            return;
        }
        // 先让网页关掉弹层 / 返回「今日」，再考虑 WebView 历史
        webView.evaluateJavascript(
            "(window.handleBack && window.handleBack()) ? 'true' : 'false'",
            new ValueCallback<String>() {
                @Override
                public void onReceiveValue(String value) {
                    if (value != null && value.contains("true")) {
                        return;
                    }
                    if (webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        finish();
                    }
                }
            });
    }
}
