package com.xiaomazz.dailymind;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.speech.RecognitionListener;
import android.speech.RecognizerIntent;
import android.speech.SpeechRecognizer;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Locale;

/**
 * 语音输入（SpeechRecognizer）+ 语音播报（TextToSpeech）封装。
 *
 * 语音只负责「听」和「读」，和打字共用同一条 /agent/chat 管线；写操作永远在屏幕上点按确认。
 * 识别 / 播报都必须在主线程创建和调用，这里统一 post 到主线程，回调也统一在主线程发出。
 */
public class VoiceController {
    /** 把一段 JS 表达式交给 WebView 执行；由 MainActivity 实现。 */
    public interface Listener {
        void runJs(String expression);
    }

    private static final String UTTERANCE_ID = "dm-reply";

    private final Activity activity;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private volatile SpeechRecognizer recognizer;
    private volatile boolean listening = false;
    private volatile TextToSpeech tts;
    private volatile boolean ttsReady = false;
    private volatile boolean destroyed = false;

    public VoiceController(Activity activity, Listener listener) {
        this.activity = activity;
        this.listener = listener;
    }

    // ------------------------------------------------------------------ 能力
    public boolean isRecognitionAvailable() {
        return SpeechRecognizer.isRecognitionAvailable(activity);
    }

    public boolean isTtsAvailable() {
        return ttsReady;
    }

    /** 返回 JSON：识别服务 / 播报 / 麦克风权限 / 识别语言。同步查询，供 JS 判断降级。 */
    public String voiceState() {
        try {
            JSONObject o = new JSONObject();
            o.put("recognizer", isRecognitionAvailable());
            o.put("tts", ttsReady);
            o.put("permission", permissionState());
            o.put("language", "zh-CN");
            return o.toString();
        } catch (Exception e) {
            return "{\"recognizer\":false,\"tts\":false,\"permission\":\"unknown\",\"language\":\"zh-CN\"}";
        }
    }

