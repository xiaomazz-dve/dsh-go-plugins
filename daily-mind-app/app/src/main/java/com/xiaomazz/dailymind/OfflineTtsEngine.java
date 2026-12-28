package com.xiaomazz.dailymind;

import android.app.Activity;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioTrack;

import com.k2fsa.sherpa.onnx.GeneratedAudio;
import com.k2fsa.sherpa.onnx.OfflineTts;
import com.k2fsa.sherpa.onnx.OfflineTtsConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig;
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * 内置离线语音（sherpa-onnx + vits-icefall-zh-aishell3 多说话人）。
 *
 * 模型在 CI/本地构建前下载并解压到 app/src/main/assets/tts/（不进 git）；
 * 首次使用时把 assets 拷到 filesDir/tts/（ONNX Runtime 需要真实文件路径），再交给 sherpa-onnx 加载。
 * 合成结果用 AudioTrack 以 PCM 播放；合成失败 / 模型没加载好时，通过 {@link Fallback} 回退系统 TextToSpeech。
 */
public class OfflineTtsEngine {
    /** 把 JS 表达式交给 WebView 执行；由 MainActivity 实现。 */
    public interface Listener {
        void runJs(String expression);
    }

    /** 离线语音失败时回退到系统 TTS；由 MainActivity 实现。 */
    public interface Fallback {
        void speakSystem(String text);
    }

    private static final String ASSET_DIR = "tts";
    private static final String PREVIEW_TEXT = "你好，我是你的AI助手，可以帮你导入记录、整理内容、管理待办。";
    private static final int MAX_SYNTH_CHARS = 500;

    // 4 个推荐音色（sid 为 vits-icefall-zh-aishell3 的发音人 0–173）。
    // 注意：性别/气质标签是依据官方示例暂定的占位，需真机用 previewPack 试听后最终确认。
    private static final String[] PACK_NAMES = {"温柔女声", "知性女声", "沉稳男声", "元气男声"};
    private static final int[] PACK_SIDS = {10, 33, 21, 45};
    private static final int MODEL_SAMPLE_RATE = 8000;

    private final Activity activity;
    private final Listener listener;
    private final Fallback fallback;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Object trackLock = new Object();
    private final AtomicBoolean stopPlayback = new AtomicBoolean(false);

    private volatile OfflineTts tts;
    private volatile boolean loading = false;
    private volatile boolean loaded = false;
    private volatile int currentSid = PACK_SIDS[0];
    private volatile float speed = 1.0f;
    private volatile AudioTrack track;
    private volatile boolean destroyed = false;

    public OfflineTtsEngine(Activity activity, Listener listener, Fallback fallback) {
        this.activity = activity;
        this.listener = listener;
        this.fallback = fallback;
    }

    // ------------------------------------------------------------------ 能力
    public boolean isAvailable() {
        return loaded && tts != null;
    }

    public String voicePackList() {
        try {
            JSONArray arr = new JSONArray();
            for (int i = 0; i < PACK_NAMES.length; i++) {
                JSONObject o = new JSONObject();
                o.put("id", String.valueOf(i));
                o.put("name", PACK_NAMES[i]);
                o.put("sid", PACK_SIDS[i]);
                o.put("sampleRate", MODEL_SAMPLE_RATE);
                arr.put(o);
            }
            return arr.toString();
        } catch (Exception e) {
            return "[]";
        }
    }

    public void setVoicePack(String id) {
        int sid = sidOf(id);
        if (sid >= 0) currentSid = sid;
    }

    /** 语速：0.5–2.0，默认 1.0。 */
    public void setSpeed(float s) {
        if (s >= 0.5f && s <= 2.0f) speed = s;
    }

    private int sidOf(String id) {
        try {
            int i = Integer.parseInt(String.valueOf(id).trim());
            if (i >= 0 && i < PACK_SIDS.length) return PACK_SIDS[i];
        } catch (Exception ignored) {
        }
        return -1;
    }

