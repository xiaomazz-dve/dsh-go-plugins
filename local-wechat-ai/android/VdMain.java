package vd;

import android.content.Context;
import android.graphics.PixelFormat;
import android.hardware.display.DisplayManager;
import android.hardware.display.VirtualDisplay;
import android.media.Image;
import android.media.ImageReader;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.util.DisplayMetrics;
import android.view.Display;

import java.io.File;
import java.io.FileWriter;

public class VdMain {
    static final String BASE = "/data/local/tmp";
    static final String NAME = "minivd";

    // PUBLIC | OWN_CONTENT_ONLY | SUPPORTS_TOUCH | ROTATES_WITH_CONTENT
    // | TRUSTED | OWN_DISPLAY_GROUP | ALWAYS_UNLOCKED
    static final int FLAGS = (1 << 0) | (1 << 3) | (1 << 6) | (1 << 7)
            | (1 << 10) | (1 << 11) | (1 << 12);
    static volatile int frames = 0;

    static void pokePower(int displayId) {
        try {
            Class<?> sm = Class.forName("android.os.ServiceManager");
            IBinder binder = (IBinder) sm.getMethod("getService", String.class)
                    .invoke(null, "power");
            Object power = Class.forName("android.os.IPowerManager$Stub")
                    .getMethod("asInterface", IBinder.class).invoke(null, binder);
            Class.forName("android.os.IPowerManager")
                    .getMethod("userActivity", int.class, long.class, int.class, int.class)
                    .invoke(power, displayId, SystemClock.uptimeMillis(), 0, 0);
        } catch (Throwable t) {
            System.out.println("POKE_FAIL " + t);
        }
    }

    public static void main(final String[] args) {
        Context ctx = null;
        try {
            Looper.prepareMainLooper();
            Class<?> at = Class.forName("android.app.ActivityThread");
            Object thread = at.getMethod("systemMain").invoke(null);
            Context sys = (Context) at.getMethod("getSystemContext").invoke(thread);
            try {
                ctx = sys.createPackageContext("com.android.shell",
                        Context.CONTEXT_INCLUDE_CODE | Context.CONTEXT_IGNORE_SECURITY);
                System.out.println("SHELL_CTX_OK " + ctx.getPackageName());
            } catch (Throwable e) {
                System.out.println("SHELL_CTX_FAIL " + e);
                ctx = sys;
            }
        } catch (Throwable t) {
            System.out.println("CTX_FAIL " + t);
            t.printStackTrace(System.out);
        }
        try {
            work(ctx);
        } catch (Throwable e) {
            System.out.println("FATAL: " + e);
            e.printStackTrace(System.out);
        }
    }

    static void work(Context ctx) throws Exception {
        if (ctx == null) return;
        DisplayManager dm = (DisplayManager) ctx.getSystemService(Context.DISPLAY_SERVICE);
        Display display = dm.getDisplay(Display.DEFAULT_DISPLAY);
        DisplayMetrics metrics = new DisplayMetrics();
        display.getRealMetrics(metrics);
        final int w = metrics.widthPixels;
        final int h = metrics.heightPixels;
        final int dpi = metrics.densityDpi;
        System.out.println("METRICS " + w + "x" + h + "@" + dpi + " flags=" + FLAGS);

        ImageReader reader = ImageReader.newInstance(w, h, PixelFormat.RGBA_8888, 2);
        HandlerThread ht = new HandlerThread("img");
        ht.start();
        reader.setOnImageAvailableListener(new ImageReader.OnImageAvailableListener() {
            public void onImageAvailable(ImageReader r) {
                Image img = null;
                try {
                    img = r.acquireLatestImage();
                    if (img != null) frames++;
                } catch (Throwable e) {
                } finally {
                    if (img != null) img.close();
                }
            }
        }, new Handler(ht.getLooper()));

        VirtualDisplay vd = dm.createVirtualDisplay(NAME, w, h, dpi,
                reader.getSurface(), FLAGS, null, null);
        if (vd == null) {
            System.out.println("VD_NULL");
            return;
        }
        int id = vd.getDisplay().getDisplayId();
        System.out.println("VD_CREATED id=" + id + " flags=" + FLAGS);

        FileWriter fw = new FileWriter(BASE + "/vdisplay.state");
        fw.write("display=" + id + "\npid=" + android.os.Process.myPid() + "\nflags=" + FLAGS + "\n");
        fw.close();
        System.out.println("VD_READY display=" + id);

        File stop = new File(BASE + "/vdisplay.stop");
        long lastPoke = 0;
        while (!stop.exists()) {
            long now = SystemClock.uptimeMillis();
            if (now - lastPoke >= 2000) {
                pokePower(id);
                lastPoke = now;
            }
            Thread.sleep(250);
        }
        stop.delete();
        vd.release();
        File st = new File(BASE + "/vdisplay.state");
        st.delete();
        System.out.println("VD_STOPPED");
    }
}