    private String permissionState() {
        if (android.os.Build.VERSION.SDK_INT < 23) return "granted";
        try {
            int granted = activity.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO);
            return granted == android.content.pm.PackageManager.PERMISSION_GRANTED ? "granted" : "denied";
        } catch (Throwable t) {
            return "unknown";
        }
    }

    // ------------------------------------------------------------------ 识别
    public void startListening() {
        main.post(new Runnable() {
            @Override public void run() { startListeningOnMain(); }
        });
    }

    private void startListeningOnMain() {
        if (destroyed) return;
        if (!isRecognitionAvailable()) {
            emitState("unavailable");
            emitError(0, "这台手机没有可用的语音识别服务，请直接打字。");
            return;
        }
        if (android.os.Build.VERSION.SDK_INT >= 23) {
            try {
                int granted = activity.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO);
                if (granted != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                    // 触发系统权限弹窗；结果经 MainActivity.onRequestPermissionsResult 回传
                    activity.requestPermissions(
                            new String[]{android.Manifest.permission.RECORD_AUDIO},
                            MainActivity.REQUEST_RECORD_AUDIO);
                    return;
                }
            } catch (Throwable ignored) {
            }
        }
        doStart();
    }

    private void doStart() {
        if (listening) return;
        ensureRecognizer();
        if (recognizer == null) {
            emitError(0, "语音服务没准备好，请直接打字。");
            return;
        }
        listening = true;
        Intent intent = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, "zh-CN");
        intent.putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true);
        intent.putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1);
        intent.putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, activity.getPackageName());
        emitState("listening");
        try {
            recognizer.startListening(intent);
        } catch (Throwable t) {
            listening = false;
            emitError(0, "语音服务启动失败，请直接打字。");
            emitState("idle");
        }
    }

    /** 提前结束识别（尽量返回已识别的文字）。 */
    public void stopListening() {
        main.post(new Runnable() {
            @Override public void run() {
                if (recognizer != null && listening) {
                    try { recognizer.stopListening(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    /** 取消识别，不产生结果。 */
    public void cancelListening() {
        main.post(new Runnable() {
            @Override public void run() { cancelListeningOnMain(); }
        });
    }

    private void cancelListeningOnMain() {
        if (recognizer != null) {
            try { recognizer.cancel(); } catch (Throwable ignored) {}
        }
        listening = false;
        emitState("idle");
    }

    /** 麦克风权限申请结果回传。 */
    public void onPermissionResult(final boolean granted) {
        main.post(new Runnable() {
            @Override public void run() {
                if (granted) {
                    doStart();
                } else {
                    listening = false;
                    boolean forever = false;
                    try {
                        if (android.os.Build.VERSION.SDK_INT >= 23) {
                            forever = !activity.shouldShowRequestPermissionRationale(
                                    android.Manifest.permission.RECORD_AUDIO);
                        }
                    } catch (Throwable ignored) {
                    }
                    emitPermission(forever ? "denied-forever" : "denied");
                    emitError(9, forever
                            ? "没有麦克风权限，请到设置里打开；也可以直接打字。"
                            : "没有麦克风权限，无法语音提问；你可以直接打字。");
                    emitState("idle");
                }
            }
        });
    }

    private void ensureRecognizer() {
        if (recognizer != null) return;
        try {
            recognizer = SpeechRecognizer.createSpeechRecognizer(activity);
            recognizer.setRecognitionListener(recognitionListener);
        } catch (Throwable t) {
            recognizer = null;
        }
    }

    // ------------------------------------------------------------------ 播报
    public void ensureTts() {
        if (destroyed) return;
        main.post(new Runnable() {
            @Override public void run() {
                if (destroyed || tts != null) return;
                try {
                    tts = new TextToSpeech(activity, new TextToSpeech.OnInitListener() {
                        @Override public void onInit(int status) {
                            if (status == TextToSpeech.SUCCESS) {
                                int res = tts.setLanguage(Locale.CHINA);
                                ttsReady = res != TextToSpeech.LANG_MISSING_DATA
                                        && res != TextToSpeech.LANG_NOT_SUPPORTED;
                                if (ttsReady) {
                                    try {
                                        tts.setSpeechRate(1.0f);
                                        tts.setOnUtteranceProgressListener(new UtteranceProgressListener() {
                                            @Override public void onStart(String utteranceId) {}
                                            @Override public void onDone(String utteranceId) { emitTtsDone(); }
                                            @Override public void onError(String utteranceId) { emitTtsDone(); }
                                        });
                                    } catch (Throwable ignored) {
                                    }
                                }
                            } else {
                                ttsReady = false;
                            }
                            emitState("tts-ready");
                        }
                    });
                } catch (Throwable t) {
                    tts = null;
                    ttsReady = false;
                    emitState("tts-ready");
                }
            }
        });
    }

    public void speak(final String text) {
        final String s = text == null ? "" : text.trim();
        if (s.isEmpty()) return;
        main.post(new Runnable() {
            @Override public void run() {
                if (destroyed || tts == null || !ttsReady) return;
                emitState("speaking");
                try {
                    // QUEUE_FLUSH：新播报打断旧播报，不排队念旧内容
                    if (android.os.Build.VERSION.SDK_INT >= 21) {
                        tts.speak(s, TextToSpeech.QUEUE_FLUSH, null, UTTERANCE_ID);
                    } else {
                        tts.speak(s, TextToSpeech.QUEUE_FLUSH, null);
                    }
                } catch (Throwable ignored) {
                }
            }
        });
    }

    public void stopSpeak() {
        main.post(new Runnable() {
            @Override public void run() {
                if (tts != null) {
                    try { tts.stop(); } catch (Throwable ignored) {}
                }
                emitState("idle");
            }
        });
    }

    // ------------------------------------------------------------------ 生命周期
    public void onPause() {
        main.post(new Runnable() {
            @Override public void run() {
                if (recognizer != null && listening) {
                    try { recognizer.cancel(); } catch (Throwable ignored) {}
                }
                listening = false;
                if (tts != null) {
                    try { if (tts.isSpeaking()) tts.stop(); } catch (Throwable ignored) {}
                }
            }
        });
    }

    public void destroy() {
        main.post(new Runnable() {
            @Override public void run() {
                destroyed = true;
                listening = false;
                if (recognizer != null) {
                    try {
                        recognizer.setRecognitionListener(null);
                        recognizer.destroy();
                    } catch (Throwable ignored) {}
                    recognizer = null;
                }
                if (tts != null) {
                    try { tts.shutdown(); } catch (Throwable ignored) {}
                    tts = null;
                    ttsReady = false;
                }
            }
        });
    }

    // ------------------------------------------------------------------ 识别回调
    private final RecognitionListener recognitionListener = new RecognitionListener() {
        @Override public void onReadyForSpeech(Bundle params) { emitState("listening"); }
        @Override public void onBeginningOfSpeech() { emitState("recognizing"); }
        @Override public void onRmsChanged(float rmsdB) {}
        @Override public void onBufferReceived(byte[] buffer) {}
        @Override public void onEndOfSpeech() { listening = false; emitState("recognizing"); }
        @Override public void onError(int error) {
            listening = false;
            emitState("idle");
            emitError(error, null);
        }
        @Override public void onResults(Bundle results) {
            listening = false;
            String text = bestResult(results);
            emitState("idle");
            if (text.isEmpty()) {
                emitError(SpeechRecognizer.ERROR_NO_MATCH, null);
            } else {
                emitResult(text);
            }
        }
        @Override public void onPartialResults(Bundle partialResults) {
            String text = bestResult(partialResults);
            if (!text.isEmpty()) emitPartial(text);
        }
        @Override public void onEvent(int eventType, Bundle params) {}
    };

    private String bestResult(Bundle bundle) {
        if (bundle == null) return "";
        ArrayList<String> matches = bundle.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION);
        if (matches == null || matches.isEmpty()) return "";
        return matches.get(0) == null ? "" : matches.get(0);
    }

    // ------------------------------------------------------------------ 错误码 → 人话
    private String errorMessage(int code) {
        switch (code) {
            case SpeechRecognizer.ERROR_NETWORK_TIMEOUT: return "语音识别连不上服务，请检查网络；也可以直接打字。";
            case SpeechRecognizer.ERROR_NETWORK: return "语音识别连不上网络服务，请检查网络；也可以直接打字。";
            case SpeechRecognizer.ERROR_AUDIO: return "没有录到声音，请再试一次，或直接打字。";
            case SpeechRecognizer.ERROR_SERVER: return "语音识别服务出错，请稍后再试，或直接打字。";
            case SpeechRecognizer.ERROR_CLIENT: return "语音服务异常，请重开应用再试，或直接打字。";
            case SpeechRecognizer.ERROR_SPEECH_TIMEOUT: return "没听清（没等到声音），再说一次，或直接打字。";
            case SpeechRecognizer.ERROR_NO_MATCH: return "没听清，再说一次，或直接打字。";
            case SpeechRecognizer.ERROR_RECOGNIZER_BUSY: return "语音服务正忙，稍后再试，或直接打字。";
            case SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS: return "没有麦克风权限，请到设置里打开，或直接打字。";
            case 10: return "语音识别不支持中文，请直接打字。"; // ERROR_LANGUAGE_UNAVAILABLE
            case 12: return "这台手机的语音识别不支持中文，请直接打字。"; // ERROR_LANGUAGE_NOT_SUPPORTED
            default: return "语音识别出错了，请直接打字。";
        }
    }

    // ------------------------------------------------------------------ 回发 JS
    private void emitResult(String text) { emit("onResult", text); }
    private void emitPartial(String text) { emit("onPartial", text); }
    private void emitError(int code, String messageOverride) {
        emit("onError", String.valueOf(code), messageOverride != null ? messageOverride : errorMessage(code));
    }
    private void emitState(String state) { emit("onState", state); }
    private void emitPermission(String p) { emit("onPermission", p); }
    private void emitTtsDone() { emit("onTtsDone"); }

    private void emit(String method, String... args) {
        if (listener == null) return;
        StringBuilder sb = new StringBuilder("window.__dmVoice && window.__dmVoice.");
        sb.append(method).append('(');
        for (int i = 0; i < args.length; i++) {
            if (i > 0) sb.append(',');
            sb.append(JSONObject.quote(args[i]));
        }
        sb.append(");");
        try {
            listener.runJs(sb.toString());
        } catch (Throwable ignored) {
        }
    }
}
