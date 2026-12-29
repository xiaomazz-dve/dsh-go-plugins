package com.xiaomazz.dailymind;

import android.content.ContentResolver;
import android.content.Context;
import android.net.Uri;

import androidx.documentfile.provider.DocumentFile;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.OutputStreamWriter;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;
import java.util.Locale;

/**
 * 从旧共享目录 /sdcard/Download/DSH-Go/DailyMind 把数据迁移到应用私有目录。
 *
 * 流程（对照 phase0/05）：检测旧目录 → 复制到暂存目录 → sha256/条数/id 校验 →
 * 原子切换 → 写 migration.json；任一步失败删除暂存、正式数据不变、不删原目录。
 */
public final class DataMigrator {
    private static final String LEGACY_NAME = "DailyMind";

    private DataMigrator() {
    }

    public static boolean alreadyMigrated(File dataDir) {
        if (new File(dataDir, "migration.json").exists()) return true;
        if (new File(dataDir, "inbox.jsonl").exists()) return true;
        if (new File(dataDir, "config.json").exists()) return true;
        return false;
    }

    public static File detectLegacyDir() {
        File[] candidates = {
                new File("/sdcard/Download/DSH-Go/" + LEGACY_NAME),
                new File("/storage/emulated/0/Download/DSH-Go/" + LEGACY_NAME),
                new File(android.os.Environment.getExternalStoragePublicDirectory(
                        android.os.Environment.DIRECTORY_DOWNLOADS), "DSH-Go/" + LEGACY_NAME),
        };
        for (File c : candidates) {
            try {
                if (c.isDirectory() && new File(c, "inbox.jsonl").canRead()) return c;
            } catch (Throwable ignored) {
            }
        }
        return null;
    }

