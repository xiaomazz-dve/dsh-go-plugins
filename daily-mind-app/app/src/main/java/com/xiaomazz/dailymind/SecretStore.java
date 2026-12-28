package com.xiaomazz.dailymind;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * API Key 安全存储：用 Android Keystore 里的 AES-256-GCM 密钥加密，密文存 SharedPreferences。
 * 只有密文落盘；Python 侧只能拿到内存明文。方法名用 snake_case，便于 Chaquopy 代理给 Python 调用。
 */
public final class SecretStore {
    private static final String ANDROID_KEYSTORE = "AndroidKeyStore";
    private static final String KEY_ALIAS = "dailymind_model_api_key";
    private static final String PREFS = "daily_mind_secret";
    private static final String PREF_KEY = "encrypted";

    private final Context context;

    public SecretStore(Context context) {
        this.context = context.getApplicationContext();
    }

    /** 给 Python 调用：返回内存明文，不落明文。 */
    public String get_api_key() {
        String enc = prefs().getString(PREF_KEY, null);
        if (enc == null || enc.isEmpty()) return "";
        try {
            return decrypt(enc);
        } catch (Throwable t) {
            return "";
        }
    }

    /** 给 Python 调用：保存/清除 Key（写 Keystore 加密后的密文）。 */
    public void set_api_key(String key) {
        if (key == null || key.isEmpty()) {
            prefs().edit().remove(PREF_KEY).apply();
            return;
        }
        try {
            prefs().edit().putString(PREF_KEY, encrypt(key)).apply();
        } catch (Throwable t) {
            // 加密失败就丢弃，绝不落明文
        }
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private SecretKey getKey() throws Exception {
        KeyStore ks = KeyStore.getInstance(ANDROID_KEYSTORE);
        ks.load(null);
        if (ks.containsAlias(KEY_ALIAS)) {
            return (SecretKey) ks.getKey(KEY_ALIAS, null);
        }
        KeyGenerator kg = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE);
        kg.init(new KeyGenParameterSpec.Builder(KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setRandomizedEncryptionRequired(true)
                .build());
        return kg.generateKey();
    }

    private String encrypt(String plain) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, getKey());
        byte[] iv = cipher.getIV();
        byte[] ct = cipher.doFinal(plain.getBytes(StandardCharsets.UTF_8));
        byte[] out = new byte[iv.length + ct.length];
        System.arraycopy(iv, 0, out, 0, iv.length);
        System.arraycopy(ct, 0, out, iv.length, ct.length);
        return Base64.encodeToString(out, Base64.NO_WRAP);
    }

    private String decrypt(String b64) throws Exception {
        byte[] all = Base64.decode(b64, Base64.NO_WRAP);
        byte[] iv = new byte[12];
        System.arraycopy(all, 0, iv, 0, 12);
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE, getKey(), new GCMParameterSpec(128, iv));
        byte[] pt = cipher.doFinal(all, 12, all.length - 12);
        return new String(pt, StandardCharsets.UTF_8);
    }
}
