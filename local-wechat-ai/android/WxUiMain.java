package wxui;

import android.accessibilityservice.AccessibilityServiceInfo;
import android.content.Context;
import android.graphics.Rect;
import android.os.Bundle;
import android.os.HandlerThread;
import android.os.Looper;
import android.util.Base64;
import android.util.SparseArray;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.accessibility.AccessibilityWindowInfo;

import java.io.BufferedWriter;
import java.io.FileOutputStream;
import java.io.OutputStreamWriter;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;

/**
 * Shell-UID UiAutomation helper for WeChat on the hidden virtual display.
 *
 * The stock uiautomator on this phone only sees the display that has input
 * focus and reads the whole primary display tree.  This helper registers its
 * own UiAutomation, uses getWindowsOnAllDisplays() so it can read the virtual
 * display even while the physical screen is locked, and uses ACTION_SET_TEXT
 * for Chinese input without depending on the active keyboard.
 */
public final class WxUiMain {
    private static final String WECHAT_PACKAGE = "com.tencent.mm";
    private static final int MAX_NODES = 5000;
    private static final int MAX_DEPTH = 80;

    private static Class<?> uiAutomationClass;
    private static Object uiAutomation;
    private static HandlerThread automationThread;
    private static Method getWindowsOnAllDisplays;

    public static void main(String[] args) {
        Looper.prepareMainLooper();
        int exit = 0;
        try {
            if (args.length < 2) {
                throw new IllegalArgumentException(
                        "usage: dump DISPLAY FILE | settext DISPLAY BASE64 [MINY MAXY] | info [DISPLAY]");
            }
            String command = args[0];
            int display = Integer.parseInt(args[1]);
            connectUiAutomation();
            if ("dump".equals(command)) {
                if (args.length < 3) {
                    throw new IllegalArgumentException("dump requires an output file");
                }
                dump(display, args[2]);
            } else if ("settext".equals(command)) {
                if (args.length < 3) {
                    throw new IllegalArgumentException("settext requires base64 text");
                }
                int minY = args.length > 3 ? Integer.parseInt(args[3]) : 0;
                int maxY = args.length > 4 ? Integer.parseInt(args[4]) : Integer.MAX_VALUE;
                if (!setText(display, args[2], minY, maxY)) {
                    exit = 3;
                }
            } else if ("info".equals(command)) {
                printInfo(display);
            } else {
                throw new IllegalArgumentException("unknown command: " + command);
            }
        } catch (Throwable error) {
            System.err.println("WXUI_ERROR " + error);
            error.printStackTrace(System.err);
            exit = 1;
        } finally {
            disconnectUiAutomation();
        }
        System.exit(exit);
    }

