package com.begent.pulgo

import android.Manifest
import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.View
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import java.io.File
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * 풀고 앱 셸. 서버의 웹앱을 WebView 로 띄우고, 웹앱이 부르는 PulgoNative 다리
 * (Claude 앱으로 보내기·알림·로그인 저장·외부 링크)를 제공한다.
 * S펜 필기는 WebView 의 Pointer Events(pointerType "pen", 압력, 버튼)로 그대로 전달된다.
 */
class MainActivity : ComponentActivity() {
    private val SSO_HOST = "sso.begentgroup.com"
    /** 지금 보이는 페이지가 풀고 서버인지 (네이티브 다리의 토큰 읽기·쓰기를 여기서만 허용) */
    @Volatile var onOurPage = true
    private lateinit var web: WebView
    private val base: Uri = Uri.parse(BuildConfig.SERVER_URL)
    private var pendingPermission: PermissionRequest? = null
    private var fileCallback: ValueCallback<Array<Uri>>? = null

    private val mediaPermissions = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { result ->
        val req = pendingPermission ?: return@registerForActivityResult
        pendingPermission = null
        val granted = req.resources.filter { res ->
            when (res) {
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> result[Manifest.permission.CAMERA] ?: has(Manifest.permission.CAMERA)
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> result[Manifest.permission.RECORD_AUDIO] ?: has(Manifest.permission.RECORD_AUDIO)
                else -> false
            }
        }
        if (granted.isEmpty()) req.deny() else req.grant(granted.toTypedArray())
    }

