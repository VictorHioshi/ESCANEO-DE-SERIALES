package com.serialdata.app;

import android.os.Bundle;
import android.webkit.PermissionRequest;
import android.webkit.WebChromeClient;

import com.getcapacitor.BridgeActivity;

/**
 * MainActivity personalizada para Serial Data.
 *
 * Sobrescribe el WebChromeClient del WebView de Capacitor para conceder
 * automáticamente permisos de cámara y micrófono cuando html5-qrcode
 * (que usa navigator.mediaDevices.getUserMedia) los solicita.
 *
 * Sin este override, getUserMedia() falla silenciosamente en Android WebView
 * y la cámara nunca se inicia, mostrando "Error al iniciar la cámara".
 *
 * Requisitos previos en AndroidManifest.xml:
 *   <uses-permission android:name="android.permission.CAMERA" />
 *   <uses-feature android:name="android.hardware.camera" android:required="false" />
 *   <uses-permission android:name="android.permission.VIBRATE" />
 */
public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        // Conceder permisos del WebView (cámara/micrófono) automáticamente
        // cuando html5-qrcode los pide vía getUserMedia().
        // Android seguirá mostrando el diálogo runtime de permisos al usuario,
        // pero este override evita que el WebView rechace la solicitud.
        bridge.getWebView().setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(final PermissionRequest request) {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        // Conceder todos los recursos solicitados (cámara, micrófono).
                        request.grant(request.getResources());
                    }
                });
            }
        });
    }
}