    private static void connectUiAutomation() throws Exception {
        uiAutomationClass = Class.forName("android.app.UiAutomation");
        Class<?> connectionClass = Class.forName("android.app.UiAutomationConnection");
        Object connection = connectionClass.getDeclaredConstructor().newInstance();
        automationThread = new HandlerThread("wxui");
        automationThread.start();
        Looper looper = automationThread.getLooper();

        Constructor<?> constructor = findConstructor(looper, connection);
        if (constructor == null) {
            StringBuilder signatures = new StringBuilder();
            for (Constructor<?> candidate : uiAutomationClass.getDeclaredConstructors()) {
                signatures.append("\n  ").append(candidate);
            }
            throw new IllegalStateException("No usable UiAutomation constructor:" + signatures);
        }
        constructor.setAccessible(true);
        uiAutomation = constructor.newInstance(constructorArgs(constructor, looper, connection));

        int connectFlags = 0;
        try {
            connectFlags = uiAutomationClass
                    .getField("FLAG_DONT_SUPPRESS_ACCESSIBILITY_SERVICES")
                    .getInt(null);
        } catch (Throwable ignored) {
            // Older builds do not expose the flag; connect() still works.
        }
        try {
            Method connect = uiAutomationClass.getMethod("connect", int.class);
            connect.setAccessible(true);
            connect.invoke(uiAutomation, connectFlags);
        } catch (NoSuchMethodException missingIntConnect) {
            Method connect = uiAutomationClass.getMethod("connect");
            connect.setAccessible(true);
            connect.invoke(uiAutomation);
        }

        AccessibilityServiceInfo info = null;
        try {
            Method getInfo = uiAutomationClass.getMethod("getServiceInfo");
            getInfo.setAccessible(true);
            Object current = getInfo.invoke(uiAutomation);
            if (current instanceof AccessibilityServiceInfo) {
                info = (AccessibilityServiceInfo) current;
            }
        } catch (Throwable ignored) {
            // Fall back to a fresh info object below.
        }
        if (info == null) {
            info = new AccessibilityServiceInfo();
        }

        int serviceFlags = 0;
        for (String fieldName : new String[] {
                "FLAG_RETRIEVE_INTERACTIVE_WINDOWS",
                "FLAG_INCLUDE_NOT_IMPORTANT_VIEWS",
                "FLAG_REPORT_VIEW_IDS"}) {
            try {
                serviceFlags |= AccessibilityServiceInfo.class.getField(fieldName).getInt(null);
            } catch (Throwable ignored) {
                // Keep going; the flags are additive.
            }
        }
        try {
            Field flags = AccessibilityServiceInfo.class.getField("flags");
            flags.setInt(info, info.flags | serviceFlags);
        } catch (Throwable ignored) {
            // setServiceInfo() below will report any real failure.
        }
        try {
            Method setInfo = uiAutomationClass.getMethod(
                    "setServiceInfo", AccessibilityServiceInfo.class);
            setInfo.setAccessible(true);
            setInfo.invoke(uiAutomation, info);
        } catch (Throwable error) {
            // The service is already connected; some ROMs reject this setter
            // but still deliver windows.  Keep the error visible.
            System.err.println("WXUI_SERVICE_INFO " + error);
        }

        try {
            getWindowsOnAllDisplays = uiAutomationClass.getMethod("getWindowsOnAllDisplays");
            getWindowsOnAllDisplays.setAccessible(true);
        } catch (NoSuchMethodException missing) {
            getWindowsOnAllDisplays = null;
        }
        // Let the accessibility connection bind and deliver its first state.
        Thread.sleep(450);
    }

    private static Constructor<?> findConstructor(Looper looper, Object connection) {
        Constructor<?> withLooper = null;
        Constructor<?> withContext = null;
        Constructor<?> withDisplay = null;
        for (Constructor<?> candidate : uiAutomationClass.getDeclaredConstructors()) {
            Class<?>[] parameters = candidate.getParameterTypes();
            if (parameters.length == 2
                    && parameters[0].isAssignableFrom(Looper.class)
                    && parameters[1].isInstance(connection)) {
                withLooper = candidate;
            } else if (parameters.length == 2
                    && Context.class.isAssignableFrom(parameters[0])
                    && parameters[1].isInstance(connection)) {
                withContext = candidate;
            } else if (parameters.length == 3
                    && parameters[0] == int.class
                    && parameters[1].isAssignableFrom(Looper.class)
                    && parameters[2].isInstance(connection)) {
                withDisplay = candidate;
            }
        }
        if (withLooper != null) {
            return withLooper;
        }
        if (withDisplay != null) {
            return withDisplay;
        }
        return withContext;
    }

    private static Object[] constructorArgs(
            Constructor<?> constructor, Looper looper, Object connection) throws Exception {
        Class<?>[] parameters = constructor.getParameterTypes();
        if (parameters.length == 2) {
            if (parameters[0].isAssignableFrom(Looper.class)) {
                return new Object[] {looper, connection};
            }
            return new Object[] {systemContext(), connection};
        }
        return new Object[] {0, looper, connection};
    }

