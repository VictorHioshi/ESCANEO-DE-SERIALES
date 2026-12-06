package com.serialdata.app;

import com.getcapacitor.BridgeActivity;

/**
 * MainActivity de Serial Data.
 *
 * NO sobrescribimos el WebChromeClient: Capacitor ya trae BridgeWebChromeClient,
 * que al recibir getUserMedia() pide el permiso de runtime CAMERA al usuario
 * y luego concede el acceso al WebView. Reemplazarlo rompe eso (y tambien el
 * selector de archivos para importar el Excel).
 *
 * Solo hace falta <uses-permission android:name="android.permission.CAMERA" />
 * en el AndroidManifest (lo agrega apply-android-config.sh).
 */
public class MainActivity extends BridgeActivity {}
