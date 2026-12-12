package app.docuvault.scanner;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.View;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.HashMap;
import java.util.Map;

/**
 * DocuVault: hosts the bundled web app (assets/www) in a WebView.
 * The files are served from a private https origin that never touches the network,
 * so the page is a secure context (camera, crypto, workers, IndexedDB all work) and
 * all data stays in this app's private storage.
 */
public class MainActivity extends Activity {
    // Reserved host for in-app content (same as androidx WebViewAssetLoader). Never change it:
    // the vault's storage is tied to this origin.
    static final String HOST = "appassets.androidplatform.net";
    static final String START = "https://" + HOST + "/index.html";

    private static final int REQ_CAMERA = 1, REQ_CHOOSER = 2, REQ_SAVE = 3;

    private WebView web;
    private PermissionRequest pendingPermission;
    private ValueCallback<Uri[]> pendingChooser;
    private File outgoing;          // file being assembled from JS chunks
    private String outgoingMime = "application/octet-stream";

    @Override
    protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        // keep documents out of screenshots and the recent-apps preview
        getWindow().setFlags(WindowManager.LayoutParams.FLAG_SECURE, WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setStatusBarColor(Color.parseColor("#111418"));
        getWindow().setNavigationBarColor(Color.BLACK);

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#111418"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSupportZoom(false);
        s.setUserAgentString(s.getUserAgentString() + " DocuVaultApp/1");

        web.addJavascriptInterface(new Bridge(), "DVNative");
        web.setWebViewClient(new LocalClient());
        web.setWebChromeClient(new Chrome());
        if (saved != null) web.restoreState(saved); else web.loadUrl(START);
    }

    @Override protected void onSaveInstanceState(Bundle out) { super.onSaveInstanceState(out); web.saveState(out); }
    @Override protected void onPause() { super.onPause(); web.onPause(); }
    @Override protected void onResume() { super.onResume(); web.onResume(); }
    @Override protected void onDestroy() { if (web != null) { web.destroy(); } super.onDestroy(); }

    @Override
    public void onBackPressed() {
        // let the page decide (close viewer, leave camera, go back to the timeline...)
        web.evaluateJavascript("window.dvBack ? window.dvBack() : 'exit'", new ValueCallback<String>() {
            @Override public void onReceiveValue(String v) {
                if (v == null || v.contains("exit")) MainActivity.super.onBackPressed();
            }
        });
    }