    private static Context systemContext() throws Exception {
        Class<?> activityThread = Class.forName("android.app.ActivityThread");
        Object thread = activityThread.getMethod("systemMain").invoke(null);
        return (Context) activityThread.getMethod("getSystemContext").invoke(thread);
    }

    private static void disconnectUiAutomation() {
        if (uiAutomation != null) {
            try {
                Method disconnect = uiAutomationClass.getMethod("disconnect");
                disconnect.setAccessible(true);
                disconnect.invoke(uiAutomation);
            } catch (Throwable ignored) {
                // Process exit cleans it up anyway.
            }
        }
        if (automationThread != null) {
            try {
                automationThread.quitSafely();
            } catch (Throwable ignored) {
                // Best effort only.
            }
        }
    }

    private static List<AccessibilityWindowInfo> windowsForDisplay(int display)
            throws Exception {
        List<AccessibilityWindowInfo> result = new ArrayList<>();
        if (getWindowsOnAllDisplays == null) {
            return result;
        }
        for (int attempt = 0; attempt < 15; attempt++) {
            Object all = getWindowsOnAllDisplays.invoke(uiAutomation);
            if (all instanceof SparseArray) {
                SparseArray<?> sparse = (SparseArray<?>) all;
                for (int i = 0; i < sparse.size(); i++) {
                    if (sparse.keyAt(i) != display) {
                        continue;
                    }
                    Object value = sparse.valueAt(i);
                    if (value instanceof List) {
                        for (Object item : (List<?>) value) {
                            if (item instanceof AccessibilityWindowInfo) {
                                result.add((AccessibilityWindowInfo) item);
                            }
                        }
                    }
                    break;
                }
            }
            if (!result.isEmpty()) {
                return result;
            }
            Thread.sleep(120);
        }
        return result;
    }

    private static void dump(int display, String outputPath) throws Exception {
        List<AccessibilityWindowInfo> windows = windowsForDisplay(display);
        int[] nodeCount = new int[] {0};
        int windowCount = 0;
        BufferedWriter writer = new BufferedWriter(new OutputStreamWriter(
                new FileOutputStream(outputPath), "UTF-8"));
        try {
            writer.write("<?xml version='1.0' encoding='UTF-8' standalone='yes' ?>\n");
            writer.write("<hierarchy rotation=\"0\">\n");
            for (AccessibilityWindowInfo window : windows) {
                if (window == null) {
                    continue;
                }
                AccessibilityNodeInfo root = null;
                try {
                    root = window.getRoot();
                } catch (Throwable ignored) {
                    // Window disappeared during enumeration.
                }
                if (root == null) {
                    continue;
                }
                windowCount++;
                writeNode(root, writer, nodeCount, 0, 0);
            }
            writer.write("</hierarchy>\n");
        } finally {
            writer.close();
        }
        System.out.println("WXUI_DUMP_OK windows=" + windowCount + " nodes=" + nodeCount[0]
                + " output=" + outputPath);
    }

