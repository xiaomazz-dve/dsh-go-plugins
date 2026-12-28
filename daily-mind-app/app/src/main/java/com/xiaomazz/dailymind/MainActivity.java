package com.xiaomazz.dailymind;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.Settings;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.chaquo.python.Python;
import com.chaquo.python.android.AndroidPlatform;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.ServerSocket;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

/** 今日大脑（独立版）主界面：启动内嵌 Python 后台，用 WebView 加载本机页面。 */
public class MainActivity extends Activity {
    private static final String PREFS = "daily_mind_app";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int MIGRATION_DIR_REQUEST = 1002;
    private static final int SAVE_FILE_REQUEST = 1003;
    /** 麦克风权限申请（语音输入）用的请求码。 */
    public static final int REQUEST_RECORD_AUDIO = 2001;

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private VoiceController voiceController;
    private OfflineTtsEngine offlineTts;
    private int port;
    private String token;
    private String appBaseUrl;
    private boolean backendReady = false;
    private boolean allFilesRequested = false;
    private boolean backendStarting = false;
    private String pendingSaveBase64 = null;
    private String pendingSaveName = "backup.dmbackup";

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
        voiceController = new VoiceController(this, new VoiceController.Listener() {
            @Override
            public void runJs(String expression) {
                if (webView == null) return;
                try {
                    webView.evaluateJavascript(expression, null);
                } catch (Throwable ignored) {
                }
            }
        });
        offlineTts = new OfflineTtsEngine(this, new OfflineTtsEngine.Listener() {
            @Override
            public void runJs(String expression) {
                if (webView == null) return;
                try {
                    webView.evaluateJavascript(expression, null);
                } catch (Throwable ignored) {
                }
            }
        }, new OfflineTtsEngine.Fallback() {
            @Override
            public void speakSystem(String text) {
                if (voiceController != null) voiceController.speak(text);
            }
        });
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                if (params != null) {
                    String[] accept = params.getAcceptTypes();
                    if (accept != null && accept.length > 0 && accept[0] != null && !accept[0].isEmpty()) {
                        String a = accept[0].trim();
                        if (a.contains("/")) {
                            intent.setType(a);
                        }
                    }
                }
                try {
                    startActivityForResult(Intent.createChooser(intent, "选择文件"), FILE_CHOOSER_REQUEST);
                } catch (Exception ignored) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                if (url != null && url.startsWith("http://127.0.0.1:")) {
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
                if (failingUrl != null && failingUrl.startsWith("http://127.0.0.1:")) {
                    view.clearHistory();
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith("http://127.0.0.1:")) {
                    view.evaluateJavascript(
                            "window.__dshSharePing && window.__dshSharePing();", null);
                }
            }
        });
        setContentView(webView);

        initPortToken();
        beginStartup();
    }

    private void initPortToken() {
        port = findFreePort();
        token = UUID.randomUUID().toString().replace("-", "");
        appBaseUrl = "http://127.0.0.1:" + port + "/app/";
    }

    private static int findFreePort() {
        try (ServerSocket s = new ServerSocket(0)) {
            return s.getLocalPort();
        } catch (IOException e) {
            return 20000 + (int) (Math.random() * 20000);
        }
    }

    /** 启动前先做数据迁移：优先直接读旧目录（需“所有文件访问”），否则 SAF 让用户选。 */
    private void beginStartup() {
        final File dataDir = new File(getFilesDir(), "dailymind");
        new Thread(new Runnable() {
            @Override
            public void run() {
                if (!DataMigrator.alreadyMigrated(dataDir)) {
                    File legacy = DataMigrator.detectLegacyDir();
                    if (legacy != null) {
                        DataMigrator.migrate(legacy, dataDir);
                    } else if (Build.VERSION.SDK_INT >= 30 && !Environment.isExternalStorageManager()) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                requestAllFilesAccess();
                            }
                        });
                        return;
                    } else {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                launchSafPicker();
                            }
                        });
                        return;
                    }
                }
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        startBackendAndLoad();
                    }
                });
            }
        }).start();
    }

    private void requestAllFilesAccess() {
        allFilesRequested = true;
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                    Uri.parse("package:" + getPackageName()));
            startActivity(intent);
        } catch (Exception e) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            } catch (Exception e2) {
                launchSafPicker();
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (backendReady) return;
        final File dataDir = new File(getFilesDir(), "dailymind");
        if (DataMigrator.alreadyMigrated(dataDir)) return;
        if (Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager()) {
            beginStartup();
        } else if (allFilesRequested) {
            allFilesRequested = false;
            launchSafPicker();
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        if (voiceController != null) voiceController.onPause();
        if (offlineTts != null) offlineTts.onPause();
    }

    @Override
    protected void onDestroy() {
        if (voiceController != null) voiceController.destroy();
        if (offlineTts != null) offlineTts.destroy();
        super.onDestroy();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQUEST_RECORD_AUDIO) {
            boolean granted = grantResults != null && grantResults.length > 0
                    && grantResults[0] == android.content.pm.PackageManager.PERMISSION_GRANTED;
            if (voiceController != null) voiceController.onPermissionResult(granted);
        }
    }

    private void launchSafPicker() {
        try {
            Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(intent, MIGRATION_DIR_REQUEST);
        } catch (Exception e) {
            startBackendAndLoad();
        }
    }

    private void startBackendAndLoad() {
        if (backendReady || backendStarting) return;
        backendStarting = true;
        scheduleTick();
        final File dataDir = new File(getFilesDir(), "dailymind");
        new Thread(new Runnable() {
            @Override
            public void run() {
                boolean ok = false;
                try {
                    // Web 前端从 assets 解包到私有目录，供 Python 后端托管
                    File webDir = new File(dataDir, "webapp");
                    copyAssetDir("app", webDir);
                    if (!Python.isStarted()) {
                        Python.start(new AndroidPlatform(MainActivity.this));
                    }
                    Python py = Python.getInstance();
                    py.getModule("embedded").callAttr(
                            "start", port, token, dataDir.getAbsolutePath(),
                            new SecretStore(MainActivity.this), webDir.getAbsolutePath());
                    ok = true;
                } catch (Throwable t) {
                    android.util.Log.e("DailyMind", "backend start failed", t);
                }
                final boolean started = ok;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        onBackendStarted(started);
                    }
                });
            }
        }).start();
    }

    private void copyAssetDir(String assetPath, File dest) {
        try {
            String[] children = getAssets().list(assetPath);
            if (children == null || children.length == 0) {
                // 是文件
                dest.getParentFile().mkdirs();
                try (java.io.InputStream in = getAssets().open(assetPath);
                     java.io.OutputStream out = new java.io.FileOutputStream(dest)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                }
                return;
            }
            dest.mkdirs();
            for (String child : children) {
                copyAssetDir(assetPath + "/" + child, new File(dest, child));
            }
        } catch (Exception ignored) {
        }
    }

    private void onBackendStarted(boolean ok) {
        backendStarting = false;
        backendReady = ok;
        if (!ok) {
            webView.loadUrl("file:///android_asset/offline.html");
            return;
        }
        boolean shared = handleIntent(getIntent(), true);
        if (!shared) {
            webView.loadUrl(appBaseUrl + "?t=" + token);
        }
    }

    private void scheduleTick() {
        try {
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(
                    TickWorker.class, 15, TimeUnit.MINUTES).build();
            WorkManager.getInstance(this).enqueueUniquePeriodicWork(
                    "dailymind-tick", ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Throwable t) {
            // 定时任务不影响主功能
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
        webView.loadUrl(appBaseUrl + "?t=" + token + "&share=1");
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
            prefs.edit().putString("shares", "[]").apply();
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (backendReady && !handleIntent(intent, false)) {
            webView.loadUrl(appBaseUrl + "?t=" + token);
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == Activity.RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        if (requestCode == MIGRATION_DIR_REQUEST) {
            final Uri treeUri = (resultCode == Activity.RESULT_OK && data != null) ? data.getData() : null;
            final File dataDir = new File(getFilesDir(), "dailymind");
            if (treeUri != null) {
                try {
                    int flags = data.getFlags() & (Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    getContentResolver().takePersistableUriPermission(treeUri, flags);
                } catch (Exception ignored) {
                }
            }
            new Thread(new Runnable() {
                @Override
                public void run() {
                    if (treeUri != null && !DataMigrator.alreadyMigrated(dataDir)) {
                        DataMigrator.migrateFromSaf(MainActivity.this, treeUri, dataDir);
                    }
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            startBackendAndLoad();
                        }
                    });
                }
            }).start();
            return;
        }
        if (requestCode == SAVE_FILE_REQUEST) {
            final Uri targetUri = (resultCode == Activity.RESULT_OK && data != null) ? data.getData() : null;
            final String payload = pendingSaveBase64;
            final String name = pendingSaveName;
            pendingSaveBase64 = null;
            if (targetUri == null || payload == null) {
                notifySaveResult(false, "已取消保存");
                return;
            }
            new Thread(new Runnable() {
                @Override
                public void run() {
                    boolean ok = false;
                    String message;
                    try {
                        byte[] bytes = android.util.Base64.decode(payload, android.util.Base64.DEFAULT);
                        java.io.OutputStream out = getContentResolver().openOutputStream(targetUri, "w");
                        if (out == null) throw new IOException("打不开保存位置");
                        try {
                            out.write(bytes);
                            out.flush();
                        } finally {
                            out.close();
                        }
                        ok = true;
                        message = "备份已保存：" + name;
                    } catch (Throwable t) {
                        message = "没有保存成功，请换个位置再试一次";
                    }
                    final boolean saved = ok;
                    final String text = message;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            notifySaveResult(saved, text);
                        }
                    });
                }
            }).start();
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private void notifySaveResult(final boolean ok, final String message) {
        if (webView == null) return;
        try {
            String payload = "window.__dmSaveFileResult && window.__dmSaveFileResult("
                    + (ok ? "true" : "false") + "," + JSONObject.quote(message == null ? "" : message) + ")";
            webView.evaluateJavascript(payload, null);
        } catch (Throwable ignored) {
        }
    }

    private void startSaveFile(String fileName, String base64Data, String mimeType) {
        if (pendingSaveBase64 != null) {
            notifySaveResult(false, "上一次保存还没完成，请稍等");
            return;
        }
        if (base64Data == null || base64Data.isEmpty()) {
            notifySaveResult(false, "没有可保存的内容");
            return;
        }
        String safeName = fileName == null
                ? "backup.dmbackup"
                : fileName.replaceAll("[\\\\/\\x00-\\x1F:*?\"<>|]", "_");
        if (safeName.isEmpty()) safeName = "backup.dmbackup";
        pendingSaveBase64 = base64Data;
        pendingSaveName = safeName;
        try {
            Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
            intent.addCategory(Intent.CATEGORY_OPENABLE);
            intent.setType(mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType);
            intent.putExtra(Intent.EXTRA_TITLE, safeName);
            startActivityForResult(intent, SAVE_FILE_REQUEST);
        } catch (Throwable t) {
            pendingSaveBase64 = null;
            notifySaveResult(false, "打不开系统保存窗口，请更新应用后再试");
        }
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        String url = webView.getUrl();
        if (url != null && url.startsWith("file:///android_asset/offline.html")) {
            finish();
            return;
        }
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

    private class Bridge {
        @JavascriptInterface
        public String consumeShares() {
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
            return "2.0";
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
        public void retry() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startBackendAndLoad();
                }
            });
        }

        /** 让 JS 把导出的备份字节交回原生，由用户用系统文件选择器选保存位置（SAF）。 */
        @JavascriptInterface
        public void saveFile(final String fileName, final String base64Data, final String mimeType) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    startSaveFile(fileName, base64Data, mimeType);
                }
            });
        }

        /** 语音输入：开始听（没有麦克风权限时会触发系统申请）。 */
        @JavascriptInterface
        public void voiceStart() {
            if (voiceController != null) voiceController.startListening();
        }

        /** 语音输入：提前结束识别（尽量返回已识别的文字）。 */
        @JavascriptInterface
        public void voiceStop() {
            if (voiceController != null) voiceController.stopListening();
        }

        /** 语音输入：取消识别，不产生结果。 */
        @JavascriptInterface
        public void voiceCancel() {
            if (voiceController != null) voiceController.cancelListening();
        }

        /** 返回 JSON：识别服务 / 播报 / 麦克风权限 / 语言，供前端判断降级。 */
        @JavascriptInterface
        public String voiceState() {
            return voiceController != null ? voiceController.voiceState() : "{\"recognizer\":false,\"tts\":false,\"permission\":\"unknown\",\"language\":\"zh-CN\"}";
        }

        /** 预热语音播报（TextToSpeech 初始化）。 */
        @JavascriptInterface
        public void ensureTts() {
            if (voiceController != null) voiceController.ensureTts();
        }

        /** 语音播报：读出一段最终回复文本。 */
        @JavascriptInterface
        public void speak(final String text) {
            if (voiceController != null) voiceController.speak(text);
        }

        /** 停止播报。 */
        @JavascriptInterface
        public void stopSpeak() {
            if (voiceController != null) voiceController.stopSpeak();
        }

        /** 打开应用设置页（麦克风被永久拒绝时引导授权）。 */
        @JavascriptInterface
        public void openAppSettings() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        Intent intent = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                                Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Throwable ignored) {
                    }
                }
            });
        }

        /** 播报是否可用（"true"/"false"）。 */
        @JavascriptInterface
        public String ttsAvailable() {
            return (voiceController != null && voiceController.isTtsAvailable()) ? "true" : "false";
        }

        /** 语音识别服务是否可用（"true"/"false"）。 */
        @JavascriptInterface
        public String voiceAvailable() {
            return (voiceController != null && voiceController.isRecognitionAvailable()) ? "true" : "false";
        }

        // 别名，贴合前端更直白的命名。
        @JavascriptInterface
        public void startListening() {
            voiceStart();
        }

        @JavascriptInterface
        public void stopListening() {
            voiceStop();
        }

        // ---- 内置离线语音（sherpa-onnx 多说话人）----

        /** 离线语音模型是否已加载好（"true"/"false"）。 */
        @JavascriptInterface
        public String packAvailable() {
            return (offlineTts != null && offlineTts.isAvailable()) ? "true" : "false";
        }

        /** 返回 4 个推荐音色的 JSON 数组：[{id,name,sid,sampleRate}]。 */
        @JavascriptInterface
        public String voicePackList() {
            return offlineTts != null ? offlineTts.voicePackList() : "[]";
        }

        /** 选中一个音色（id 来自 voicePackList）。 */
        @JavascriptInterface
        public void setVoicePack(final String id) {
            if (offlineTts != null) offlineTts.setVoicePack(id);
        }

        /** 设置离线语音语速（0.5–2.0，字符串形式的浮点数）。 */
        @JavascriptInterface
        public void setVoiceSpeed(final String speed) {
            if (offlineTts == null) return;
            try {
                offlineTts.setSpeed(Float.parseFloat(String.valueOf(speed).trim()));
            } catch (Throwable ignored) {
            }
        }

        /** 用离线语音朗读；没加载好 / 合成失败时自动回退系统 TextToSpeech。 */
        @JavascriptInterface
        public void speakPack(final String text) {
            if (offlineTts != null) offlineTts.speak(text);
        }

        /** 停止离线语音播报。 */
        @JavascriptInterface
        public void stopPack() {
            if (offlineTts != null) offlineTts.stopPack();
        }

        /** 试听某个音色（id 来自 voicePackList）。 */
        @JavascriptInterface
        public void previewPack(final String id) {
            if (offlineTts != null) offlineTts.previewPack(id);
        }
    }
}