    // ---------- serve assets/www at https://HOST/ ----------
    private class LocalClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest req) {
            Uri u = req.getUrl();
            if (!HOST.equals(u.getHost())) {
                // the app never needs the internet
                return new WebResourceResponse("text/plain", "utf-8", 403, "Blocked", null, new java.io.ByteArrayInputStream(new byte[0]));
            }
            String path = u.getPath();
            if (path == null || path.equals("/") || path.isEmpty()) path = "/index.html";
            if (path.contains("..")) return notFound();
            try {
                InputStream in = getAssets().open("www" + path);
                Map<String, String> h = new HashMap<String, String>();
                h.put("Cache-Control", "no-cache");
                return new WebResourceResponse(mime(path), mime(path).startsWith("text") || path.endsWith(".js") ? "utf-8" : null, 200, "OK", h, in);
            } catch (IOException e) {
                return notFound();
            }
        }

        @Override
        @SuppressWarnings("deprecation")
        public boolean shouldOverrideUrlLoading(WebView view, String url) {
            // (the API-24 request variant forwards to this one by default)
            Uri u = Uri.parse(url);
            if (HOST.equals(u.getHost())) return false;
            try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { /* ignore */ }
            return true;
        }
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null, new java.io.ByteArrayInputStream(new byte[0]));
    }

    static String mime(String p) {
        p = p.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js")) return "application/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".json") || p.endsWith(".webmanifest")) return "application/json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".pdf")) return "application/pdf";
        return "application/octet-stream";
    }

    // ---------- camera permission + file picker ----------
    private class Chrome extends WebChromeClient {
        @Override
        public void onPermissionRequest(final PermissionRequest request) {
            runOnUiThread(new Runnable() { @Override public void run() {
                boolean wantsCamera = false;
                for (String r : request.getResources()) if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(r)) wantsCamera = true;
                if (!wantsCamera || !HOST.equals(request.getOrigin().getHost())) { request.deny(); return; }
                if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
                } else {
                    pendingPermission = request;
                    requestPermissions(new String[]{Manifest.permission.CAMERA}, REQ_CAMERA);
                }
            }});
        }

        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> cb, FileChooserParams p) {
            if (pendingChooser != null) pendingChooser.onReceiveValue(null);
            pendingChooser = cb;
            boolean images = false;
            for (String t : p.getAcceptTypes()) if (t != null && t.startsWith("image")) images = true;
            Intent i = new Intent(Intent.ACTION_GET_CONTENT);
            i.addCategory(Intent.CATEGORY_OPENABLE);
            i.setType(images ? "image/*" : "*/*");
            if (p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try { startActivityForResult(Intent.createChooser(i, images ? "Choose photos" : "Choose file"), REQ_CHOOSER); }
            catch (Exception e) { pendingChooser = null; return false; }
            return true;
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_CAMERA && pendingPermission != null) {
            if (res.length > 0 && res[0] == PackageManager.PERMISSION_GRANTED)
                pendingPermission.grant(new String[]{PermissionRequest.RESOURCE_VIDEO_CAPTURE});
            else pendingPermission.deny();
            pendingPermission = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        if (code == REQ_CHOOSER) {
            Uri[] uris = null;
            if (result == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    uris = new Uri[clip.getItemCount()];
                    for (int k = 0; k < uris.length; k++) uris[k] = clip.getItemAt(k).getUri();
                } else if (data.getData() != null) uris = new Uri[]{data.getData()};
            }
            if (pendingChooser != null) pendingChooser.onReceiveValue(uris);
            pendingChooser = null;
        } else if (code == REQ_SAVE) {
            boolean ok = false;
            if (result == RESULT_OK && data != null && data.getData() != null && outgoing != null) {
                try {
                    OutputStream os = getContentResolver().openOutputStream(data.getData());
                    copy(new FileInputStream(outgoing), os);
                    ok = true;
                } catch (IOException e) { ok = false; }
            }
            if (outgoing != null) outgoing.delete();
            notifyPage(ok ? "saved" : "cancelled");
        } else super.onActivityResult(code, result, data);
    }

    static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] b = new byte[1 << 16]; int n;
        try { while ((n = in.read(b)) > 0) out.write(b, 0, n); }
        finally { in.close(); out.close(); }
    }

    private void notifyPage(final String status) {
        runOnUiThread(new Runnable() { @Override public void run() {
            web.evaluateJavascript("window.dvNativeResult && window.dvNativeResult('" + status + "')", null);
        }});
    }

    // ---------- JS bridge: save / share files (PDFs, backups) ----------
    private class Bridge {
        private FileOutputStream os;

        @JavascriptInterface
        public synchronized void begin(String name, String mime) throws IOException {
            File dir = new File(getCacheDir(), "share");
            if (!dir.exists()) dir.mkdirs();
            for (File f : dir.listFiles()) f.delete();          // never keep old exports around
            outgoing = new File(dir, safe(name));
            outgoingMime = mime == null ? "application/octet-stream" : mime;
            os = new FileOutputStream(outgoing);
        }

        @JavascriptInterface
        public synchronized void append(String b64) throws IOException {
            os.write(Base64.decode(b64, Base64.DEFAULT));
        }

        @JavascriptInterface
        public synchronized void finish(final String action) throws IOException {
            os.close(); os = null;
            runOnUiThread(new Runnable() { @Override public void run() {
                if ("share".equals(action)) {
                    Uri uri = Uri.parse("content://app.docuvault.scanner.files/share/" + Uri.encode(outgoing.getName()));
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType(outgoingMime);
                    send.putExtra(Intent.EXTRA_STREAM, uri);
                    send.setClipData(ClipData.newRawUri(outgoing.getName(), uri));
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(send, "Share " + outgoing.getName()));
                    notifyPage("shared");
                } else {
                    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    i.addCategory(Intent.CATEGORY_OPENABLE);
                    i.setType(outgoingMime);
                    i.putExtra(Intent.EXTRA_TITLE, outgoing.getName());
                    startActivityForResult(i, REQ_SAVE);
                }
            }});
        }
    }

    static String safe(String n) {
        String s = n == null ? "file" : n.replaceAll("[\\\\/:*?\"<>|]", " ").trim();
        return s.isEmpty() ? "file" : s;
    }
}
