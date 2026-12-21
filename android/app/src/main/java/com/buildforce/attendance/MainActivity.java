package com.buildforce.attendance;

import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebView;
import android.widget.Toast;
import androidx.activity.EdgeToEdge;
import androidx.activity.OnBackPressedCallback;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.BridgeWebViewClient;
import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;

/**
 * BuildForce Android app.
 * The bundled launcher (assets/public) asks for the company's system address once and then opens it in this WebView.
 *  - Pages from the saved system address (and the local launcher) stay inside the app; every other link opens
 *    in the phone's browser (e.g. the APK download from GitHub Releases — Android then asks the user to install it).
 *  - window.BuildForceNative lets the web app save payslips / reports into the phone's Downloads folder.
 *  - The camera permission for QR/barcode scanning is requested by Capacitor when the page asks for the camera.
 */
public class MainActivity extends BridgeActivity {

    private static final String PREFS = "buildforce";
    private static final String KEY_SERVER = "server_url";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);

        final WebView webView = getBridge().getWebView();
        webView.addJavascriptInterface(new NativeBridge(this), "BuildForceNative");

        getBridge().setWebViewClient(new BridgeWebViewClient(getBridge()) {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (isInternal(url)) return false; // load inside the app
                openExternally(url);
                return true;
            }
        });

        // Direct file links (e.g. the .apk on GitHub) are handed to the browser / download manager
        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url != null && (url.startsWith("http://") || url.startsWith("https://"))) openExternally(Uri.parse(url));
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) webView.goBack();
                else finish();
            }
        });
    }

    private boolean isInternal(Uri url) {
        String host = url.getHost();
        if (host == null) return true;
        if ("localhost".equals(host)) return true;
        String server = getSharedPreferences(PREFS, MODE_PRIVATE).getString(KEY_SERVER, "");
        if (server.isEmpty()) return false;
        Uri s = Uri.parse(server);
        return host.equalsIgnoreCase(s.getHost());
    }

    private void openExternally(Uri url) {
        try {
            Intent intent = new Intent(Intent.ACTION_VIEW, url);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app can open this link", Toast.LENGTH_LONG).show();
        }
    }

    /** Methods callable from JavaScript as window.BuildForceNative.* */
    public static class NativeBridge {
        private final MainActivity activity;

        NativeBridge(MainActivity activity) { this.activity = activity; }

        @JavascriptInterface
        public String getServer() {
            return activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_SERVER, "");
        }

        @JavascriptInterface
        public void setServer(String url) {
            if (url == null || !(url.startsWith("https://") || url.startsWith("http://"))) return;
            activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_SERVER, url).apply();
        }

        @JavascriptInterface
        public String appVersion() {
            try {
                return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName;
            } catch (Exception e) {
                return "";
            }
        }

        /** Save a file (base64) to Downloads and open it. Returns "" on success or an error message. */
        @JavascriptInterface
        public String saveFile(String base64, String fileName, String mimeType) {
            try {
                byte[] data = Base64.decode(base64, Base64.DEFAULT);
                String name = fileName == null || fileName.isEmpty() ? "buildforce-file" : fileName.replaceAll("[\\\\/:*?\"<>|]", "_");
                String mime = mimeType == null || mimeType.isEmpty() ? "application/octet-stream" : mimeType;
                Uri uri;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
                    values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/BuildForce");
                    uri = activity.getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) return "Could not create the file";
                    try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) {
                        if (out == null) return "Could not write the file";
                        out.write(data);
                    }
                } else {
                    File dir = new File(activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "BuildForce");
                    if (!dir.exists() && !dir.mkdirs()) return "Could not create the folder";
                    File file = new File(dir, name);
                    try (FileOutputStream out = new FileOutputStream(file)) { out.write(data); }
                    uri = androidx.core.content.FileProvider.getUriForFile(activity, activity.getPackageName() + ".fileprovider", file);
                }
                final Uri openUri = uri;
                activity.runOnUiThread(() -> {
                    Toast.makeText(activity, "Saved to Downloads/BuildForce: " + name, Toast.LENGTH_LONG).show();
                    try {
                        Intent view = new Intent(Intent.ACTION_VIEW);
                        view.setDataAndType(openUri, mime);
                        view.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                        activity.startActivity(view);
                    } catch (ActivityNotFoundException ignored) {
                        // no viewer app installed: the file stays in Downloads
                    }
                });
                return "";
            } catch (Exception e) {
                return e.getMessage() == null ? "Could not save the file" : e.getMessage();
            }
        }
    }
}