    // ------------------------------------------------------------------ 合成 + 播放
    /** 用当前音色朗读；离线没准备好 / 合成失败时自动回退系统 TTS。 */
    public void speak(String text) {
        String s = clean(text);
        if (s.isEmpty()) return;
        if (!isAvailable()) {
            ensureLoaded();
            fallbackToSystem(s, "离线语音还没准备好，先用系统语音读给你听。");
            return;
        }
        synthesize(s, currentSid);
    }

    /** 试听某个音色（不改变当前选中的音色）。 */
    public void previewPack(String id) {
        int sid = sidOf(id);
        if (sid < 0) return;
        String s = clean(PREVIEW_TEXT);
        if (!isAvailable()) {
            ensureLoaded();
            fallbackToSystem(s, "离线语音还没准备好，先用系统语音试听。");
            return;
        }
        synthesize(s, sid);
    }

    private void synthesize(final String text, final int sid) {
        if (tts == null) {
            fallbackToSystem(text, "离线语音没加载好，已用系统语音。");
            return;
        }
        stopPlayback.set(false);
        emitState("speaking");
        executor.submit(new Runnable() {
            @Override public void run() {
                try {
                    GeneratedAudio audio = tts.generate(text, sid, speed);
                    float[] samples = audio.getSamples();
                    int sr = audio.getSampleRate();
                    if (samples == null || samples.length == 0) {
                        throw new RuntimeException("empty samples");
                    }
                    playPcm(toPcm16(samples), sr > 0 ? sr : MODEL_SAMPLE_RATE);
                    emitState("idle");
                    emitTtsDone();
                } catch (Throwable ex) {
                    emitState("idle");
                    fallbackToSystem(text, "离线语音合成失败，已用系统语音。");
                }
            }
        });
    }

    private void fallbackToSystem(String text, String hint) {
        emitPackError(hint);
        if (fallback != null) {
            try {
                fallback.speakSystem(text);
            } catch (Throwable ignored) {
            }
        }
    }

    // ------------------------------------------------------------------ 加载
    public void ensureLoaded() {
        if (destroyed || loaded || loading) return;
        loading = true;
        executor.submit(new Runnable() {
            @Override public void run() {
                try {
                    File dir = modelDir();
                    if (!modelReady(dir)) {
                        copyAssets(dir);
                    }
                    // 注意：Android 版 AAR 是 Kotlin API（data class，没有 Java builder）。
                    // 所有字段都有默认值 → 可以用无参构造 + setter。
                    OfflineTtsVitsModelConfig vits = new OfflineTtsVitsModelConfig();
                    vits.setModel(new File(dir, "model.onnx").getAbsolutePath());
                    vits.setTokens(new File(dir, "tokens.txt").getAbsolutePath());
                    vits.setLexicon(new File(dir, "lexicon.txt").getAbsolutePath());
                    OfflineTtsModelConfig modelConfig = new OfflineTtsModelConfig();
                    modelConfig.setVits(vits);
                    modelConfig.setNumThreads(2);
                    modelConfig.setDebug(false);
                    OfflineTtsConfig config = new OfflineTtsConfig();
                    config.setModel(modelConfig);
                    config.setRuleFsts(ruleFsts(dir));
                    // Kotlin 构造：OfflineTts(assetManager, config)；传 null 表示用文件路径加载
                    OfflineTts t = new OfflineTts(null, config);
                    if (t.sampleRate() <= 0) {
                        try { t.release(); } catch (Throwable ignored) {}
                        throw new RuntimeException("sample rate is 0");
                    }
                    if (destroyed) {
                        try { t.release(); } catch (Throwable ignored) {}
                        return;
                    }
                    tts = t;
                    loaded = true;
                    emitPackState("ready");
                } catch (Throwable ex) {
                    loaded = false;
                    emitPackState("unavailable");
                } finally {
                    loading = false;
                }
            }
        });
    }

    private File modelDir() {
        return new File(activity.getFilesDir(), "tts");
    }

    private boolean modelReady(File dir) {
        File model = new File(dir, "model.onnx");
        return model.isFile() && model.length() > 0;
    }

