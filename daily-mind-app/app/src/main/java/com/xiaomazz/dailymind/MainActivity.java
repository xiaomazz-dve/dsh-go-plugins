package com.xiaomazz.dailymind;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.view.Surface;
import android.view.TextureView;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;

import com.chaquo.python.Python;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.IOException;
import java.net.ServerSocket;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 今日大脑（独立版）主界面：启动内嵌 Python 后台，用 WebView 加载本机页面。 */
public class MainActivity extends Activity {
    private static final String PREFS = "daily_mind_app";
    private static final int FILE_CHOOSER_REQUEST = 1001;
    private static final int MIGRATION_DIR_REQUEST = 1002;
    private static final int SAVE_FILE_REQUEST = 1003;
    private static final String PREF_CLIPBOARD_WATCH = "clipboard_watch";
    private static final String PREF_CLIPBOARD_LAST = "clipboard_last_url";
    private static final long CLIPBOARD_CHECK_DELAY_MS = 300L;
    private static final long CLIPBOARD_CHECK_MIN_INTERVAL_MS = 800L;
    private static final long CLIPBOARD_PASTE_WAIT_MS = 800L;
    private static final Pattern CLIPBOARD_URL_PATTERN = Pattern.compile("https?://[^\\s]+");
    private static final String CLIPBOARD_URL_TRAILING = ".,;:!?\"'，。；：！？、。";

