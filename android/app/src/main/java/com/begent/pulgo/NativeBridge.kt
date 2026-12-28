package com.begent.pulgo

import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.webkit.JavascriptInterface

/**
 * 웹앱에서 window.PulgoNative 로 부르는 다리.
 * askClaude: 질문 글을 내 Claude 앱으로 보낸다(없으면 claude.ai). API 요금 없이 내 구독으로 쓴다.
 */
class NativeBridge(private val act: MainActivity) {
    private val prefs = act.getSharedPreferences("pulgo", Context.MODE_PRIVATE)

    @JavascriptInterface
    fun askClaude(text: String) {
        act.runOnUiThread {
            val cm = act.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("풀고 질문", text))
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
            try {
                act.startActivity(Intent(send).setPackage("com.anthropic.claude").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (_: ActivityNotFoundException) {
                val url = "https://claude.ai/new" + if (text.length <= 6000) "?q=" + Uri.encode(text) else ""
                act.openExternal(url)
            }
        }
    }

    /** 고른 AI 앱(claude | chatgpt | gemini)으로 질문 글을 보낸다. 앱이 없으면 웹으로 */
    @JavascriptInterface
    fun askAi(provider: String, text: String) {
        val pkg = when (provider) { "chatgpt" -> "com.openai.chatgpt"; "gemini" -> "com.google.android.apps.bard"; else -> "com.anthropic.claude" }
        val short = text.length <= 6000
        val web = when (provider) {
            "chatgpt" -> "https://chatgpt.com/" + if (short) "?q=" + Uri.encode(text) else ""
            "gemini" -> "https://gemini.google.com/app"
            else -> "https://claude.ai/new" + if (short) "?q=" + Uri.encode(text) else ""
        }
        act.runOnUiThread {
            val cm = act.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("풀고 질문", text))
            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
            try {
                act.startActivity(Intent(send).setPackage(pkg).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            } catch (_: ActivityNotFoundException) {
                act.openExternal(web)
            }
        }
    }

    @JavascriptInterface
    fun openUrl(url: String) {
        if (url.startsWith("https://") || url.startsWith("http://")) act.runOnUiThread { act.openExternal(url) }
    }

    @JavascriptInterface
    fun notify(title: String, body: String) {
        Notifier.show(act, title, body)
    }

    // ----- 읽어 주기·음성 인식 (결과는 window.pulgoNativeEvent 로) -----
    @JavascriptInterface
    fun speak(text: String, lang: String, rate: Double, pitch: Double, id: String) = act.voice.speak(text, lang, rate, pitch, id)

    @JavascriptInterface
    fun stopSpeak() = act.voice.stopSpeak()

    @JavascriptInterface
    fun listen(lang: String, id: String) = act.voice.listen(lang, id)

    @JavascriptInterface
    fun stopListen() = act.voice.stopListen()

    @JavascriptInterface
    // 로그인 토큰은 풀고 화면에서만 (앱 안에서 연 Begent 계정 로그인 화면 등 다른 주소에는 주지 않는다)
    fun getToken(): String = if (act.onOurPage) prefs.getString("token", "") ?: "" else ""

    @JavascriptInterface
    fun setToken(token: String) {
        if (act.onOurPage) prefs.edit().putString("token", token).apply()
    }
}
