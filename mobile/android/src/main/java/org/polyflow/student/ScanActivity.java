package org.polyflow.student;

import android.app.Activity;
import android.content.Intent;
import android.graphics.SurfaceTexture;
import android.hardware.Camera;
import android.os.Bundle;
import android.view.Gravity;
import android.view.TextureView;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.TextView;

import com.google.zxing.BinaryBitmap;
import com.google.zxing.PlanarYUVLuminanceSource;
import com.google.zxing.ReaderException;
import com.google.zxing.common.HybridBinarizer;
import com.google.zxing.qrcode.QRCodeReader;

import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// Decode preview frames in memory. No photo storage, network or scanner app.
@SuppressWarnings("deprecation")
public class ScanActivity extends Activity implements TextureView.SurfaceTextureListener {
    private final ExecutorService decoder = Executors.newSingleThreadExecutor();
    private TextureView preview;
    private Camera camera;
    private boolean active;

    @Override public void onCreate(Bundle saved) {
        super.onCreate(saved);
        FrameLayout layout = new FrameLayout(this);
        layout.setFitsSystemWindows(true);
        layout.setBackgroundColor(0xff111827);
        preview = new TextureView(this);
        preview.setSurfaceTextureListener(this);
        layout.addView(preview, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        TextView help = new TextView(this);
        help.setGravity(Gravity.CENTER);
        help.setText("扫描电脑上 PolyFlow 的配对码\nScan the code on your computer");
        help.setBackgroundColor(0xb4111827);
        help.setTextColor(0xffffffff);
        help.setTextSize(18);
        help.setPadding(8, 24, 8, 24);
        layout.addView(help, new FrameLayout.LayoutParams(-1, -2, Gravity.TOP));
        Button cancel = new Button(this);
        cancel.setText("取消 / Cancel");
        cancel.setOnClickListener(v -> finish());
        layout.addView(cancel, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        setContentView(layout);
    }

    @Override protected void onResume() {
        super.onResume();
        active = true;
        if (preview.isAvailable()) start(preview.getSurfaceTexture());
    }

    private void start(SurfaceTexture surface) {
        if (!active || camera != null || isFinishing()) return;
        try {
            int index = 0;
            Camera.CameraInfo info = new Camera.CameraInfo();
            for (; index < Camera.getNumberOfCameras(); index++) {
                Camera.getCameraInfo(index, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) break;
            }
            camera = Camera.open(index);
            Camera.Parameters settings = camera.getParameters();
            if (settings.getSupportedFocusModes().contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                settings.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
                camera.setParameters(settings);
            }
            int rotation = getWindowManager().getDefaultDisplay().getRotation() * 90;
            int degrees = (info.orientation - rotation + 360) % 360;
            camera.setDisplayOrientation(degrees);
            Camera.Size size = settings.getPreviewSize();
            int width = preview.getWidth();
            int height = degrees % 180 == 0 ? width * size.height / size.width : width * size.width / size.height;
            preview.setLayoutParams(new FrameLayout.LayoutParams(width, height, Gravity.CENTER));
            camera.setPreviewTexture(surface);
            camera.startPreview();
            read(camera, size);
        } catch (Exception e) {
            setResult(RESULT_FIRST_USER);
            finish();
        }
    }

    private void read(Camera source, Camera.Size size) {
        if (source != camera || isFinishing()) return;
        source.setOneShotPreviewCallback((frame, ignored) -> {
            if (source != camera) return;
            decoder.execute(() -> {
                try {
                    PlanarYUVLuminanceSource pixels = new PlanarYUVLuminanceSource(frame, size.width,
                        size.height, 0, 0, size.width, size.height, false);
                    String code = new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(pixels))).getText();
                    runOnUiThread(() -> {
                        if (source != camera || isFinishing()) return;
                        setResult(RESULT_OK, new Intent().putExtra("code", code));
                        finish();
                    });
                } catch (ReaderException | RuntimeException e) {
                    preview.postDelayed(() -> read(source, size), 120);
                }
            });
        });
    }

    private void stop() {
        if (camera != null) camera.release();
        camera = null;
    }

    @Override protected void onPause() { active = false; stop(); super.onPause(); }
    @Override protected void onDestroy() { decoder.shutdownNow(); super.onDestroy(); }
    @Override public void onSurfaceTextureAvailable(SurfaceTexture surface, int w, int h) { start(surface); }
    @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) { stop(); return true; }
    @Override public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int w, int h) {}
    @Override public void onSurfaceTextureUpdated(SurfaceTexture surface) {}
}