    private WebView webView;
    private ValueCallback<Uri[]> filePathCallback;
    private int port;
    private String token;
    private String appBaseUrl;
    private boolean backendReady = false;
    private boolean backendStarting = false;
    private View firstRunLayer = null;
    private boolean splashDone = false;
    private boolean backendFailed = false;
    private boolean appLoaded = false;
    private FrameLayout splashLayer;
    private TextureView splashVideo;
    private MediaPlayer splashPlayer;
    private Surface splashSurface;
    private ImageView splashLast;
    private boolean splashHidden = false;
    private String pendingSaveBase64 = null;
    private String pendingSaveName = "backup.dmbackup";
    private volatile boolean appForeground = false;
    private volatile String lastPushedClipboardUrl = null;
    private long lastClipboardCheckAt = 0L;
    private final Runnable clipboardCheckRunnable = new Runnable() {
        @Override
        public void run() {
            runClipboardCheck();
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.parseColor("#112A53"));
            getWindow().setNavigationBarColor(Color.parseColor("#112A53"));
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
                    hideSplashLayer();
                    view.clearHistory();
                    view.loadUrl("file:///android_asset/offline.html");
                }
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (url != null && url.startsWith("http://127.0.0.1:")) {
                    hideSplashLayer();
                    view.evaluateJavascript(
                            "window.__dshSharePing && window.__dshSharePing();", null);
                    scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS);
                }
            }
        });
        FrameLayout root = new FrameLayout(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        buildSplashLayer();
        root.addView(splashLayer, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        setContentView(root);

        initPortToken();
        beginStartup();
    }

    /** 开场动画：原生 TextureView 播放用户提供的视频，无播放器控件；点一下可跳过。 */
    private void buildSplashLayer() {
        splashLayer = new FrameLayout(this);
        splashLayer.setBackgroundColor(Color.parseColor("#122B54"));
        splashLayer.setClickable(true);
        splashLayer.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finishSplash();
            }
        });

        splashLast = new ImageView(this);
        splashLast.setScaleType(ImageView.ScaleType.FIT_CENTER);
        splashLast.setImageResource(R.drawable.splash_last);
        splashLast.setVisibility(View.GONE);
        splashLayer.addView(splashLast, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));

        boolean animate = true;
        try {
            float scale = Settings.Global.getFloat(getContentResolver(),
                    Settings.Global.ANIMATOR_DURATION_SCALE, 1f);
            animate = scale != 0f;
        } catch (Throwable ignored) {
        }
        if (!animate) {
            finishSplash();
            return;
        }

        // 用 TextureView 播放：画面画在普通视图层里，不会被 WebView 盖住（VideoView 的 SurfaceView 在这台手机上会被盖住，只剩蓝底）。
        splashVideo = new TextureView(this);
        splashVideo.setOpaque(true);
        splashLayer.addView(splashVideo, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        splashVideo.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                finishSplash();
            }
        });
        splashVideo.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override
            public void onSurfaceTextureAvailable(SurfaceTexture surfaceTexture, int width, int height) {
                startSplashVideo(surfaceTexture);
            }

            @Override
            public void onSurfaceTextureSizeChanged(SurfaceTexture surfaceTexture, int width, int height) {
            }

            @Override
            public boolean onSurfaceTextureDestroyed(SurfaceTexture surfaceTexture) {
                return true;
            }

            @Override
            public void onSurfaceTextureUpdated(SurfaceTexture surfaceTexture) {
            }
        });
    }

    /** 画面出来后开始播放；不需要用户点，也没有系统播放器按钮。 */
    private void startSplashVideo(SurfaceTexture surfaceTexture) {
        if (splashDone || splashPlayer != null) return;
        try {
            splashSurface = new Surface(surfaceTexture);
            splashPlayer = MediaPlayer.create(this, R.raw.splash);
            if (splashPlayer == null) {
                finishSplash();
                return;
            }
            splashPlayer.setLooping(false);
            splashPlayer.setSurface(splashSurface);
            splashPlayer.setOnCompletionListener(new MediaPlayer.OnCompletionListener() {
                @Override
                public void onCompletion(MediaPlayer mp) {
                    finishSplash();
                }
            });
            splashPlayer.setOnErrorListener(new MediaPlayer.OnErrorListener() {
                @Override
                public boolean onError(MediaPlayer mp, int what, int extra) {
                    finishSplash();
                    return true;
                }
            });
            splashPlayer.start();
        } catch (Throwable t) {
            finishSplash();
        }
    }

    /** 开场视频播完 / 被点掉 / 出错：停在最后一帧；后台没好就一直停着。 */
    private void finishSplash() {
        if (splashDone) return;
        splashDone = true;
        showSplashLastFrame();
        navigateAfterSplash();
    }

    private void stopSplashPlayer() {
        try {
            if (splashPlayer != null) {
                splashPlayer.setOnCompletionListener(null);
                splashPlayer.setOnErrorListener(null);
                try {
                    splashPlayer.stop();
                } catch (Throwable ignored) {
                }
                splashPlayer.release();
            }
        } catch (Throwable ignored) {
        }
        splashPlayer = null;
        try {
            if (splashSurface != null) splashSurface.release();
        } catch (Throwable ignored) {
        }
        splashSurface = null;
    }

    private void showSplashLastFrame() {
        stopSplashPlayer();
        try {
            if (splashVideo != null) splashVideo.setVisibility(View.GONE);
        } catch (Throwable ignored) {
        }
        if (splashLast != null) splashLast.setVisibility(View.VISIBLE);
    }

    private void hideSplashLayer() {
        if (splashHidden) return;
        splashHidden = true;
        stopSplashPlayer();
        if (splashLayer != null) splashLayer.setVisibility(View.GONE);
        if (Build.VERSION.SDK_INT >= 21) {
            getWindow().setStatusBarColor(Color.parseColor("#F7F5F0"));
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
            getWindow().setNavigationBarColor(Color.parseColor("#FFFFFF"));
        }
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

    /**
     * 第一次启动（还没有任何私有数据）时不出系统权限弹窗，先在应用内让用户选择：
     * 空白开始，或主动选择「导入旧版数据」。已有数据的用户直接启动。
     */
    private void beginStartup() {
        final File dataDir = new File(getFilesDir(), "dailymind");
        new Thread(new Runnable() {
            @Override
            public void run() {
                if (!DataMigrator.alreadyMigrated(dataDir)) {
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            showFirstRunChoice(dataDir);
                        }
                    });
                    return;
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

    private void showFirstRunChoice(final File dataDir) {
        if (firstRunLayer != null || backendReady || backendStarting) return;
        if (splashLayer == null || !(splashLayer.getParent() instanceof ViewGroup)) return;
        final float d = getResources().getDisplayMetrics().density;
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER);
        box.setBackgroundColor(Color.parseColor("#F7F5F0"));
        box.setPadding((int) (28 * d), (int) (24 * d), (int) (28 * d), (int) (24 * d));
        box.setClickable(true);

        TextView title = new TextView(this);
        title.setText("今日大脑");
        title.setTextSize(24);
        title.setTextColor(Color.parseColor("#1E2430"));
        title.setGravity(Gravity.CENTER);
        box.addView(title, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        TextView desc = new TextView(this);
        desc.setText("第一次使用\n\n如果手机里还有旧版今日大脑的数据，可以导入。\n想从头开始，就直接进入空白版。");
        desc.setTextSize(15);
        desc.setTextColor(Color.parseColor("#5A6475"));
        desc.setGravity(Gravity.CENTER);
        desc.setLineSpacing(0, 1.25f);
        LinearLayout.LayoutParams descParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        descParams.topMargin = (int) (18 * d);
        box.addView(desc, descParams);

        TextView importBtn = new TextView(this);
        importBtn.setText("导入旧版数据");
        importBtn.setTextSize(16);
        importBtn.setTextColor(Color.parseColor("#1F5C55"));
        importBtn.setGravity(Gravity.CENTER);
        importBtn.setPadding(0, (int) (14 * d), 0, (int) (14 * d));
        importBtn.setBackground(outlinePill("#FFFFFF", "#C9D3D0", d));
        importBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideFirstRunChoice();
                beginLegacyImport(dataDir);
            }
        });
        LinearLayout.LayoutParams importParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        importParams.topMargin = (int) (30 * d);
        box.addView(importBtn, importParams);

        TextView blankBtn = new TextView(this);
        blankBtn.setText("空白开始");
        blankBtn.setTextSize(16);
        blankBtn.setTextColor(Color.WHITE);
        blankBtn.setGravity(Gravity.CENTER);
        blankBtn.setPadding(0, (int) (14 * d), 0, (int) (14 * d));
        blankBtn.setBackground(pill("#1F5C55", 14, d));
        blankBtn.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                hideFirstRunChoice();
                DataMigrator.markFreshStart(dataDir);
                startBackendAndLoad();
            }
        });
        LinearLayout.LayoutParams blankParams = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        blankParams.topMargin = (int) (12 * d);
        box.addView(blankBtn, blankParams);

        firstRunLayer = box;
        ViewGroup parent = (ViewGroup) splashLayer.getParent();
        parent.addView(firstRunLayer, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
        firstRunLayer.bringToFront();
    }

    private GradientDrawable pill(String color, float radiusDp, float density) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(Color.parseColor(color));
        g.setCornerRadius(radiusDp * density);
        return g;
    }

    private GradientDrawable outlinePill(String fill, String stroke, float density) {
        GradientDrawable g = pill(fill, 14, density);
        g.setStroke((int) density, Color.parseColor(stroke));
        return g;
    }

    private void hideFirstRunChoice() {
        if (firstRunLayer == null) return;
        try {
            ViewGroup parent = (ViewGroup) firstRunLayer.getParent();
            if (parent != null) parent.removeView(firstRunLayer);
        } catch (Throwable ignored) {
        }
        firstRunLayer = null;
    }

    /**
     * 用户主动点了「导入旧版数据」才走迁移：旧目录能直接读就迁移，否则由用户
     * 用系统的文件夹选择器选中旧数据目录；取消或失败就从空白开始。
     */
    private void beginLegacyImport(final File dataDir) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                if (Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager()) {
                    final File legacy = DataMigrator.detectLegacyDir();
                    if (legacy != null) {
                        final DataMigrator.Result r = DataMigrator.migrate(legacy, dataDir);
                        if (r != null && r.ok) {
                            runOnUiThread(new Runnable() {
                                @Override
                                public void run() {
                                    startBackendAndLoad();
                                }
                            });
                            return;
                        }
                    }
                }
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        launchSafPicker();
                    }
                });
            }
        }).start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        appForeground = true;
        scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS);
    }

    @Override
    protected void onPause() {
        appForeground = false;
        try {
            View decor = getWindow() == null ? null : getWindow().getDecorView();
            if (decor != null) decor.removeCallbacks(clipboardCheckRunnable);
        } catch (Throwable ignored) {
        }
        super.onPause();
    }

    /**
     * Android 10+ 读取剪贴板需要窗口焦点：回到应用后等焦点稳定一点再检查。
     * 未开启监听时 scheduleClipboardCheck 直接返回，不会碰 ClipboardManager。
     */
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (hasFocus) {
            scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS);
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
                    PythonRuntime.ensureStarted(MainActivity.this);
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
        backendFailed = !ok;
        navigateAfterSplash();
    }

    /** 开场动画结束后再进入应用；后台还没加载完就停在动画最后一帧等它。 */
    private void navigateAfterSplash() {
        if (!splashDone) return;
        if (backendFailed) {
            hideSplashLayer();
            webView.loadUrl("file:///android_asset/offline.html");
            return;
        }
        if (!backendReady || appLoaded) return;
        appLoaded = true;
        // 开场最后一帧继续盖着，等应用页面加载完成再揭开（onPageFinished）。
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
        if (appLoaded && backendReady && !handleIntent(intent, false)) {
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
                    if (!DataMigrator.alreadyMigrated(dataDir)) {
                        DataMigrator.markFreshStart(dataDir);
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

    private boolean isClipboardWatchEnabled() {
        try {
            return getSharedPreferences(PREFS, MODE_PRIVATE)
                    .getBoolean(PREF_CLIPBOARD_WATCH, false);
        } catch (Throwable t) {
            return false;
        }
    }

    private void clearClipboardRuntimeState() {
        lastPushedClipboardUrl = null;
        lastClipboardCheckAt = 0L;
    }

    private String loadLastPushedClipboardUrl() {
        String value = lastPushedClipboardUrl;
        if (value != null) return value;
        try {
            value = getSharedPreferences(PREFS, MODE_PRIVATE)
                    .getString(PREF_CLIPBOARD_LAST, "");
        } catch (Throwable t) {
            value = "";
        }
        if (value == null) value = "";
        lastPushedClipboardUrl = value;
        return value;
    }

    /** 前台检查入口：未开启监听时在这里就返回，绝不读取剪贴板。 */
    private void scheduleClipboardCheck(final long delayMs) {
        if (!isClipboardWatchEnabled()) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    scheduleClipboardCheck(delayMs);
                }
            });
            return;
        }
        try {
            View decor = getWindow() == null ? null : getWindow().getDecorView();
            if (decor == null) return;
            decor.removeCallbacks(clipboardCheckRunnable);
            decor.postDelayed(clipboardCheckRunnable, delayMs);
        } catch (Throwable ignored) {
        }
    }

    /** 仅在应用位于前台、页面已加载且窗口有焦点时检查一次剪贴板。 */
    private void runClipboardCheck() {
        if (!isClipboardWatchEnabled()) return;
        if (!appForeground) return;
        if (!appLoaded || !splashHidden || webView == null) return;
        if (!hasWindowFocus()) return;
        long now = SystemClock.elapsedRealtime();
        if (lastClipboardCheckAt > 0L
                && now - lastClipboardCheckAt < CLIPBOARD_CHECK_MIN_INTERVAL_MS) {
            return;
        }
        lastClipboardCheckAt = now;
        String text = readClipboardTextSafe();
        if (text == null || text.isEmpty()) return;
        String url = extractClipboardUrl(text);
        if (url.isEmpty()) return;
        if (url.equals(loadLastPushedClipboardUrl())) return;
        lastPushedClipboardUrl = url;
        try {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putString(PREF_CLIPBOARD_LAST, url).apply();
        } catch (Throwable ignored) {
        }
        pushClipboardUrl(url);
    }

    /** 从剪贴板文本里取第一个 http/https 链接；没有链接返回空串。 */
    private static String extractClipboardUrl(String text) {
        if (text == null || text.isEmpty()) return "";
        try {
            Matcher matcher = CLIPBOARD_URL_PATTERN.matcher(text);
            if (!matcher.find()) return "";
            String url = matcher.group();
            int end = url.length();
            while (end > 0) {
                char last = url.charAt(end - 1);
                if (CLIPBOARD_URL_TRAILING.indexOf(last) >= 0) {
                    end--;
                    continue;
                }
                if (last == ')' || last == ']' || last == '}') {
                    char open = last == ')' ? '(' : (last == ']' ? '[' : '{');
                    int opens = 0;
                    int closes = 0;
                    for (int i = 0; i < end; i++) {
                        char ch = url.charAt(i);
                        if (ch == open) opens++;
                        else if (ch == last) closes++;
                    }
                    if (closes > opens) {
                        end--;
                        continue;
                    }
                }
                break;
            }
            url = url.substring(0, end);
            int scheme = url.indexOf("://");
            if (scheme <= 0 || scheme + 3 >= url.length()) return "";
            return url;
        } catch (Throwable t) {
            return "";
        }
    }

    /** 把链接推给页面；必须在主线程调用，只在应用页面已加载时推。 */
    private void pushClipboardUrl(final String url) {
        if (url == null || url.isEmpty()) return;
        if (!isClipboardWatchEnabled()) return;
        if (!appLoaded || !splashHidden || webView == null) return;
        if (Looper.myLooper() != Looper.getMainLooper()) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    pushClipboardUrl(url);
                }
            });
            return;
        }
        try {
            String current = webView.getUrl();
            if (current == null || !current.startsWith("http://127.0.0.1:")) return;
            String js = "window.__dmClipboard && window.__dmClipboard("
                    + JSONObject.quote(url) + ")";
            webView.evaluateJavascript(js, null);
        } catch (Throwable ignored) {
        }
    }

    /** 读取剪贴板：主线程直接读；其它线程（JS Bridge 线程）切到主线程并限时等待。 */
    private String readClipboardTextSafe() {
        if (Looper.myLooper() == Looper.getMainLooper()) {
            return readClipboardTextOnMainThread();
        }
        final AtomicReference<String> result = new AtomicReference<String>("");
        final CountDownLatch latch = new CountDownLatch(1);
        try {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    try {
                        result.set(readClipboardTextOnMainThread());
                    } catch (Throwable t) {
                        result.set("");
                    } finally {
                        latch.countDown();
                    }
                }
            });
        } catch (Throwable t) {
            return "";
        }
        try {
            if (!latch.await(CLIPBOARD_PASTE_WAIT_MS, TimeUnit.MILLISECONDS)) return "";
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return "";
        }
        String value = result.get();
        return value == null ? "" : value;
    }

    private String readClipboardTextOnMainThread() {
        try {
            ClipboardManager manager =
                    (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) return "";
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() <= 0) return "";
            ClipData.Item item = clip.getItemAt(0);
            if (item == null) return "";
            CharSequence text = null;
            try {
                text = item.getText();
            } catch (Throwable ignored) {
            }
            if (text == null) {
                try {
                    text = item.coerceToText(this);
                } catch (Throwable ignored) {
                }
            }
            return text == null ? "" : text.toString();
        } catch (Throwable t) {
            return "";
        }
    }

    @Override
    public void onBackPressed() {
        if (splashLayer != null && !splashHidden) {
            finish();
            return;
        }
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
            try {
                return MainActivity.this.getPackageManager()
                        .getPackageInfo(MainActivity.this.getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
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

        /** 剪贴板监听开关：默认关闭。 */
        @JavascriptInterface
        public boolean getClipboardWatch() {
            return isClipboardWatchEnabled();
        }

        @JavascriptInterface
        public void setClipboardWatch(final boolean enabled) {
            SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
            if (!enabled) {
                prefs.edit()
                        .putBoolean(PREF_CLIPBOARD_WATCH, false)
                        .remove(PREF_CLIPBOARD_LAST)
                        .apply();
                clearClipboardRuntimeState();
                return;
            }
            prefs.edit().putBoolean(PREF_CLIPBOARD_WATCH, true).apply();
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    scheduleClipboardCheck(CLIPBOARD_CHECK_DELAY_MS);
                }
            });
        }

        /** 手动点「粘贴剪贴板」时读取当前剪贴板文本；空或不可读返回空串。 */
        @JavascriptInterface
        public String getClipboardText() {
            try {
                return readClipboardTextSafe();
            } catch (Throwable t) {
                return "";
            }
        }

    }
}