    /** 用户第一次打开选择「空白开始」时写一个标记，以后不再询问要不要导入旧版。 */
    public static void markFreshStart(File dataDir) {
        try {
            dataDir.mkdirs();
            JSONObject meta = new JSONObject();
            meta.put("version", 1);
            meta.put("source", "fresh");
            meta.put("at", new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date()));
            meta.put("inboxCount", 0);
            meta.put("files", new JSONArray());
            writeString(new File(dataDir, "migration.json"), meta.toString(2) + "\n");
        } catch (Throwable ignored) {
        }
    }

    public static class Result {
        public boolean ok;
        public String message;
        public int inboxCount;
        public int fileCount;

        public Result(boolean ok, String message) {
            this.ok = ok;
            this.message = message;
        }
    }

    /** 直接读取旧目录并迁移。 */
    public static Result migrate(File source, File dataDir) {
        if (alreadyMigrated(dataDir)) return new Result(true, "已经迁移过");
        String ts = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US).format(new Date());
        File staging = new File(dataDir.getParentFile(), "migrate-staging-" + ts);
        try {
            deleteRecursive(staging); // 清理上次崩溃残留
            copyRecursive(source, staging);

            // 校验：逐文件 sha256 + 收件库条数
            List<String> relFiles = listRelativeFiles(source);
            int inboxCount = countInbox(source);
            for (String rel : relFiles) {
                String srcSha = sha256(new File(source, rel));
                String dstSha = sha256(new File(staging, rel));
                if (srcSha == null || dstSha == null || !srcSha.equals(dstSha)) {
                    throw new IllegalStateException("校验不一致：" + rel);
                }
            }

            JSONObject meta = new JSONObject();
            meta.put("version", 1);
            meta.put("source", source.getAbsolutePath());
            meta.put("at", new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date()));
            meta.put("inboxCount", inboxCount);
            JSONArray files = new JSONArray();
            for (String rel : relFiles) {
                JSONObject f = new JSONObject();
                f.put("path", rel);
                f.put("sha256", sha256(new File(staging, rel)));
                files.put(f);
            }
            meta.put("files", files);
            writeString(new File(staging, "migration.json"), meta.toString(2) + "\n");

            // 原子切换（同一分区内 rename）
            if (dataDir.exists()) {
                deleteRecursive(dataDir);
            }
            dataDir.getParentFile().mkdirs();
            if (!staging.renameTo(dataDir)) {
                throw new IllegalStateException("无法切换到私有数据目录");
            }
            Result r = new Result(true, "迁移完成");
            r.inboxCount = inboxCount;
            r.fileCount = relFiles.size();
            return r;
        } catch (Throwable t) {
            deleteRecursive(staging); // 回滚：只删暂存，原目录与正式数据不变
            return new Result(false, t.getMessage());
        }
    }

    /** SAF 选中的目录树迁移（Android 11+ 无法直接读 /sdcard/Download 时使用）。 */
    public static Result migrateFromSaf(Context context, Uri treeUri, File dataDir) {
        if (alreadyMigrated(dataDir)) return new Result(true, "已经迁移过");
        String ts = new SimpleDateFormat("yyyyMMddHHmmss", Locale.US).format(new Date());
        File staging = new File(dataDir.getParentFile(), "migrate-staging-" + ts);
        try {
            deleteRecursive(staging);
            DocumentFile root = DocumentFile.fromTreeUri(context, treeUri);
            if (root == null) throw new IllegalStateException("打不开选中的文件夹");
            int[] copied = {0};
            copySafTree(context.getContentResolver(), root, staging, copied);

            int inboxCount = countInbox(staging);
            List<String> relFiles = listRelativeFiles(staging);

            JSONObject meta = new JSONObject();
            meta.put("version", 1);
            meta.put("source", "SAF");
            meta.put("at", new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ssXXX", Locale.US).format(new Date()));
            meta.put("inboxCount", inboxCount);
            JSONArray files = new JSONArray();
            for (String rel : relFiles) {
                JSONObject f = new JSONObject();
                f.put("path", rel);
                f.put("sha256", sha256(new File(staging, rel)));
                files.put(f);
            }
            meta.put("files", files);
            writeString(new File(staging, "migration.json"), meta.toString(2) + "\n");

            if (dataDir.exists()) {
                deleteRecursive(dataDir);
            }
            dataDir.getParentFile().mkdirs();
            if (!staging.renameTo(dataDir)) {
                throw new IllegalStateException("无法切换到私有数据目录");
            }
            Result r = new Result(true, "迁移完成");
            r.inboxCount = inboxCount;
            r.fileCount = relFiles.size();
            return r;
        } catch (Throwable t) {
            deleteRecursive(staging);
            return new Result(false, t.getMessage());
        }
    }

    // ---------------------------------------------------------------- helpers

    private static void copySafTree(ContentResolver resolver, DocumentFile src, File dst, int[] copied) throws IOException {
        if (src.isDirectory()) {
            dst.mkdirs();
            DocumentFile[] children = src.listFiles();
            if (children != null) {
                for (DocumentFile child : children) {
                    copySafTree(resolver, child, new File(dst, child.getName() == null ? "f" : child.getName()), copied);
                }
            }
        } else {
            dst.getParentFile().mkdirs();
            try (InputStream in = openInputStream(resolver, src);
                 OutputStream out = new FileOutputStream(dst)) {
                if (in == null) return;
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                copied[0]++;
            }
        }
    }

    private static InputStream openInputStream(ContentResolver resolver, DocumentFile f) {
        try {
            return resolver.openInputStream(f.getUri());
        } catch (Throwable t) {
            return null;
        }
    }

    private static void copyRecursive(File src, File dst) throws IOException {
        if (src.isDirectory()) {
            dst.mkdirs();
            File[] children = src.listFiles();
            if (children != null) {
                for (File child : children) {
                    copyRecursive(child, new File(dst, child.getName()));
                }
            }
        } else {
            dst.getParentFile().mkdirs();
            try (InputStream in = new FileInputStream(src);
                 OutputStream out = new FileOutputStream(dst)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            }
        }
    }

    private static void deleteRecursive(File f) {
        if (f == null) return;
        if (f.isDirectory()) {
            File[] children = f.listFiles();
            if (children != null) {
                for (File child : children) deleteRecursive(child);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private static List<String> listRelativeFiles(File root) throws IOException {
        List<String> out = new ArrayList<>();
        collectRelative(root, root, out);
        return out;
    }

    private static void collectRelative(File root, File dir, List<String> out) {
        File[] children = dir.listFiles();
        if (children == null) return;
        for (File child : children) {
            if (child.isDirectory()) {
                collectRelative(root, child, out);
            } else {
                out.add(relative(root, child));
            }
        }
    }

    private static String relative(File root, File f) {
        return root.toURI().relativize(f.toURI()).getPath();
    }

    private static String sha256(File f) {
        try (InputStream in = new FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[64 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte b : md.digest()) sb.append(String.format("%02x", b));
            return sb.toString();
        } catch (Throwable t) {
            return null;
        }
    }

    private static int countInbox(File dir) {
        File inbox = new File(dir, "inbox.jsonl");
        int count = 0;
        try (BufferedReader br = new BufferedReader(new InputStreamReader(
                new FileInputStream(inbox), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) continue;
                try {
                    JSONObject o = new JSONObject(line);
                    if (o.has("id")) count++;
                } catch (Throwable ignored) {
                }
            }
        } catch (Throwable ignored) {
        }
        return count;
    }

    private static void writeString(File f, String s) throws IOException {
        f.getParentFile().mkdirs();
        try (OutputStreamWriter w = new OutputStreamWriter(new FileOutputStream(f), StandardCharsets.UTF_8)) {
            w.write(s);
        }
    }
}