    private String ruleFsts(File dir) {
        StringBuilder sb = new StringBuilder();
        for (String name : new String[]{"phone.fst", "date.fst", "number.fst"}) {
            File f = new File(dir, name);
            if (f.isFile() && f.length() > 0) {
                if (sb.length() > 0) sb.append(',');
                sb.append(f.getAbsolutePath());
            }
        }
        return sb.toString();
    }

    /** 把 assets/tts/ 下的模型文件拷到 filesDir/tts/（首次使用，约 29MB）。 */
    private void copyAssets(File dir) {
        try {
            if (!dir.exists() && !dir.mkdirs()) return;
            String[] children = activity.getAssets().list(ASSET_DIR);
            if (children == null || children.length == 0) return;
            for (String name : children) {
                File dest = new File(dir, name);
                if (dest.isFile() && dest.length() > 0) continue;
                try (InputStream in = activity.getAssets().open(ASSET_DIR + "/" + name);
                     FileOutputStream out = new FileOutputStream(dest)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                    out.flush();
                } catch (Exception ignored) {
                }
            }
        } catch (Exception ignored) {
        }
    }

    // ------------------------------------------------------------------ 播放（AudioTrack）
    private void playPcm(short[] pcm, int sampleRate) {
        int minBuffer = AudioTrack.getMinBufferSize(
                sampleRate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT);
        int bufferSize = Math.max(minBuffer, 8192);
        AudioTrack t = new AudioTrack.Builder()
                .setAudioAttributes(new AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
                        .build())
                .setAudioFormat(new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(sampleRate)
                        .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                        .build())
                .setBufferSizeInBytes(bufferSize)
                .setTransferMode(AudioTrack.MODE_STREAM)
                .build();
        synchronized (trackLock) {
            if (stopPlayback.get()) {
                t.release();
                return;
            }
            track = t;
        }
        try {
            t.play();
            int offset = 0;
            while (offset < pcm.length) {
                if (stopPlayback.get()) break;
                int n = Math.min(4096, pcm.length - offset);
                int written = t.write(pcm, offset, n);
                if (written < 0) break;
                offset += written;
            }
            t.stop();
        } catch (Throwable ignored) {
        } finally {
            try { t.release(); } catch (Throwable ignored) {}
            synchronized (trackLock) {
                if (track == t) track = null;
            }
        }
    }

    public void stopPack() {
        stopPlayback.set(true);
        synchronized (trackLock) {
            if (track != null) {
                try { track.stop(); } catch (Throwable ignored) {}
            }
        }
        emitState("idle");
    }

    // ------------------------------------------------------------------ 生命周期
    public void onPause() {
        stopPack();
    }

    public void destroy() {
        destroyed = true;
        stopPack();
        executor.submit(new Runnable() {
            @Override public void run() {
                if (tts != null) {
                    try { tts.release(); } catch (Throwable ignored) {}
                    tts = null;
                }
                loaded = false;
            }
        });
        executor.shutdown();
    }

    // ------------------------------------------------------------------ 工具
    private String clean(String text) {
        String s = String.valueOf(text == null ? "" : text);
        s = s.replaceAll("\\s+", " ").trim();
        if (s.length() > MAX_SYNTH_CHARS) s = s.substring(0, MAX_SYNTH_CHARS);
        return s;
    }

    private short[] toPcm16(float[] samples) {
        short[] out = new short[samples.length];
        for (int i = 0; i < samples.length; i++) {
            float x = samples[i];
            if (x > 1.0f) x = 1.0f;
            else if (x < -1.0f) x = -1.0f;
            out[i] = (short) (x * 32767.0f);
        }
        return out;
    }

    // ------------------------------------------------------------------ 回发 JS
    private void emitState(String state) { emit("onState", state); }
    private void emitTtsDone() { emit("onTtsDone"); }
    private void emitPackState(String state) { emit("onPackState", state); }
    private void emitPackError(String message) { emit("onPackError", message); }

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