    private val pickFile = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        cb.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(r.resultCode, r.data))
    }

    // <input type="file" accept="image/*" capture> → 카메라를 바로 연다
    private var photoUri: Uri? = null
    private var pendingChooser: FileChooserRequest? = null
    private class FileChooserRequest(val params: WebChromeClient.FileChooserParams)
    private val takePicture = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val cb = fileCallback ?: return@registerForActivityResult
        fileCallback = null
        val uri = photoUri
        photoUri = null
        cb.onReceiveValue(if (ok && uri != null) arrayOf(uri) else null)
    }
    private val cameraPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val req = pendingChooser ?: return@registerForActivityResult
        pendingChooser = null
        if (ok) openCamera(req.params) else openPicker(req.params)
    }
    private fun openPicker(params: WebChromeClient.FileChooserParams) {
        try { pickFile.launch(params.createIntent()) } catch (_: ActivityNotFoundException) { fileCallback?.onReceiveValue(null); fileCallback = null }
    }
    private fun openCamera(params: WebChromeClient.FileChooserParams) {
        try {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            dir.listFiles()?.forEach { if (System.currentTimeMillis() - it.lastModified() > 3600_000) it.delete() }
            val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
            val uri = FileProvider.getUriForFile(this, "$packageName.files", file)
            photoUri = uri
            takePicture.launch(uri)
        } catch (_: Exception) {
            photoUri = null
            openPicker(params) // 카메라 앱이 없으면 갤러리
        }
    }
    private fun wantsCamera(params: WebChromeClient.FileChooserParams): Boolean =
        params.isCaptureEnabled && params.acceptTypes.any { it.isBlank() || it.startsWith("image/") }

    private val notifPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { }

    // 음성 인식용 마이크 권한
    val voice by lazy { Voice(this) }
    private var micWaiters = mutableListOf<(Boolean) -> Unit>()
    private val micPermission = registerForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val w = micWaiters.toList(); micWaiters.clear(); w.forEach { it(ok) }
    }
    fun withMicPermission(then: (Boolean) -> Unit) {
        if (has(Manifest.permission.RECORD_AUDIO)) { then(true); return }
        micWaiters += then
        if (micWaiters.size == 1) micPermission.launch(Manifest.permission.RECORD_AUDIO)
    }

    /** 웹에 알린다: window.pulgoNativeEvent(type, id, payload) */
    fun jsEvent(type: String, id: String, payload: String?) {
        if (!::web.isInitialized) return
        web.evaluateJavascript("window.pulgoNativeEvent && window.pulgoNativeEvent(${jsString(type)}, ${jsString(id)}, ${if (payload == null) "null" else jsString(payload)})", null)
    }

    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        Notifier.createChannel(this)
        if (savedInstanceState == null) StoreUpdate.check(this) // 스토어에 새 버전이 있으면 알림
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)

        web = WebView(this)
        web.setBackgroundColor(Color.parseColor("#F6F7F9"))
        setContentView(web)
        // 상태바·내비게이션바·키보드만큼 안쪽으로
        ViewCompat.setOnApplyWindowInsetsListener(web) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            v.setPadding(bars.left, bars.top, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }

        with(web.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true
            mediaPlaybackRequiresUserGesture = false
            cacheMode = WebSettings.LOAD_DEFAULT
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = "$userAgentString PulgoAndroid/${BuildConfig.VERSION_NAME}"
            setSupportZoom(false)
            builtInZoomControls = false
        }
        CookieManager.getInstance().setAcceptCookie(true)
        web.overScrollMode = View.OVER_SCROLL_NEVER
        web.addJavascriptInterface(NativeBridge(this), "PulgoNative")
        web.webViewClient = Client()
        web.webChromeClient = Chrome()
        // 내보내기 등 파일 받기는 브라우저에 맡긴다
        web.setDownloadListener { url, _, _, _, _ -> openExternal(url) }

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (web.canGoBack()) web.goBack() else { isEnabled = false; onBackPressedDispatcher.onBackPressed() }
            }
        })

        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(startUrl(intent))

        if (Build.VERSION.SDK_INT >= 33 && !has(Manifest.permission.POST_NOTIFICATIONS)) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    /** 링크(/r/코드, /w/번호)로 열렸으면 그 주소로 */
    private fun startUrl(i: Intent?): String {
        val d = i?.data
        return if (d != null && d.host == base.host) d.toString() else BuildConfig.SERVER_URL + "/"
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        val d = intent.data ?: return
        if (d.host != base.host) return
        val path = d.path ?: return
        web.evaluateJavascript("window.pulgoOpen && window.pulgoOpen(${jsString(path)})", null)
    }

    override fun onResume() { super.onResume(); Notifier.foreground = true; web.onResume() }
    override fun onPause() { super.onPause(); Notifier.foreground = false; CookieManager.getInstance().flush() }
    override fun onDestroy() { voice.destroy(); web.destroy(); super.onDestroy() }

    fun openExternal(url: String) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) { }
    }

    private inner class Client : WebViewClient() {
        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            onOurPage = url != null && Uri.parse(url).host == base.host
            super.onPageStarted(view, url, favicon)
        }

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val u = request.url
            // 풀고 서버(OAuth 동의 화면 포함)와 Begent 계정 로그인(SSO)은 앱 안에서, 그 밖은 브라우저·다른 앱으로
            if ((u.scheme == "https" || u.scheme == "http") && (u.host == base.host || u.host == SSO_HOST)) return false
            openExternal(u.toString())
            return true
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            val html = """
                <html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head>
                <body style="font-family:sans-serif;display:grid;place-items:center;height:90vh;background:#f6f7f9;color:#1f2937;text-align:center">
                <div><div style="font-size:48px">📡</div><h2>서버에 연결할 수 없어요</h2>
                <p style="color:#6b7280">인터넷 연결을 확인해 주세요.</p>
                <button onclick="location.href='${BuildConfig.SERVER_URL}/'" style="font-size:18px;padding:12px 28px;border:0;border-radius:12px;background:#10b981;color:#fff">다시 시도</button></div>
                </body></html>
            """.trimIndent()
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
        }
    }

    private inner class Chrome : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                if (request.origin.host != base.host) { request.deny(); return@runOnUiThread }
                val need = mutableListOf<String>()
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && !has(Manifest.permission.CAMERA)) need += Manifest.permission.CAMERA
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !has(Manifest.permission.RECORD_AUDIO)) need += Manifest.permission.RECORD_AUDIO
                if (need.isEmpty()) {
                    val ok = request.resources.filter { it == PermissionRequest.RESOURCE_VIDEO_CAPTURE || it == PermissionRequest.RESOURCE_AUDIO_CAPTURE }
                    if (ok.isEmpty()) request.deny() else request.grant(ok.toTypedArray())
                } else {
                    pendingPermission?.deny()
                    pendingPermission = request
                    mediaPermissions.launch(need.toTypedArray())
                }
            }
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            if (wantsCamera(params)) {
                // 매니페스트에 CAMERA 권한이 있으면 카메라 앱을 부를 때도 권한이 있어야 한다
                if (has(Manifest.permission.CAMERA)) openCamera(params)
                else { pendingChooser = FileChooserRequest(params); cameraPermission.launch(Manifest.permission.CAMERA) }
                return true
            }
            return try {
                pickFile.launch(params.createIntent())
                true
            } catch (_: ActivityNotFoundException) {
                fileCallback = null
                false
            }
        }
    }

    companion object {
        fun jsString(s: String): String {
            val sb = StringBuilder("\"")
            for (c in s) when (c) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\u2028' -> sb.append("\\u2028")
                '\u2029' -> sb.append("\\u2029")
                '<' -> sb.append("\\u003c")
                else -> sb.append(c)
            }
            return sb.append('"').toString()
        }
    }
}