    private static void writeNode(
            AccessibilityNodeInfo node,
            BufferedWriter writer,
            int[] nodeCount,
            int depth,
            int yOffset)
            throws Exception {
        if (node == null || nodeCount[0] >= MAX_NODES || depth > MAX_DEPTH) {
            return;
        }
        nodeCount[0]++;

        Rect bounds = new Rect();
        try {
            node.getBoundsInScreen(bounds);
        } catch (Throwable ignored) {
            bounds.setEmpty();
        }
        if (yOffset != 0) {
            bounds.offset(0, yOffset);
        }

        String resourceId = "";
        try {
            String value = node.getViewIdResourceName();
            if (value != null) {
                resourceId = value;
            }
        } catch (Throwable ignored) {
            // Resource ids are optional.
        }

        writer.write("<node");
        attribute(writer, "text", stringOf(node.getText()));
        attribute(writer, "content-desc", stringOf(node.getContentDescription()));
        attribute(writer, "resource-id", resourceId);
        attribute(writer, "class", stringOf(node.getClassName()));
        attribute(writer, "package", stringOf(node.getPackageName()));
        attribute(writer, "bounds", "[" + bounds.left + "," + bounds.top + "]["
                + bounds.right + "," + bounds.bottom + "]");
        attribute(writer, "clickable", Boolean.toString(node.isClickable()));
        attribute(writer, "enabled", Boolean.toString(node.isEnabled()));
        attribute(writer, "scrollable", Boolean.toString(node.isScrollable()));
        attribute(writer, "selected", Boolean.toString(node.isSelected()));
        attribute(writer, "checked", Boolean.toString(node.isChecked()));
        attribute(writer, "checkable", Boolean.toString(node.isCheckable()));
        attribute(writer, "focused", Boolean.toString(node.isFocused()));
        attribute(writer, "long-clickable", Boolean.toString(node.isLongClickable()));
        attribute(writer, "editable", Boolean.toString(node.isEditable()));
        writer.write(">\n");

        int childCount = 0;
        try {
            childCount = node.getChildCount();
        } catch (Throwable ignored) {
            childCount = 0;
        }
        for (int i = 0; i < childCount; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
            } catch (Throwable ignored) {
                // Child disappeared during traversal.
            }
            if (child != null) {
                writeNode(child, writer, nodeCount, depth + 1, yOffset);
            }
        }
        writer.write("</node>\n");
    }

    private static void attribute(BufferedWriter writer, String name, String value)
            throws Exception {
        writer.write(' ');
        writer.write(name);
        writer.write("=\"");
        writer.write(escapeXml(value));
        writer.write('"');
    }

    private static String stringOf(CharSequence value) {
        return value == null ? "" : value.toString();
    }

    private static String escapeXml(String value) {
        if (value == null) {
            return "";
        }
        StringBuilder out = new StringBuilder(value.length() + 16);
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            switch (c) {
                case '&':
                    out.append("&amp;");
                    break;
                case '<':
                    out.append("&lt;");
                    break;
                case '>':
                    out.append("&gt;");
                    break;
                case '"':
                    out.append("&quot;");
                    break;
                case '\'':
                    out.append("&apos;");
                    break;
                case '\n':
                    out.append("&#10;");
                    break;
                case '\r':
                    out.append("&#13;");
                    break;
                case '\t':
                    out.append("&#9;");
                    break;
                default:
                    if (c >= 32 || c == 0xFEFF) {
                        out.append(c);
                    }
                    break;
            }
        }
        return out.toString();
    }

    private static void printInfo(int display) throws Exception {
        List<AccessibilityWindowInfo> windows = windowsForDisplay(display);
        System.out.println("WXUI_INFO display=" + display + " windows=" + windows.size());
        for (int i = 0; i < windows.size(); i++) {
            AccessibilityWindowInfo window = windows.get(i);
            if (window == null) {
                continue;
            }
            String title = "";
            String packageName = "";
            int rootNodes = 0;
            try {
                Method getTitle = AccessibilityWindowInfo.class.getMethod("getTitle");
                Object value = getTitle.invoke(window);
                title = value == null ? "" : value.toString();
            } catch (Throwable ignored) {
                // Title is optional.
            }
            try {
                AccessibilityNodeInfo root = window.getRoot();
                if (root != null) {
                    packageName = stringOf(root.getPackageName());
                    rootNodes = 1;
                }
            } catch (Throwable ignored) {
                // Root can disappear.
            }
            System.out.println("WXUI_WINDOW index=" + i + " type=" + window.getType()
                    + " title=" + title + " package=" + packageName
                    + " root=" + rootNodes);
        }
    }

    private static boolean setText(int display, String base64, int minY, int maxY)
            throws Exception {
        String text = new String(Base64.decode(base64, Base64.DEFAULT), "UTF-8");
        List<AccessibilityNodeInfo> editable = new ArrayList<>();
        List<AccessibilityWindowInfo> windows = windowsForDisplay(display);
        for (AccessibilityWindowInfo window : windows) {
            if (window == null) {
                continue;
            }
            AccessibilityNodeInfo root = null;
            try {
                root = window.getRoot();
            } catch (Throwable ignored) {
                // Window disappeared.
            }
            if (root != null) {
                collectEditable(root, editable, 0);
            }
        }

        boolean hasWechat = false;
        for (AccessibilityNodeInfo node : editable) {
            if (WECHAT_PACKAGE.equals(stringOf(node.getPackageName()))) {
                hasWechat = true;
                break;
            }
        }

        AccessibilityNodeInfo best = null;
        int bestScore = -1;
        Rect bestBounds = new Rect();
        for (AccessibilityNodeInfo node : editable) {
            String packageName = stringOf(node.getPackageName());
            if (hasWechat && !WECHAT_PACKAGE.equals(packageName)) {
                continue;
            }
            Rect bounds = new Rect();
            try {
                node.getBoundsInScreen(bounds);
            } catch (Throwable ignored) {
                continue;
            }
            if (bounds.width() <= 0 || bounds.height() <= 0) {
                continue;
            }
            int centerY = bounds.centerY();
            if (centerY < minY || centerY > maxY) {
                continue;
            }
            int score = 0;
            if (node.isFocused()) {
                score += 100000000;
            }
            // Prefer a real EditText over container nodes when both are reported
            // as editable, and prefer larger visible fields within the region.
            if (stringOf(node.getClassName()).contains("EditText")) {
                score += 10000000;
            }
            score += Math.min(1000000, bounds.width() * bounds.height() / 1000);
            if (score > bestScore) {
                bestScore = score;
                best = node;
                bestBounds = bounds;
            }
        }

        if (best == null) {
            System.err.println("WXUI_SETTEXT no editable field in y=[" + minY + "," + maxY
                    + "] candidates=" + editable.size());
            return false;
        }

        Bundle arguments = new Bundle();
        arguments.putCharSequence(
                AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text);
        boolean ok = false;
        try {
            ok = best.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments);
        } catch (Throwable error) {
            System.err.println("WXUI_SETTEXT action1 " + error);
        }
        if (!ok) {
            try {
                best.performAction(AccessibilityNodeInfo.ACTION_FOCUS);
                Thread.sleep(100);
                ok = best.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, arguments);
            } catch (Throwable error) {
                System.err.println("WXUI_SETTEXT action2 " + error);
            }
        }
        System.out.println("WXUI_SETTEXT ok=" + ok
                + " class=" + stringOf(best.getClassName())
                + " package=" + stringOf(best.getPackageName())
                + " bounds=" + bestBounds.toShortString()
                + " focused=" + best.isFocused()
                + " chars=" + text.length());
        return ok;
    }

    private static void collectEditable(
            AccessibilityNodeInfo node,
            List<AccessibilityNodeInfo> out,
            int depth)
            throws Exception {
        if (node == null || depth > MAX_DEPTH || out.size() > 1000) {
            return;
        }
        boolean editable = false;
        try {
            editable = node.isEditable();
        } catch (Throwable ignored) {
            editable = false;
        }
        String className = stringOf(node.getClassName());
        // Some apps (for example MacroDroid's EditText fields) report
        // isEditable()==false even though ACTION_SET_TEXT works on them.
        if (editable || className.contains("EditText")) {
            out.add(node);
        }
        int childCount = 0;
        try {
            childCount = node.getChildCount();
        } catch (Throwable ignored) {
            childCount = 0;
        }
        for (int i = 0; i < childCount; i++) {
            AccessibilityNodeInfo child = null;
            try {
                child = node.getChild(i);
            } catch (Throwable ignored) {
                // Child disappeared.
            }
            if (child != null) {
                collectEditable(child, out, depth + 1);
            }
        }
    }

    private WxUiMain() {
    }
}
